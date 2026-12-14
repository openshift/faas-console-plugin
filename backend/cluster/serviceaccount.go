package cluster

import (
	"context"
	"fmt"
	"log/slog"

	authenticationv1 "k8s.io/api/authentication/v1"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// saName is the ServiceAccount the generated GitHub Actions workflow deploys as.
const saName = "func-scm"

func (c *k8sClient) CreateServiceAccount(ctx context.Context, namespace string) (bool, error) {
	sa := &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{Name: saName, Namespace: namespace},
	}
	_, err := c.kubeClient.CoreV1().ServiceAccounts(namespace).Create(ctx, sa, metav1.CreateOptions{})
	if k8serrors.IsAlreadyExists(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("create service account: %w", err)
	}
	return true, nil
}

func (c *k8sClient) DeleteServiceAccount(ctx context.Context, namespace string) error {
	err := c.kubeClient.CoreV1().ServiceAccounts(namespace).Delete(ctx, saName, metav1.DeleteOptions{})
	if k8serrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("delete service account: %w", err)
	}
	return nil
}

func (c *k8sClient) RequestToken(ctx context.Context, namespace string, saTokenExpiry int64) (*authenticationv1.TokenRequestStatus, error) {
	result, err := c.kubeClient.CoreV1().ServiceAccounts(namespace).CreateToken(ctx, saName, &authenticationv1.TokenRequest{
		Spec: authenticationv1.TokenRequestSpec{
			ExpirationSeconds: &saTokenExpiry,
		},
	}, metav1.CreateOptions{})
	if err != nil {
		return nil, fmt.Errorf("request token: %w", err)
	}
	slog.Info("service account token issued", "namespace", namespace, "expires", result.Status.ExpirationTimestamp)
	return &result.Status, nil
}
