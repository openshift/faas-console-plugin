package cluster

import (
	"context"
	"fmt"
	"slices"

	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// ListSecrets returns the Secrets in project with their key names only.
// Listing in a project that does not exist returns an empty list.
func (c *k8sClient) ListSecrets(ctx context.Context, project string) ([]KeyedResource, error) {
	list, err := c.kubeClient.CoreV1().Secrets(project).List(ctx, metav1.ListOptions{})
	if k8serrors.IsForbidden(err) {
		return nil, ErrResourceForbidden
	}
	if err != nil {
		return nil, fmt.Errorf("list secrets in %s: %w", project, err)
	}
	result := make([]KeyedResource, 0, len(list.Items))
	for _, s := range list.Items {
		result = append(result, KeyedResource{Name: s.Name, Keys: keyNames(s.Data)})
	}
	return result, nil
}

// ListConfigMaps returns the ConfigMaps in project with their key names only.
// Listing in a project that does not exist returns an empty list. Only data keys
// are returned: the kubelet resolves a configMapKeyRef env var from data, never
// from binaryData, so a binaryData key would fail the pod at start.
func (c *k8sClient) ListConfigMaps(ctx context.Context, project string) ([]KeyedResource, error) {
	list, err := c.kubeClient.CoreV1().ConfigMaps(project).List(ctx, metav1.ListOptions{})
	if k8serrors.IsForbidden(err) {
		return nil, ErrResourceForbidden
	}
	if err != nil {
		return nil, fmt.Errorf("list config maps in %s: %w", project, err)
	}
	result := make([]KeyedResource, 0, len(list.Items))
	for _, cm := range list.Items {
		result = append(result, KeyedResource{Name: cm.Name, Keys: keyNames(cm.Data)})
	}
	return result, nil
}

// keyNames returns the sorted keys of m, as an empty (not nil) slice when m is
// empty so they serialize as [] rather than null.
func keyNames[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
