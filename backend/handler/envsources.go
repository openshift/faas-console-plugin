package handler

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	k8svalidation "k8s.io/apimachinery/pkg/util/validation"

	"github.com/openshift/faas-console-plugin/backend/cluster"
)

// HandleListSecrets returns the Secrets in a project as names and key names,
// for picking environment variable sources. Secret values are never returned.
func (h *Handlers) HandleListSecrets(w http.ResponseWriter, r *http.Request) {
	h.handleListKeyedResources(w, r, "secrets", cluster.Client.ListSecrets)
}

// HandleListConfigMaps returns the ConfigMaps in a project as names and key
// names, for picking environment variable sources.
func (h *Handlers) HandleListConfigMaps(w http.ResponseWriter, r *http.Request) {
	h.handleListKeyedResources(w, r, "config maps", cluster.Client.ListConfigMaps)
}

func (h *Handlers) handleListKeyedResources(
	w http.ResponseWriter,
	r *http.Request,
	kind string,
	list func(cluster.Client, context.Context, string) ([]cluster.KeyedResource, error),
) {
	ocpToken := ocpTokenFrom(r.Context())
	project := r.PathValue("project")
	if errs := k8svalidation.IsDNS1123Label(project); len(errs) > 0 {
		writeError(w, http.StatusBadRequest, "invalid project: "+errs[0])
		return
	}

	cl, err := newClusterClient(h.kubeHost, ocpToken, h.caCert)
	if err != nil {
		slog.Error("failed to connect to cluster", "err", err)
		writeError(w, http.StatusBadGateway, "failed to connect to cluster")
		return
	}

	items, err := list(cl, r.Context(), project)
	if errors.Is(err, cluster.ErrResourceForbidden) {
		writeError(w, http.StatusForbidden, "not allowed to list "+kind+" in project "+project)
		return
	}
	if err != nil {
		slog.Error("failed to list "+kind, "project", project, "err", err)
		writeError(w, http.StatusBadGateway, "failed to list "+kind)
		return
	}

	writeJSON(w, http.StatusOK, items)
}
