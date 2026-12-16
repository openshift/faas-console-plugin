package cluster

import (
	"context"
	"fmt"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

var (
	// systemProjects are platform projects matched by exact name. Knative's
	// projects are listed by name rather than by a "knative-" prefix, so a user
	// project such as "knative-demo" is not flagged.
	systemProjects = []string{
		"default",
		"openshift",
		"knative-serving",
		"knative-serving-ingress",
		"knative-eventing",
	}
	// systemProjectPrefixes are reserved by OpenShift: project requests for
	// names with these prefixes are rejected, so only the platform (or a
	// cluster admin creating namespaces directly) owns them.
	systemProjectPrefixes = []string{"openshift-", "kube-"}
)

// ListProjects returns the names of the active projects the caller can see.
// OpenShift scopes the project list to the caller, so this is the set of
// projects the user has access to, without needing cluster-wide list on
// namespaces. Projects that are being deleted are left out.
func (c *k8sClient) ListProjects(ctx context.Context) ([]string, error) {
	list, err := c.projectClient.ProjectV1().Projects().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list projects: %w", err)
	}
	names := make([]string, 0, len(list.Items))
	for _, p := range list.Items {
		if p.Status.Phase != corev1.NamespaceActive {
			continue
		}
		names = append(names, p.Name)
	}
	return names, nil
}

// CheckProject reports whether project exists, is active, and the caller may
// access it. It reads the project's namespace through the core API, which
// project members can get through their role binding.
func (c *k8sClient) CheckProject(ctx context.Context, project string) error {
	ns, err := c.kubeClient.CoreV1().Namespaces().Get(ctx, project, metav1.GetOptions{})
	if k8serrors.IsNotFound(err) {
		return ErrProjectNotFound
	}
	if k8serrors.IsForbidden(err) {
		return ErrProjectForbidden
	}
	if err != nil {
		return fmt.Errorf("get project %s: %w", project, err)
	}
	if ns.Status.Phase == corev1.NamespaceTerminating {
		return ErrProjectTerminating
	}
	return nil
}

// IsSystemProject reports whether name is a project that belongs to the
// platform rather than to user workloads. It is used to warn before deploying
// a function there; it does not block deployment.
func IsSystemProject(name string) bool {
	if slices.Contains(systemProjects, name) {
		return true
	}
	return slices.ContainsFunc(systemProjectPrefixes, func(prefix string) bool {
		return strings.HasPrefix(name, prefix)
	})
}
