package handler

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/openshift/faas-console-plugin/backend/config"
	"github.com/openshift/faas-console-plugin/backend/functions"
	"github.com/openshift/faas-console-plugin/backend/scm"
)

type deployRequest struct {
	Branch string `json:"branch"`
}

// deployResponse identifies the workflow run the deploy started, so the UI can
// show it before the workflow run watch reports it. Fields are omitted when
// the SCM did not report run details.
type deployResponse struct {
	RunID int64  `json:"runId,omitempty"`
	URL   string `json:"url,omitempty"`
}

// HandleFuncDeploy deploys a function by triggering the workflow_dispatch event
// of its generated GitHub Actions workflow on the given branch.
func (h *Handlers) HandleFuncDeploy(w http.ResponseWriter, r *http.Request) {
	credential := credentialFrom(r.Context())

	owner := r.PathValue("owner")
	name := r.PathValue("name")
	if !validSCMName.MatchString(owner) || !validSCMName.MatchString(name) {
		writeError(w, http.StatusBadRequest, "invalid owner or repository name")
		return
	}

	var req deployRequest
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !validBranch.MatchString(req.Branch) || strings.HasPrefix(req.Branch, "refs/") {
		writeError(w, http.StatusBadRequest, "invalid branch name")
		return
	}

	client := config.SCMRegistry.Client(scm.DefaultPlatform, credential.Token)
	run, err := client.DispatchWorkflow(r.Context(), owner, name, functions.WorkflowFilename, req.Branch)
	if err != nil {
		if errors.Is(err, scm.ErrUnauthorized) {
			writeError(w, http.StatusUnauthorized, "invalid SCM token")
			return
		}
		slog.Error("failed to dispatch workflow", "owner", owner, "repo", name, "err", err)
		writeError(w, http.StatusBadGateway, "failed to trigger deploy workflow")
		return
	}

	writeJSON(w, http.StatusAccepted, deployResponse{RunID: run.ID, URL: run.HTMLURL})
}
