package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	"github.com/openshift/faas-console-plugin/backend/cluster"
)

func projectsRequest() *http.Request {
	return httptest.NewRequestWithContext(testOCPTokenContext(), http.MethodGet, "/api/v1/projects", nil)
}

var _ = Describe("GET /api/v1/projects", func() {
	projects := func(names ...string) func(context.Context) ([]string, error) {
		return func(context.Context) ([]string, error) { return names, nil }
	}

	It("returns every project visible to the caller, sorted, and flags the system ones", func() {
		withClusterStub(&cluster.ClientStub{
			OnListProjects: projects("team-b", "openshift-monitoring", "default", "team-a", "kube-system"),
		})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleListProjects(w, projectsRequest())

		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(w.Body.String()).To(MatchJSON(`{
			"projects": ["default", "kube-system", "openshift-monitoring", "team-a", "team-b"],
			"systemProjects": ["default", "kube-system", "openshift-monitoring"]
		}`))
	})

	It("returns empty lists rather than null when the caller has no projects", func() {
		withClusterStub(&cluster.ClientStub{OnListProjects: projects()})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleListProjects(w, projectsRequest())

		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(w.Body.String()).To(MatchJSON(`{"projects": [], "systemProjects": []}`))
	})

	It("connects to the cluster with the caller's token", func() {
		var gotToken string
		orig := newClusterClient
		newClusterClient = func(host, token string, caCert []byte) (cluster.Client, error) {
			gotToken = token
			return &cluster.ClientStub{}, nil
		}
		DeferCleanup(func() { newClusterClient = orig })

		w := httptest.NewRecorder()
		(&Handlers{}).HandleListProjects(w, projectsRequest())

		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(gotToken).To(Equal(testOCPToken))
	})

	It("returns 502 when the cluster cannot be reached", func() {
		withClusterClientError(errors.New("no route to host"))

		w := httptest.NewRecorder()
		(&Handlers{}).HandleListProjects(w, projectsRequest())

		Expect(w.Code).To(Equal(http.StatusBadGateway))
	})

	It("returns 502 when listing projects fails", func() {
		withClusterStub(&cluster.ClientStub{
			OnListProjects: func(context.Context) ([]string, error) { return nil, errors.New("boom") },
		})

		w := httptest.NewRecorder()
		(&Handlers{}).HandleListProjects(w, projectsRequest())

		Expect(w.Code).To(Equal(http.StatusBadGateway))
	})
})
