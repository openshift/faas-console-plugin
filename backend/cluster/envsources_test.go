package cluster

import (
	"context"
	"errors"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// failingList returns a clientset whose list calls for resource fail with err.
func failingList(resource string, err error) *fake.Clientset {
	cs := fake.NewSimpleClientset()
	cs.PrependReactor("list", resource, func(action k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, err
	})
	return cs
}

var _ = Describe("Environment variable sources", func() {
	Describe("ListSecrets", func() {
		It("returns each secret in the project with its sorted key names", func() {
			cs := fake.NewSimpleClientset(
				&corev1.Secret{
					ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "team-a"},
					Data:       map[string][]byte{"password": []byte("s3cret"), "user": []byte("admin")},
				},
				&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "elsewhere", Namespace: "team-b"}},
			)
			cl := &k8sClient{kubeClient: cs}

			items, err := cl.ListSecrets(context.Background(), "team-a")
			Expect(err).NotTo(HaveOccurred())
			Expect(items).To(Equal([]KeyedResource{{Name: "db", Keys: []string{"password", "user"}}}))
		})

		It("returns an empty, non-nil key list for a secret without data", func() {
			cs := fake.NewSimpleClientset(&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "empty", Namespace: "team-a"}})
			cl := &k8sClient{kubeClient: cs}

			items, err := cl.ListSecrets(context.Background(), "team-a")
			Expect(err).NotTo(HaveOccurred())
			Expect(items).To(Equal([]KeyedResource{{Name: "empty", Keys: []string{}}}))
		})

		It("returns an empty, non-nil list when there are no secrets", func() {
			cl := &k8sClient{kubeClient: fake.NewSimpleClientset()}

			items, err := cl.ListSecrets(context.Background(), "team-a")
			Expect(err).NotTo(HaveOccurred())
			Expect(items).NotTo(BeNil())
			Expect(items).To(BeEmpty())
		})

		It("returns ErrResourceForbidden when the caller may not list secrets", func() {
			cl := &k8sClient{kubeClient: failingList("secrets", forbiddenFor("secrets"))}

			_, err := cl.ListSecrets(context.Background(), "team-a")
			Expect(err).To(MatchError(ErrResourceForbidden))
		})

		It("wraps other API errors with the operation and project", func() {
			apiErr := k8serrors.NewInternalError(errors.New("etcd unavailable"))
			cl := &k8sClient{kubeClient: failingList("secrets", apiErr)}

			_, err := cl.ListSecrets(context.Background(), "team-a")
			Expect(err).To(MatchError(ContainSubstring("list secrets in team-a")))
			Expect(errors.Is(err, apiErr)).To(BeTrue())
			Expect(errors.Is(err, ErrResourceForbidden)).To(BeFalse())
		})
	})

	Describe("ListConfigMaps", func() {
		It("returns each config map in the project with its sorted data key names, leaving out binary data", func() {
			cs := fake.NewSimpleClientset(
				&corev1.ConfigMap{
					ObjectMeta: metav1.ObjectMeta{Name: "settings", Namespace: "team-a"},
					Data:       map[string]string{"mode": "fast", "level": "debug"},
					BinaryData: map[string][]byte{"cert": {0x1}},
				},
				&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "elsewhere", Namespace: "team-b"}},
			)
			cl := &k8sClient{kubeClient: cs}

			items, err := cl.ListConfigMaps(context.Background(), "team-a")
			Expect(err).NotTo(HaveOccurred())
			Expect(items).To(Equal([]KeyedResource{{Name: "settings", Keys: []string{"level", "mode"}}}))
		})

		It("returns an empty, non-nil key list for a config map without data", func() {
			cs := fake.NewSimpleClientset(&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "empty", Namespace: "team-a"}})
			cl := &k8sClient{kubeClient: cs}

			items, err := cl.ListConfigMaps(context.Background(), "team-a")
			Expect(err).NotTo(HaveOccurred())
			Expect(items).To(Equal([]KeyedResource{{Name: "empty", Keys: []string{}}}))
		})

		It("returns an empty, non-nil list when there are no config maps", func() {
			cl := &k8sClient{kubeClient: fake.NewSimpleClientset()}

			items, err := cl.ListConfigMaps(context.Background(), "team-a")
			Expect(err).NotTo(HaveOccurred())
			Expect(items).NotTo(BeNil())
			Expect(items).To(BeEmpty())
		})

		It("returns ErrResourceForbidden when the caller may not list config maps", func() {
			cl := &k8sClient{kubeClient: failingList("configmaps", forbiddenFor("configmaps"))}

			_, err := cl.ListConfigMaps(context.Background(), "team-a")
			Expect(err).To(MatchError(ErrResourceForbidden))
		})

		It("wraps other API errors with the operation and project", func() {
			apiErr := k8serrors.NewInternalError(errors.New("etcd unavailable"))
			cl := &k8sClient{kubeClient: failingList("configmaps", apiErr)}

			_, err := cl.ListConfigMaps(context.Background(), "team-a")
			Expect(err).To(MatchError(ContainSubstring("list config maps in team-a")))
			Expect(errors.Is(err, apiErr)).To(BeTrue())
			Expect(errors.Is(err, ErrResourceForbidden)).To(BeFalse())
		})
	})
})
