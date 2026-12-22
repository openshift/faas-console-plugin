package handler_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	"github.com/openshift/faas-console-plugin/backend/handler"
	"github.com/openshift/faas-console-plugin/backend/identity"
	"github.com/openshift/faas-console-plugin/backend/scm"
	"github.com/openshift/faas-console-plugin/backend/scm/credentials"
	"github.com/openshift/faas-console-plugin/backend/ticker"
)

var _ = Describe("WorkflowRunWatch", func() {

	It("streams workflow status using the stored credential instead of the supplied SCM header", func() {
		runs := make(chan scm.WorkflowRunsEvent, 1)
		runs <- scm.WorkflowRunsEvent{Runs: map[string]scm.WorkflowRun{"alice/fn": {Status: scm.Succeeded}}}
		watch := &scm.WorkflowWatchStub{C: runs}
		watch.Stop()
		req := httptest.NewRequest(http.MethodGet, "/watch", nil)
		authenticate(req)
		req.Header.Set("X-SCM-Token", "untrusted-pat")
		w := httptest.NewRecorder()

		handler.WorkflowRunWatch(handler.WithCredentialsProvider(workflowCredentialProvider()), handler.WithSCMFactory(func(token string) scm.Client {
			return &scm.ClientStub{OnWatchWorkflowRuns: func(context.Context, string) (scm.WorkflowWatch, error) {
				if token != "test-pat" {
					return nil, scm.ErrUnauthorized
				}
				return watch, nil
			}}
		}))(w, req)

		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(w.Header().Get("Content-Type")).To(Equal("text/event-stream"))
		Expect(receiveWTO(readWorkflowEventStream(w.Body))).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{"alice/fn": {Status: "Succeeded"}},
		}))
	})

	Describe("early failures", func() {
		It("sends a 401 app-error event when no credential provider is configured", func() {
			req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/watch", nil)
			authenticate(req)
			w := httptest.NewRecorder()

			handler.WorkflowRunWatch()(w, req)

			Expect(w.Code).To(Equal(http.StatusOK))
			Expect(w.Header().Get("Content-Type")).To(Equal("text/event-stream"))
			Expect(receiveWTO(readWorkflowEventStream(w.Body))).To(Equal(workflowEvent{
				appError: &handler.ErrorDTO{Message: "authentication required", Code: new(http.StatusUnauthorized)},
			}))
		})

		DescribeTable("reports credential lookup failures as SSE events",
			func(cause error, code int, message string) {
				provider := credentials.ProviderStub{
					OnGet: func(context.Context, string) (credentials.Credential, error) {
						return credentials.Credential{}, cause
					},
				}
				req := httptest.NewRequest(http.MethodGet, "/watch", nil)
				authenticate(req)
				w := httptest.NewRecorder()

				handler.WorkflowRunWatch(handler.WithCredentialsProvider(provider))(w, req)

				Expect(w.Code).To(Equal(http.StatusOK))
				Expect(w.Header().Get("Content-Type")).To(Equal("text/event-stream"))
				Expect(receiveWTO(readWorkflowEventStream(w.Body))).To(Equal(workflowEvent{
					appError: &handler.ErrorDTO{Message: message, Code: new(code)},
				}))
			},
			Entry("no stored credential", credentials.ErrNoCredential, http.StatusUnauthorized, "authentication required"),
			Entry("rejected OpenShift token", fmt.Errorf("resolve caller: %w", identity.ErrUnauthenticated), http.StatusUnauthorized, "authentication required"),
			Entry("unavailable credential store", errors.New("cluster unavailable"), http.StatusServiceUnavailable, "credential store unavailable"),
		)

		It("sends a 401 app-error event without an OpenShift identity", func() {
			req := httptest.NewRequest(http.MethodGet, "/watch", nil)
			req.Header.Set("X-SCM-Token", "pat")
			w := httptest.NewRecorder()
			workflowRunWatchWithSCMClient(&scm.ClientStub{})(w, req)

			Expect(w.Code).To(Equal(http.StatusOK))
			Expect(w.Header().Get("Content-Type")).To(Equal("text/event-stream"))
			Expect(receiveWTO(readWorkflowEventStream(w.Body))).To(Equal(workflowEvent{
				appError: &handler.ErrorDTO{Message: "authentication required", Code: new(http.StatusUnauthorized)},
			}))
		})

		It("sends 401 app-error event when the stored credential is rejected during discovery", func() {
			scmClient := &scm.ClientStub{
				OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
					return nil, scm.ErrUnauthorized
				},
			}
			req := httptest.NewRequest(http.MethodGet, "/watch", nil)
			authenticate(req)
			w := httptest.NewRecorder()
			workflowRunWatchWithSCMClient(scmClient)(w, req)

			Expect(w.Code).To(Equal(http.StatusOK))
			Expect(w.Header().Get("Content-Type")).To(Equal("text/event-stream"))

			events := readWorkflowEventStream(w.Body)
			evt := receiveWTO(events)
			Expect(evt).To(Equal(workflowEvent{
				appError: &handler.ErrorDTO{
					Message: "invalid SCM token",
					Code:    new(401),
				},
			}))
		})

		It("sends 502 app-error event when discovery fails with a non-auth error", func() {
			scmClient := &scm.ClientStub{
				OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
					return nil, errors.New("github unreachable")
				},
			}
			req := httptest.NewRequest(http.MethodGet, "/watch", nil)
			authenticate(req)
			w := httptest.NewRecorder()
			workflowRunWatchWithSCMClient(scmClient)(w, req)

			Expect(w.Code).To(Equal(http.StatusOK))
			Expect(w.Header().Get("Content-Type")).To(Equal("text/event-stream"))

			events := readWorkflowEventStream(w.Body)
			evt := receiveWTO(events)
			Expect(evt).To(Equal(workflowEvent{
				appError: &handler.ErrorDTO{
					Message: "failed to list repositories",
					Code:    new(502),
				},
			}))
		})
	})

	It("emits a heartbeat comment on demand", func() {
		w := scm.WorkflowWatchStub{C: make(chan scm.WorkflowRunsEvent)}
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return &w, nil
			},
		}

		beat, factory := ticker.CreateFakeTickerFactory()
		respBody := startWatchStream(scmClient, factory)

		go func() {
			beat()
			w.Stop()
		}()
		bs, err := io.ReadAll(respBody)
		Expect(err).To(BeNil())
		Expect(bs).To(Equal([]byte{':', '\n', '\n'}))
	})

	It("emits an SSE frame per snapshot, keyed by owner/repo in workflow run vocabulary", func() {
		ch := make(chan scm.WorkflowRunsEvent, 4)
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return &scm.WorkflowWatchStub{C: ch}, nil
			},
		}

		respBody := startWatchStream(scmClient, ticker.SilentTickerFactory())

		ch <- scm.WorkflowRunsEvent{
			Runs: map[string]scm.WorkflowRun{
				"alice/fn": {Status: scm.InProgress},
			},
		}
		ch <- scm.WorkflowRunsEvent{
			Runs: map[string]scm.WorkflowRun{
				"alice/fn": {
					ID:      1,
					Status:  scm.Failed,
					HTMLURL: "https://github.com/alice/fn/actions/runs/1",
				},
			},
		}

		events := readWorkflowEventStream(respBody)

		first := receiveWTO(events)
		Expect(first).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{
				"alice/fn": {Status: "InProgress"},
			},
		}))

		second := receiveWTO(events)
		Expect(second).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{
				"alice/fn": {
					ID:     1,
					Status: "Failed",
					URL:    "https://github.com/alice/fn/actions/runs/1",
				},
			},
		}))
	})

	It("omits the optional fields for a repo with no run", func() {
		ch := make(chan scm.WorkflowRunsEvent, 1)
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return &scm.WorkflowWatchStub{C: ch}, nil
			},
		}

		respBody := startWatchStream(scmClient, ticker.SilentTickerFactory())

		ch <- scm.WorkflowRunsEvent{
			Runs: map[string]scm.WorkflowRun{"alice/fn": {}},
		}

		events := readWorkflowEventStream(respBody)
		evt := receiveWTO(events)
		Expect(evt).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{
				"alice/fn": {Status: "None"},
			},
		}))
	})

	It("ends the stream when the watch channel closes", func() {
		ch := make(chan scm.WorkflowRunsEvent)
		tw := &scm.WorkflowWatchStub{C: ch}
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return tw, nil
			},
		}

		respBody := startWatchStream(scmClient, ticker.SilentTickerFactory())

		ch <- scm.WorkflowRunsEvent{
			Runs: map[string]scm.WorkflowRun{"alice/fn": {Status: scm.InProgress}},
		}

		events := readWorkflowEventStream(respBody)
		first := receiveWTO(events)
		Expect(first).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{
				"alice/fn": {Status: "InProgress"},
			},
		}))

		// Closing the watch signals the stream ended (e.g. the token was revoked
		// mid-stream); the handler closes the SSE stream, the body reaches EOF,
		// and receiveWTO returns without timing out, proving the stream closed.
		tw.Stop()
		receiveWTO(events)
	})

	It("sends an SSE error event and continues the stream when the watch fails", func() {
		ch := make(chan scm.WorkflowRunsEvent, 2)
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return &scm.WorkflowWatchStub{C: ch}, nil
			},
		}

		respBody := startWatchStream(scmClient, ticker.SilentTickerFactory())

		// Emit an error from the watch
		watchErr := errors.New("github API rate limited")
		ch <- scm.WorkflowRunsEvent{Err: watchErr}
		ch <- scm.WorkflowRunsEvent{Runs: map[string]scm.WorkflowRun{
			"alice/fn": {
				Status:  scm.Succeeded,
				HTMLURL: "example.com/run/1",
			},
		}}

		events := readWorkflowEventStream(respBody)

		// Verify the error event is sent
		errorEvt := receiveWTO(events)
		Expect(errorEvt).To(Equal(workflowEvent{
			appError: &handler.ErrorDTO{
				Message: "Unable to fetch workflow run status. Please try again later.",
			},
		}))

		// Verify the stream continues with workflow run status
		statusEvt := receiveWTO(events)
		Expect(statusEvt).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{
				"alice/fn": {
					Status: "Succeeded",
					URL:    "example.com/run/1",
				},
			},
		}))
	})

	It("calls watch.Stop() when the request context is cancelled to halt polling", func() {
		ch := make(chan scm.WorkflowRunsEvent)
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return &scm.WorkflowWatchStub{C: ch}, nil
			},
		}

		beat, factory := ticker.CreateFakeTickerFactory()
		mux := http.NewServeMux()
		mux.HandleFunc("GET /watch", workflowRunWatchWithSCMClient(scmClient, handler.WithHeartbeatTickerFactory(factory)))
		ts := httptest.NewServer(mux)
		DeferCleanup(ts.Close)

		ctx, cancel := context.WithCancel(context.Background())
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/watch", nil)
		Expect(err).NotTo(HaveOccurred())
		authenticate(req)

		resp, err := ts.Client().Do(req)
		Expect(err).NotTo(HaveOccurred())
		DeferCleanup(func() { resp.Body.Close() })

		reader := bufio.NewReader(resp.Body)
		go beat()
		_, err = reader.ReadString('\n')
		Expect(err).NotTo(HaveOccurred())

		cancel()

		select {
		case <-ch:
			// Success: Stop was called
		case <-time.After(2 * time.Second):
			Fail("expected watch.Stop() to be called when request context is cancelled")
		}
	})

	It("sends a 401 app-error event when the watch fails with an auth error", func() {
		ch := make(chan scm.WorkflowRunsEvent, 1)
		scmClient := &scm.ClientStub{
			OnWatchWorkflowRuns: func(ctx context.Context, workflowFilename string) (scm.WorkflowWatch, error) {
				return &scm.WorkflowWatchStub{C: ch}, nil
			},
		}
		ch <- scm.WorkflowRunsEvent{
			Err: fmt.Errorf("auth issue: %w", scm.ErrUnauthorized),
		}
		respBody := startWatchStream(scmClient, ticker.SilentTickerFactory())
		events := readWorkflowEventStream(respBody)
		evt := receiveWTO(events)
		Expect(evt).To(Equal(workflowEvent{
			appError: &handler.ErrorDTO{
				Message: "Authentication failed. Please check your access token.",
				Code:    new(401),
			},
		}))
	})

	It("validate test auxiliaries", func() {
		r := strings.NewReader(`:
event: app-error
data: {"message": "some error",
data: "code": 401}

:

event: workflow-run-status
data: {"alice/fn": 
data: {"status": "InProgress"}}

`)

		var events = readWorkflowEventStream(r)
		first := receiveWTO(events)
		Expect(first).To(Equal(workflowEvent{
			appError: &handler.ErrorDTO{
				Message: "some error",
				Code:    new(401),
			},
		}))
		second := receiveWTO(events)
		Expect(second).To(Equal(workflowEvent{
			workflowRunStatus: map[string]handler.WorkflowRunDTO{
				"alice/fn": {Status: "InProgress"},
			},
		}))
	})
})

// workflowRunWatchWithSCMClient returns the handler wired to stub instead of the SCM
// registry it defaults to, ignoring the token the way the stubs ignore
// authentication. Any opts are applied after, so a spec can name its heartbeat.
func workflowRunWatchWithSCMClient(scmClient scm.Client, opts ...handler.WatchOption) http.HandlerFunc {
	withStub := handler.WithSCMFactory(func(string) scm.Client { return scmClient })
	withCP := handler.WithCredentialsProvider(workflowCredentialProvider())
	return handler.WorkflowRunWatch(append([]handler.WatchOption{withStub, withCP}, opts...)...)
}

func receiveWTO(ch <-chan workflowEvent) workflowEvent {
	select {
	case e := <-ch:
		return e
	case <-time.After(time.Second * 1):
		Fail("receive timeout", 1)
		return workflowEvent{err: errors.New("timeout")}
	}
}

type workflowEvent struct {
	workflowRunStatus map[string]handler.WorkflowRunDTO
	appError          *handler.ErrorDTO
	err               error
}

func readWorkflowEventStream(r io.Reader) <-chan workflowEvent {
	ch := make(chan workflowEvent)
	stream := readSSEEventStream(bufio.NewReader(r), map[string]reflect.Type{
		"app-error":           reflect.TypeFor[handler.ErrorDTO](),
		"workflow-run-status": reflect.TypeFor[map[string]handler.WorkflowRunDTO](),
	})
	go func() {
		defer close(ch)
		for e := range stream {
			if e.Err != nil {
				ch <- workflowEvent{err: e.Err}
				continue
			}
			switch d := e.Data.(type) {
			case map[string]handler.WorkflowRunDTO:
				ch <- workflowEvent{workflowRunStatus: d}
			case handler.ErrorDTO:
				ch <- workflowEvent{appError: &d}
			default:
				ch <- workflowEvent{err: fmt.Errorf("unexpected event: (name: %q; type: %T)", e.Name, e.Data)}
			}
		}
	}()
	return ch
}

type event struct {
	Name string
	Data any
	Err  error
}

func readSSEEventStream(
	r *bufio.Reader,
	eventMapping map[string]reflect.Type,
) <-chan event {
	out := make(chan event)

	go func() {
		defer close(out)

		for {
			name, raw, err := readSSEEvent[json.RawMessage](r)
			if err != nil {
				if !errors.Is(err, io.EOF) {
					out <- event{Name: name, Err: err}
				}
				return
			}

			typ, ok := eventMapping[name]
			if !ok || typ == nil {
				out <- event{
					Name: name,
					Err:  fmt.Errorf("no data type registered for SSE event %q", name),
				}
				return
			}

			// New(T) yields *T, which Unmarshal can populate.
			// This also works when T itself is a pointer type.
			value := reflect.New(typ)
			if err := json.Unmarshal(raw, value.Interface()); err != nil {
				out <- event{
					Name: name,
					Err:  fmt.Errorf("cannot decode SSE event %q as %v: %w", name, typ, err),
				}
				return
			}

			out <- event{Name: name, Data: value.Elem().Interface()}
		}
	}()

	return out
}

func readSSEEvent[T any](r *bufio.Reader) (name string, data T, err error) {
	var payload bytes.Buffer
	var hasData bool

	for {
		line, readErr := readSSELine(r)
		if readErr != nil {
			// EOF does not dispatch an unterminated event.
			if readErr == io.EOF {
				return "", data, io.EOF
			}
			return "", data, fmt.Errorf("cannot read SSE line: %w", readErr)
		}

		if len(line) == 0 {
			if !hasData {
				// Discard this block, including any event name.
				name = ""
				continue
			}

			if name == "" {
				name = "message"
			}

			// Each data field appends a newline; remove only the last one.
			body := payload.Bytes()
			body = body[:len(body)-1]
			if err := json.Unmarshal(body, &data); err != nil {
				var zero T
				return name, zero, fmt.Errorf("cannot deserialize event JSON: %w", err)
			}
			return name, data, nil
		}

		if line[0] == ':' {
			continue // A comment consumes only its own line.
		}

		var field []byte
		var value []byte
		var ok bool
		if field, value, ok = bytes.Cut(line, []byte{':'}); ok {
			if len(value) > 0 && value[0] == ' ' {
				value = value[1:] // Strip exactly one ASCII space.
			}
		}

		switch string(field) {
		case "event":
			name = string(value)
		case "data":
			hasData = true
			payload.Write(value)
			payload.WriteByte('\n')
		default:
			// Includes id/retry: this API does not expose that metadata.
		}
	}
}

// readSSELine reads one complete line without its terminator.
// Unlike ReadLine, it handles bare CR and has no buffer-fragment boundary.
func readSSELine(r *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		b, err := r.ReadByte()
		if err != nil {
			return nil, err
		}
		switch b {
		case '\n':
			return line, nil
		case '\r':
			// CRLF is one terminator; leave any other byte unread.
			if next, err := r.Peek(1); err == nil && next[0] == '\n' {
				if _, err := r.ReadByte(); err != nil {
					return nil, err
				}
			}
			return line, nil
		default:
			line = append(line, b)
		}
	}
}

func startWatchStream(scmClient scm.Client, factory ticker.Factory) io.Reader {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /watch", workflowRunWatchWithSCMClient(scmClient, handler.WithHeartbeatTickerFactory(factory)))
	ts := httptest.NewServer(mux)
	DeferCleanup(ts.Close)

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, ts.URL+"/watch", nil)
	Expect(err).NotTo(HaveOccurred())
	authenticate(req)
	resp, err := ts.Client().Do(req) //nolint:bodyclose // DeferCleanup handles response body closure
	Expect(err).NotTo(HaveOccurred())
	DeferCleanup(func() { resp.Body.Close() })
	Expect(resp.Header.Get("Content-Type")).To(Equal("text/event-stream"))
	return resp.Body
}

func authenticate(req *http.Request) {
	req.Header.Set("Authorization", "Bearer ocp-token")
}

func workflowCredentialProvider() credentials.Provider {
	return credentials.MapProvider{
		"ocp-token": {Owner: "tester", Token: "test-pat", Type: credentials.CredentialTypePAT},
	}
}
