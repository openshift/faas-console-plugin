package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	"github.com/openshift/faas-console-plugin/backend/config"
	"github.com/openshift/faas-console-plugin/backend/scm"
)

// deployFunctionRequest builds a deploy request carrying the stored SCM
// credential, as RequireSCMCredential would hand it to the handler.
func deployFunctionRequest(owner, name string, body []byte) *http.Request {
	req := httptest.NewRequestWithContext(testCredentialContext(), http.MethodPost,
		"/api/v1/func/"+owner+"/"+name+"/deploy", bytes.NewBuffer(body))
	req.SetPathValue("owner", owner)
	req.SetPathValue("name", name)
	return req
}

func deployBody(branch string) []byte {
	body, _ := json.Marshal(deployRequest{Branch: branch})
	return body
}

var _ = Describe("POST /api/v1/func/{owner}/{name}/deploy", func() {
	It("dispatches the function's workflow on the branch and returns the started run", func() {
		var gotOwner, gotRepo, gotFile, gotRef string
		withSCMStub(&scm.ClientStub{
			OnDispatchWorkflow: func(ctx context.Context, owner, repo, workflowFileName, ref string) (scm.DispatchedRun, error) {
				gotOwner, gotRepo, gotFile, gotRef = owner, repo, workflowFileName, ref
				return scm.DispatchedRun{ID: 7, HTMLURL: "https://github.com/alice/my-func/actions/runs/7"}, nil
			},
		})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("main")))

		Expect(w.Code).To(Equal(http.StatusAccepted))
		Expect(w.Body.String()).To(MatchJSON(`{"runId": 7, "url": "https://github.com/alice/my-func/actions/runs/7"}`))
		Expect(gotOwner).To(Equal("alice"))
		Expect(gotRepo).To(Equal("my-func"))
		Expect(gotFile).To(Equal("func-deploy.yaml"))
		Expect(gotRef).To(Equal("main"))
	})

	It("returns an empty body when the SCM does not report the started run", func() {
		withSCMStub(&scm.ClientStub{})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("main")))

		Expect(w.Code).To(Equal(http.StatusAccepted))
		Expect(w.Body.String()).To(MatchJSON(`{}`))
	})

	It("calls GitHub with the caller's stored token", func() {
		var gotToken string
		orig := config.SCMRegistry
		config.SCMRegistry = scm.Registry{
			scm.GitHub: func(token string) scm.Client {
				gotToken = token
				return &scm.ClientStub{}
			},
		}
		DeferCleanup(func() { config.SCMRegistry = orig })

		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("main")))

		Expect(w.Code).To(Equal(http.StatusAccepted))
		Expect(gotToken).To(Equal("test-pat"))
	})

	It("rejects an invalid owner", func() {
		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("../evil", "my-func", deployBody("main")))

		Expect(w.Code).To(Equal(http.StatusBadRequest))
	})

	It("rejects a malformed request body", func() {
		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", []byte("not json")))

		Expect(w.Code).To(Equal(http.StatusBadRequest))
	})

	It("rejects an empty branch", func() {
		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("")))

		Expect(w.Code).To(Equal(http.StatusBadRequest))
	})

	It("rejects a branch with a refs/ prefix", func() {
		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("refs/heads/main")))

		Expect(w.Code).To(Equal(http.StatusBadRequest))
	})

	It("returns 401 when the stored SCM token is rejected", func() {
		withSCMStub(&scm.ClientStub{
			OnDispatchWorkflow: func(ctx context.Context, owner, repo, workflowFileName, ref string) (scm.DispatchedRun, error) {
				return scm.DispatchedRun{}, scm.ErrUnauthorized
			},
		})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("main")))

		Expect(w.Code).To(Equal(http.StatusUnauthorized))
	})

	It("returns 502 when the SCM API is unavailable", func() {
		withSCMStub(&scm.ClientStub{
			OnDispatchWorkflow: func(ctx context.Context, owner, repo, workflowFileName, ref string) (scm.DispatchedRun, error) {
				return scm.DispatchedRun{}, errors.New("connection refused")
			},
		})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleFuncDeploy(w, deployFunctionRequest("alice", "my-func", deployBody("main")))

		Expect(w.Code).To(Equal(http.StatusBadGateway))
	})
})
