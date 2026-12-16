package cluster

import (
	"context"
	"errors"
	"fmt"
	"time"

	projectclientset "github.com/openshift/client-go/project/clientset/versioned"
	"github.com/openshift/faas-console-plugin/backend/kube"
	authenticationv1 "k8s.io/api/authentication/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

var (
	ErrProjectForbidden = errors.New("project access denied")
	ErrProjectNotFound  = errors.New("project not found")
	// ErrProjectTerminating reports that the project is being deleted, so
	// nothing new can be deployed to it.
	ErrProjectTerminating = errors.New("project is being deleted")
	// ErrResourceForbidden reports that the caller may not access a resource
	// inside a project, such as listing its Secrets, even if the project
	// itself is accessible.
	ErrResourceForbidden = errors.New("resource access denied")
)

// Client is the cluster API used by the handlers. The k8sClient implementation
// is split by resource: serviceaccount.go, rbac.go, projects.go and
// envsources.go.
type Client interface {
	// Service accounts (serviceaccount.go)
	CreateServiceAccount(ctx context.Context, namespace string) (bool, error)
	DeleteServiceAccount(ctx context.Context, namespace string) error
	RequestToken(ctx context.Context, namespace string, saTokenExpiry int64) (*authenticationv1.TokenRequestStatus, error)

	// RBAC (rbac.go)
	ApplyRole(ctx context.Context, namespace string) (bool, error)
	DeleteRole(ctx context.Context, namespace string) error
	CreateRoleBinding(ctx context.Context, namespace string) (bool, error)
	DeleteRoleBinding(ctx context.Context, namespace string) error
	CreateImageBuilderBinding(ctx context.Context, namespace string) (bool, error)
	DeleteImageBuilderBinding(ctx context.Context, namespace string) error

	// Projects (projects.go)
	ListProjects(ctx context.Context) ([]string, error)
	CheckProject(ctx context.Context, project string) error

	// Environment variable sources (envsources.go)
	ListSecrets(ctx context.Context, project string) ([]KeyedResource, error)
	ListConfigMaps(ctx context.Context, project string) ([]KeyedResource, error)
}

// KeyedResource is a Secret or ConfigMap reduced to its name and key names.
// Values are never included.
type KeyedResource struct {
	Name string   `json:"name"`
	Keys []string `json:"keys"`
}

// New creates a cluster client authenticated with token.
// When host is non-empty (dev/test) it is used as the API server URL directly.
// When host is empty the standard in-cluster config is used (pod env vars + SA files).
func New(host, token string, caCert []byte) (Client, error) {
	cfg, err := kube.UserConfig(host, token, caCert)
	if err != nil {
		return nil, err
	}

	kubeClient, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, fmt.Errorf("create kubernetes client: %w", err)
	}
	projectClient, err := projectclientset.NewForConfig(cfg)
	if err != nil {
		return nil, fmt.Errorf("create project client: %w", err)
	}
	return &k8sClient{kubeClient: kubeClient, projectClient: projectClient}, nil
}

type k8sClient struct {
	kubeClient    kubernetes.Interface
	projectClient projectclientset.Interface
}

// ClientStub is a Client for tests. Each method calls its On* field when set
// and otherwise returns a successful default.
type ClientStub struct {
	OnCreateServiceAccount      func(ctx context.Context, namespace string) (bool, error)
	OnApplyRole                 func(ctx context.Context, namespace string) (bool, error)
	OnCreateRoleBinding         func(ctx context.Context, namespace string) (bool, error)
	OnCreateImageBuilderBinding func(ctx context.Context, namespace string) (bool, error)
	OnRequestToken              func(ctx context.Context, namespace string, saTokenExpiry int64) (*authenticationv1.TokenRequestStatus, error)
	OnCheckProject              func(ctx context.Context, project string) error
	OnDeleteServiceAccount      func(ctx context.Context, namespace string) error
	OnDeleteRole                func(ctx context.Context, namespace string) error
	OnDeleteRoleBinding         func(ctx context.Context, namespace string) error
	OnDeleteImageBuilderBinding func(ctx context.Context, namespace string) error
	OnListProjects              func(ctx context.Context) ([]string, error)
	OnListSecrets               func(ctx context.Context, project string) ([]KeyedResource, error)
	OnListConfigMaps            func(ctx context.Context, project string) ([]KeyedResource, error)
}

func (s *ClientStub) CreateServiceAccount(ctx context.Context, namespace string) (bool, error) {
	if s.OnCreateServiceAccount != nil {
		return s.OnCreateServiceAccount(ctx, namespace)
	}
	return true, nil
}

func (s *ClientStub) ApplyRole(ctx context.Context, namespace string) (bool, error) {
	if s.OnApplyRole != nil {
		return s.OnApplyRole(ctx, namespace)
	}
	return true, nil
}

func (s *ClientStub) CreateRoleBinding(ctx context.Context, namespace string) (bool, error) {
	if s.OnCreateRoleBinding != nil {
		return s.OnCreateRoleBinding(ctx, namespace)
	}
	return true, nil
}

func (s *ClientStub) CreateImageBuilderBinding(ctx context.Context, namespace string) (bool, error) {
	if s.OnCreateImageBuilderBinding != nil {
		return s.OnCreateImageBuilderBinding(ctx, namespace)
	}
	return true, nil
}

func (s *ClientStub) RequestToken(ctx context.Context, namespace string, saTokenExpiry int64) (*authenticationv1.TokenRequestStatus, error) {
	if s.OnRequestToken != nil {
		return s.OnRequestToken(ctx, namespace, saTokenExpiry)
	}
	return &authenticationv1.TokenRequestStatus{
		Token:               "stub-token",
		ExpirationTimestamp: metav1.NewTime(time.Now().Add(time.Duration(saTokenExpiry) * time.Second)),
	}, nil
}

func (s *ClientStub) CheckProject(ctx context.Context, project string) error {
	if s.OnCheckProject != nil {
		return s.OnCheckProject(ctx, project)
	}
	return nil
}

func (s *ClientStub) DeleteServiceAccount(ctx context.Context, namespace string) error {
	if s.OnDeleteServiceAccount != nil {
		return s.OnDeleteServiceAccount(ctx, namespace)
	}
	return nil
}

func (s *ClientStub) DeleteRole(ctx context.Context, namespace string) error {
	if s.OnDeleteRole != nil {
		return s.OnDeleteRole(ctx, namespace)
	}
	return nil
}

func (s *ClientStub) DeleteRoleBinding(ctx context.Context, namespace string) error {
	if s.OnDeleteRoleBinding != nil {
		return s.OnDeleteRoleBinding(ctx, namespace)
	}
	return nil
}

func (s *ClientStub) DeleteImageBuilderBinding(ctx context.Context, namespace string) error {
	if s.OnDeleteImageBuilderBinding != nil {
		return s.OnDeleteImageBuilderBinding(ctx, namespace)
	}
	return nil
}

func (s *ClientStub) ListProjects(ctx context.Context) ([]string, error) {
	if s.OnListProjects != nil {
		return s.OnListProjects(ctx)
	}
	return []string{}, nil
}

func (s *ClientStub) ListSecrets(ctx context.Context, project string) ([]KeyedResource, error) {
	if s.OnListSecrets != nil {
		return s.OnListSecrets(ctx, project)
	}
	return []KeyedResource{}, nil
}

func (s *ClientStub) ListConfigMaps(ctx context.Context, project string) ([]KeyedResource, error) {
	if s.OnListConfigMaps != nil {
		return s.OnListConfigMaps(ctx, project)
	}
	return []KeyedResource{}, nil
}
