package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	"github.com/openshift/faas-console-plugin/backend/cluster"
	"github.com/openshift/faas-console-plugin/backend/functions"
	"github.com/openshift/faas-console-plugin/backend/scm"
	authenticationv1 "k8s.io/api/authentication/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func createFunctionRequest(body io.Reader) *http.Request {
	return httptest.NewRequestWithContext(testCredentialContext(), http.MethodPost, "/api/v1/func/create", body)
}

var _ = Describe("POST /api/v1/func/create", func() {
	validBody := func() []byte {
		body, _ := json.Marshal(createRequest{
			Name:      "my-func",
			Runtime:   "go",
			Registry:  "image-registry.openshift-image-registry.svc:5000/default",
			Namespace: "default",
			Branch:    "main",
			Owner:     "alice",
			Repo:      "my-func",
		})
		return body
	}

	doCreate := func(setup func()) *httptest.ResponseRecorder {
		setup()
		h := &Handlers{externalAPIServerURL: "https://api.test-cluster.example.com:6443", clusterID: "test-cluster-id-abc123"}
		req := createFunctionRequest(bytes.NewBuffer(validBody()))

		w := httptest.NewRecorder()
		h.HandleFuncCreate(w, req)
		return w
	}

	It("creates the function successfully", func() {
		var gotTopics []string
		var gotSecretName string
		var gotPushOwner, gotPushRepo, gotPushBranch, gotPushMessage string
		var gotPushFiles []scm.FileEntry
		var gotCheckedProject string
		w := doCreate(func() {
			withSCMStub(&scm.ClientStub{
				OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
					gotTopics = topics
					return nil
				},
				OnStoreSecret: func(ctx context.Context, owner, repo, name, value string) error {
					gotSecretName = name
					return nil
				},
				OnPushFiles: func(ctx context.Context, owner, repo, branch, message string, files []scm.FileEntry) error {
					gotPushOwner, gotPushRepo, gotPushBranch, gotPushMessage = owner, repo, branch, message
					gotPushFiles = files
					return nil
				},
			})
			withClusterStub(&cluster.ClientStub{
				OnCheckProject: func(ctx context.Context, project string) error {
					gotCheckedProject = project
					return nil
				},
			})
		})
		Expect(w.Code).To(Equal(http.StatusCreated))
		Expect(gotCheckedProject).To(Equal("default"))
		Expect(gotTopics).To(Equal([]string{"serverless-function"}))
		Expect(gotSecretName).To(Equal("KUBECONFIG"))
		Expect(gotPushOwner).To(Equal("alice"))
		Expect(gotPushRepo).To(Equal("my-func"))
		Expect(gotPushBranch).To(Equal("main"))
		Expect(gotPushMessage).To(Equal("Initialize Knative function project"))
		Expect(gotPushFiles).NotTo(BeEmpty())
	})

	It("uses the configured service account token expiry", func() {
		var requestedExpiry int64
		withSCMStub(&scm.ClientStub{})
		withClusterStub(&cluster.ClientStub{
			OnRequestToken: func(ctx context.Context, namespace string, saTokenExpiry int64) (*authenticationv1.TokenRequestStatus, error) {
				requestedExpiry = saTokenExpiry
				return &authenticationv1.TokenRequestStatus{
					Token:               "stub-token",
					ExpirationTimestamp: metav1.NewTime(time.Now().Add(time.Duration(saTokenExpiry) * time.Second)),
				}, nil
			},
		})
		h := &Handlers{
			externalAPIServerURL: "https://api.test-cluster.example.com:6443",
			clusterID:            "test-cluster-id-abc123",
			saTokenExpiry:        7 * 24 * 60 * 60,
		}
		req := createFunctionRequest(bytes.NewBuffer(validBody()))

		w := httptest.NewRecorder()

		h.HandleFuncCreate(w, req)

		Expect(w.Code).To(Equal(http.StatusCreated))
		Expect(requestedExpiry).To(Equal(int64(7 * 24 * 60 * 60)))
	})

	DescribeTable("maps upstream errors to HTTP status codes",
		func(setup func(), expectedCode int) {
			w := doCreate(setup)
			Expect(w.Code).To(Equal(expectedCode))
		},
		Entry("scaffold generation fails", func() {
			withClusterStub(&cluster.ClientStub{})
			orig := generateScaffold
			generateScaffold = func(cfg functions.ScaffoldConfig) ([]scm.FileEntry, error) {
				return nil, errors.New("disk full")
			}
			DeferCleanup(func() { generateScaffold = orig })
		}, http.StatusInternalServerError),

		Entry("cluster client connection fails", func() {
			orig := newClusterClient
			newClusterClient = func(host, token string, caCert []byte) (cluster.Client, error) {
				return nil, errors.New("connection refused")
			}
			DeferCleanup(func() { newClusterClient = orig })
		}, http.StatusBadGateway),

		Entry("project does not exist", func() {
			withSCMStub(&scm.ClientStub{})
			withClusterStub(&cluster.ClientStub{
				OnCheckProject: func(ctx context.Context, project string) error {
					return cluster.ErrProjectNotFound
				},
			})
		}, http.StatusNotFound),

		Entry("project access denied", func() {
			withSCMStub(&scm.ClientStub{})
			withClusterStub(&cluster.ClientStub{
				OnCheckProject: func(ctx context.Context, project string) error {
					return cluster.ErrProjectForbidden
				},
			})
		}, http.StatusForbidden),

		Entry("project is being deleted", func() {
			withSCMStub(&scm.ClientStub{})
			withClusterStub(&cluster.ClientStub{
				OnCheckProject: func(ctx context.Context, project string) error {
					return cluster.ErrProjectTerminating
				},
			})
		}, http.StatusConflict),

		Entry("project check fails with a generic error", func() {
			withSCMStub(&scm.ClientStub{})
			withClusterStub(&cluster.ClientStub{
				OnCheckProject: func(ctx context.Context, project string) error {
					return errors.New("api server unavailable")
				},
			})
		}, http.StatusBadGateway),

		Entry("InitRepo returns ErrRepoExists", func() {
			withSCMStub(&scm.ClientStub{
				OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
					return scm.ErrRepoExists
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusConflict),

		Entry("InitRepo returns ErrUnauthorized", func() {
			withSCMStub(&scm.ClientStub{
				OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
					return scm.ErrUnauthorized
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusUnauthorized),

		Entry("InitRepo returns generic error", func() {
			withSCMStub(&scm.ClientStub{
				OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
					return errors.New("connection refused")
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusBadGateway),

		Entry("StoreSecret returns ErrUnauthorized", func() {
			withSCMStub(&scm.ClientStub{
				OnStoreSecret: func(ctx context.Context, owner, repo, name, value string) error {
					return scm.ErrUnauthorized
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusUnauthorized),

		Entry("StoreSecret returns generic error", func() {
			withSCMStub(&scm.ClientStub{
				OnStoreSecret: func(ctx context.Context, owner, repo, name, value string) error {
					return errors.New("connection refused")
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusBadGateway),

		Entry("StoreVariable returns ErrUnauthorized", func() {
			withSCMStub(&scm.ClientStub{
				OnStoreVariable: func(ctx context.Context, owner, repo, name, value string) error {
					return scm.ErrUnauthorized
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusUnauthorized),

		Entry("StoreVariable returns generic error", func() {
			withSCMStub(&scm.ClientStub{
				OnStoreVariable: func(ctx context.Context, owner, repo, name, value string) error {
					return errors.New("github unavailable")
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusBadGateway),

		Entry("PushFiles returns ErrUnauthorized", func() {
			withSCMStub(&scm.ClientStub{
				OnPushFiles: func(ctx context.Context, owner, repo, branch, message string, files []scm.FileEntry) error {
					return scm.ErrUnauthorized
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusUnauthorized),

		Entry("PushFiles returns generic error", func() {
			withSCMStub(&scm.ClientStub{
				OnPushFiles: func(ctx context.Context, owner, repo, branch, message string, files []scm.FileEntry) error {
					return errors.New("connection refused")
				},
			})
			withClusterStub(&cluster.ClientStub{})
		}, http.StatusBadGateway),
	)

	It("does not scaffold, provision RBAC or create the repo when the project check fails", func() {
		calls := map[string]int{}
		recordCall := func(key string) { calls[key]++ }

		w := doCreate(func() {
			orig := generateScaffold
			generateScaffold = func(cfg functions.ScaffoldConfig) ([]scm.FileEntry, error) {
				recordCall("generateScaffold")
				return orig(cfg)
			}
			DeferCleanup(func() { generateScaffold = orig })
			withSCMStub(&scm.ClientStub{
				OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
					recordCall("initRepo")
					return nil
				},
				OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
					recordCall("deleteRepo")
					return nil
				},
			})
			withClusterStub(&cluster.ClientStub{
				OnCheckProject: func(ctx context.Context, project string) error {
					return cluster.ErrProjectNotFound
				},
				OnCreateServiceAccount: func(ctx context.Context, namespace string) (bool, error) {
					recordCall("createServiceAccount")
					return true, nil
				},
				OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
					recordCall("deleteServiceAccount")
					return nil
				},
			})
		})
		Expect(w.Code).To(Equal(http.StatusNotFound))
		Expect(calls).To(BeEmpty())
	})

	It("returns 400 for a malformed request body", func() {
		h := &Handlers{}
		req := createFunctionRequest(bytes.NewBufferString("not json"))

		w := httptest.NewRecorder()
		h.HandleFuncCreate(w, req)

		Expect(w.Code).To(Equal(http.StatusBadRequest))
	})

	DescribeTable("rejects invalid function configurations",
		func(req createRequest) {
			h := &Handlers{}
			body, _ := json.Marshal(req)
			r := createFunctionRequest(bytes.NewBuffer(body))

			w := httptest.NewRecorder()
			h.HandleFuncCreate(w, r)
			Expect(w.Code).To(Equal(http.StatusBadRequest))
		},
		Entry("invalid function name", createRequest{Name: "INVALID", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r"}),
		Entry("unsupported runtime", createRequest{Name: "fn", Runtime: "ruby", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r"}),
		Entry("invalid branch name", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "bad branch!", Owner: "a", Repo: "r"}),
		Entry("refs/ branch prefix", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "refs/heads/main", Owner: "a", Repo: "r"}),
		Entry("invalid namespace", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "UPPER", Branch: "main", Owner: "a", Repo: "r"}),
		Entry("missing registry", createRequest{Name: "fn", Runtime: "go", Registry: "", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r"}),
		Entry("internal registry namespace mismatch", createRequest{Name: "fn", Runtime: "go", Registry: "image-registry.openshift-image-registry.svc:5000/default", Namespace: "test", Branch: "main", Owner: "a", Repo: "r"}),
		Entry("missing owner", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "", Repo: "r"}),
		Entry("missing repo", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: ""}),
		Entry("env var missing name", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r",
			EnvVars: []functions.EnvVar{{Name: "", Value: "v"}}}),
		Entry("env var invalid name", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r",
			EnvVars: []functions.EnvVar{{Name: "123BAD", Source: "value", Value: "v"}}}),
		Entry("secret env var missing resourceName", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r",
			EnvVars: []functions.EnvVar{{Name: "X", Source: "secret", ResourceKey: "k"}}}),
		Entry("secret env var missing resourceKey", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r",
			EnvVars: []functions.EnvVar{{Name: "X", Source: "secret", ResourceName: "s"}}}),
		Entry("configMap env var missing resourceName", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r",
			EnvVars: []functions.EnvVar{{Name: "X", Source: "configMap", ResourceKey: "k"}}}),
		Entry("invalid env var source", createRequest{Name: "fn", Runtime: "go", Registry: "r", Namespace: "ns", Branch: "main", Owner: "a", Repo: "r",
			EnvVars: []functions.EnvVar{{Name: "X", Source: "invalid"}}}),
	)

	Describe("rollback on failure", func() {
		It("rolls back cluster resources when requesting the service account token fails", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnRequestToken: func(ctx context.Context, namespace string, saTokenExpiry int64) (*authenticationv1.TokenRequestStatus, error) {
						return nil, errors.New("token endpoint unavailable")
					},
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
			Expect(calls).To(HaveKey("deleteServiceAccount"))
			Expect(calls).To(HaveKey("deleteRole"))
			Expect(calls).To(HaveKey("deleteRoleBinding"))
			Expect(calls).To(HaveKey("deleteImageBuilderBinding"))
			Expect(calls).NotTo(HaveKey("deleteRepo"))
		})

		It("rolls back cluster resources when InitRepo fails", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
						return errors.New("github down")
					},
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
			Expect(calls).To(HaveKey("deleteServiceAccount"))
			Expect(calls).To(HaveKey("deleteRole"))
			Expect(calls).To(HaveKey("deleteRoleBinding"))
			Expect(calls).To(HaveKey("deleteImageBuilderBinding"))
			Expect(calls).NotTo(HaveKey("deleteRepo"))
		})

		It("rolls back cluster resources and repo when StoreSecret fails", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnStoreSecret: func(ctx context.Context, owner, repo, name, value string) error {
						return errors.New("github down")
					},
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
			Expect(calls).To(HaveKey("deleteServiceAccount"))
			Expect(calls).To(HaveKey("deleteRole"))
			Expect(calls).To(HaveKey("deleteRoleBinding"))
			Expect(calls).To(HaveKey("deleteImageBuilderBinding"))
			Expect(calls).To(HaveKey("deleteRepo"))
		})

		It("rolls back cluster resources and repo when StoreVariable fails", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnStoreVariable: func(ctx context.Context, owner, repo, name, value string) error {
						return errors.New("github down")
					},
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
			Expect(calls).To(HaveKey("deleteServiceAccount"))
			Expect(calls).To(HaveKey("deleteRole"))
			Expect(calls).To(HaveKey("deleteRoleBinding"))
			Expect(calls).To(HaveKey("deleteImageBuilderBinding"))
			Expect(calls).To(HaveKey("deleteRepo"))
		})

		It("rolls back cluster resources and repo when PushFiles fails", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnPushFiles: func(ctx context.Context, owner, repo, branch, message string, files []scm.FileEntry) error {
						return errors.New("github down")
					},
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
			Expect(calls).To(HaveKey("deleteServiceAccount"))
			Expect(calls).To(HaveKey("deleteRole"))
			Expect(calls).To(HaveKey("deleteRoleBinding"))
			Expect(calls).To(HaveKey("deleteImageBuilderBinding"))
			Expect(calls).To(HaveKey("deleteRepo"))
		})

		It("does not roll back when all steps succeed", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusCreated))
			Expect(calls).To(BeEmpty())
		})

		It("does not roll back pre-existing cluster resources", func() {
			calls := map[string]int{}
			recordCall := func(key string) { calls[key]++ }

			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
						return errors.New("github down")
					},
					OnDeleteRepo: func(ctx context.Context, owner, repo string) error {
						recordCall("deleteRepo")
						return nil
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnCreateServiceAccount: func(ctx context.Context, namespace string) (bool, error) {
						return false, nil
					},
					OnApplyRole: func(ctx context.Context, namespace string) (bool, error) {
						return false, nil
					},
					OnCreateRoleBinding: func(ctx context.Context, namespace string) (bool, error) {
						return false, nil
					},
					OnCreateImageBuilderBinding: func(ctx context.Context, namespace string) (bool, error) {
						return false, nil
					},
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						recordCall("deleteServiceAccount")
						return nil
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						recordCall("deleteRole")
						return nil
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteRoleBinding")
						return nil
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						recordCall("deleteImageBuilderBinding")
						return nil
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
			Expect(calls).NotTo(HaveKey("deleteServiceAccount"))
			Expect(calls).NotTo(HaveKey("deleteRole"))
			Expect(calls).NotTo(HaveKey("deleteRoleBinding"))
			Expect(calls).NotTo(HaveKey("deleteImageBuilderBinding"))
			Expect(calls).NotTo(HaveKey("deleteRepo"))
		})

		It("returns the original error when rollback also fails", func() {
			w := doCreate(func() {
				withSCMStub(&scm.ClientStub{
					OnInitRepo: func(ctx context.Context, owner, name, branch string, topics []string) error {
						return errors.New("github down")
					},
				})
				withClusterStub(&cluster.ClientStub{
					OnDeleteServiceAccount: func(ctx context.Context, namespace string) error {
						return errors.New("rollback failed")
					},
					OnDeleteRole: func(ctx context.Context, namespace string) error {
						return errors.New("rollback failed")
					},
					OnDeleteRoleBinding: func(ctx context.Context, namespace string) error {
						return errors.New("rollback failed")
					},
					OnDeleteImageBuilderBinding: func(ctx context.Context, namespace string) error {
						return errors.New("rollback failed")
					},
				})
			})
			Expect(w.Code).To(Equal(http.StatusBadGateway))
		})
	})
})
