package handler

import (
	"log/slog"
	"net/http"
	"slices"

	"github.com/openshift/faas-console-plugin/backend/cluster"
)

type projectsResponse struct {
	Projects       []string `json:"projects"`
	SystemProjects []string `json:"systemProjects"`
}

// HandleListProjects returns the OpenShift projects visible to the caller, as
// function deployment targets. OpenShift scopes the list to the caller, so a
// developer sees their own projects and a cluster admin sees every project.
// Platform projects are also listed in SystemProjects so the UI can warn before
// deploying there; deploying to them is not blocked.
func (h *Handlers) HandleListProjects(w http.ResponseWriter, r *http.Request) {
	ocpToken := ocpTokenFrom(r.Context())

	cl, err := newClusterClient(h.kubeHost, ocpToken, h.caCert)
	if err != nil {
		slog.Error("failed to connect to cluster", "err", err)
		writeError(w, http.StatusBadGateway, "failed to connect to cluster")
		return
	}

	projects, err := cl.ListProjects(r.Context())
	if err != nil {
		slog.Error("failed to list projects", "err", err)
		writeError(w, http.StatusBadGateway, "failed to list projects")
		return
	}

	resp := projectsResponse{
		Projects:       make([]string, 0, len(projects)),
		SystemProjects: []string{},
	}
	for _, p := range projects {
		resp.Projects = append(resp.Projects, p)
		if cluster.IsSystemProject(p) {
			resp.SystemProjects = append(resp.SystemProjects, p)
		}
	}
	slices.Sort(resp.Projects)
	slices.Sort(resp.SystemProjects)

	writeJSON(w, http.StatusOK, resp)
}
