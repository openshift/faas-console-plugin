package cluster

import (
	"context"
	"fmt"
	"log/slog"

	rbacv1 "k8s.io/api/rbac/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// roleName is the Role granting the deploy ServiceAccount access to the
// resources a function deployment manages.
const roleName = "func-scm-deployer"

type Provisioned struct {
	ServiceAccount      bool
	Role                bool
	RoleBinding         bool
	ImageBuilderBinding bool
}

func ProvisionRBAC(ctx context.Context, client Client, namespace string) (Provisioned, error) {
	var p Provisioned
	var err error

	p.ServiceAccount, err = client.CreateServiceAccount(ctx, namespace)
	if err != nil {
		return p, fmt.Errorf("create service account: %w", err)
	}
	p.Role, err = client.ApplyRole(ctx, namespace)
	if err != nil {
		return p, fmt.Errorf("apply role: %w", err)
	}
	p.RoleBinding, err = client.CreateRoleBinding(ctx, namespace)
	if err != nil {
		return p, fmt.Errorf("create role binding: %w", err)
	}
	p.ImageBuilderBinding, err = client.CreateImageBuilderBinding(ctx, namespace)
	if err != nil {
		return p, fmt.Errorf("create image builder binding: %w", err)
	}

	return p, nil
}

func RollbackProvisionedRBAC(ctx context.Context, client Client, namespace string, p Provisioned) {
	if p.ImageBuilderBinding {
		if err := client.DeleteImageBuilderBinding(ctx, namespace); err != nil {
			slog.Warn("rollback: failed to delete image builder binding", "namespace", namespace, "err", err)
		}
	}
	if p.RoleBinding {
		if err := client.DeleteRoleBinding(ctx, namespace); err != nil {
			slog.Warn("rollback: failed to delete role binding", "namespace", namespace, "err", err)
		}
	}
	if p.Role {
		if err := client.DeleteRole(ctx, namespace); err != nil {
			slog.Warn("rollback: failed to delete role", "namespace", namespace, "err", err)
		}
	}
	if p.ServiceAccount {
		if err := client.DeleteServiceAccount(ctx, namespace); err != nil {
			slog.Warn("rollback: failed to delete service account", "namespace", namespace, "err", err)
		}
	}
}

func (c *k8sClient) ApplyRole(ctx context.Context, namespace string) (bool, error) {
	body := roleBody(namespace)
	_, err := c.kubeClient.RbacV1().Roles(namespace).Create(ctx, body, metav1.CreateOptions{})
	if err == nil {
		return true, nil
	}
	if !k8serrors.IsAlreadyExists(err) {
		return false, fmt.Errorf("create role: %w", err)
	}

	existing, err := c.kubeClient.RbacV1().Roles(namespace).Get(ctx, roleName, metav1.GetOptions{})
	if err != nil {
		return false, fmt.Errorf("get existing role: %w", err)
	}
	if existing.ResourceVersion == "" {
		return false, fmt.Errorf("role metadata missing resourceVersion")
	}
	body.ResourceVersion = existing.ResourceVersion
	if _, err = c.kubeClient.RbacV1().Roles(namespace).Update(ctx, body, metav1.UpdateOptions{}); err != nil {
		return false, fmt.Errorf("update role: %w", err)
	}
	return false, nil
}

func (c *k8sClient) DeleteRole(ctx context.Context, namespace string) error {
	err := c.kubeClient.RbacV1().Roles(namespace).Delete(ctx, roleName, metav1.DeleteOptions{})
	if k8serrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("delete role: %w", err)
	}
	return nil
}

func (c *k8sClient) CreateRoleBinding(ctx context.Context, namespace string) (bool, error) {
	rb := &rbacv1.RoleBinding{
		ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: namespace},
		Subjects:   []rbacv1.Subject{{Kind: "ServiceAccount", Name: saName, Namespace: namespace}},
		RoleRef: rbacv1.RoleRef{
			APIGroup: "rbac.authorization.k8s.io",
			Kind:     "Role",
			Name:     roleName,
		},
	}
	_, err := c.kubeClient.RbacV1().RoleBindings(namespace).Create(ctx, rb, metav1.CreateOptions{})
	if k8serrors.IsAlreadyExists(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("create role binding: %w", err)
	}
	return true, nil
}

func (c *k8sClient) DeleteRoleBinding(ctx context.Context, namespace string) error {
	err := c.kubeClient.RbacV1().RoleBindings(namespace).Delete(ctx, roleName, metav1.DeleteOptions{})
	if k8serrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("delete role binding: %w", err)
	}
	return nil
}

func (c *k8sClient) CreateImageBuilderBinding(ctx context.Context, namespace string) (bool, error) {
	name := saName + "-image-builder"
	rb := &rbacv1.RoleBinding{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace},
		Subjects:   []rbacv1.Subject{{Kind: "ServiceAccount", Name: saName, Namespace: namespace}},
		RoleRef: rbacv1.RoleRef{
			APIGroup: "rbac.authorization.k8s.io",
			Kind:     "ClusterRole",
			Name:     "system:image-builder",
		},
	}
	_, err := c.kubeClient.RbacV1().RoleBindings(namespace).Create(ctx, rb, metav1.CreateOptions{})
	if k8serrors.IsAlreadyExists(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("create image builder binding: %w", err)
	}
	return true, nil
}

func (c *k8sClient) DeleteImageBuilderBinding(ctx context.Context, namespace string) error {
	name := saName + "-image-builder"
	err := c.kubeClient.RbacV1().RoleBindings(namespace).Delete(ctx, name, metav1.DeleteOptions{})
	if k8serrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("delete image builder binding: %w", err)
	}
	return nil
}

func roleBody(namespace string) *rbacv1.Role {
	allVerbs := []string{"get", "list", "watch", "create", "update", "patch", "delete"}
	return &rbacv1.Role{
		ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: namespace},
		Rules: []rbacv1.PolicyRule{
			{
				APIGroups: []string{""},
				Resources: []string{"pods", "pods/exec", "services", "configmaps"},
				Verbs:     allVerbs,
			},
			{
				APIGroups: []string{""},
				Resources: []string{"secrets", "serviceaccounts"},
				Verbs:     []string{"get", "list", "watch"},
			},
			{
				APIGroups: []string{"apps"},
				Resources: []string{"deployments"},
				Verbs:     allVerbs,
			},
			{
				APIGroups: []string{"image.openshift.io"},
				Resources: []string{"imagestreams", "imagestreamtags"},
				Verbs:     allVerbs,
			},
			{
				APIGroups: []string{"serving.knative.dev"},
				Resources: []string{"services", "routes", "revisions"},
				Verbs:     allVerbs,
			},
		},
	}
}
