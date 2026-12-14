package cluster

import (
	"context"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	authenticationv1 "k8s.io/api/authentication/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

var _ = Describe("Service accounts", func() {

	Describe("CreateServiceAccount", func() {
		It("creates the service account in the namespace", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			created, err := cl.CreateServiceAccount(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeTrue())

			_, err = cs.CoreV1().ServiceAccounts("default").Get(context.Background(), saName, metav1.GetOptions{})
			Expect(err).NotTo(HaveOccurred())
		})

		It("returns false when the service account already exists", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.CreateServiceAccount(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			created, err := cl.CreateServiceAccount(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeFalse())
		})

		It("returns an error for non-conflict failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("serviceaccounts")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.CreateServiceAccount(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})
	})

	Describe("DeleteServiceAccount", func() {
		It("deletes the service account from the namespace", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.CreateServiceAccount(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			Expect(cl.DeleteServiceAccount(context.Background(), "default")).To(Succeed())

			_, err = cs.CoreV1().ServiceAccounts("default").Get(context.Background(), saName, metav1.GetOptions{})
			Expect(k8serrors.IsNotFound(err)).To(BeTrue())
		})

		It("succeeds when the service account does not exist", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteServiceAccount(context.Background(), "default")).To(Succeed())
		})

		It("returns an error for non-NotFound failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("delete", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("serviceaccounts")
			})
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteServiceAccount(context.Background(), "default")).NotTo(Succeed())
		})
	})

	Describe("RequestToken", func() {
		It("returns a bound service account token", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
				if action.GetSubresource() != "token" {
					return false, nil, nil
				}
				return true, &authenticationv1.TokenRequest{
					Status: authenticationv1.TokenRequestStatus{
						Token:               "sa-token-value",
						ExpirationTimestamp: metav1.NewTime(metav1.Now().Time),
					},
				}, nil
			})
			cl := &k8sClient{kubeClient: cs}

			tokenStatus, err := cl.RequestToken(context.Background(), "default", 30*24*60*60)

			Expect(err).NotTo(HaveOccurred())
			Expect(tokenStatus.Token).To(Equal("sa-token-value"))
		})

		It("requests a token with the configured expiry", func() {
			var requestedExpiry *int64
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
				if action.GetSubresource() != "token" {
					return false, nil, nil
				}
				tr := action.(k8stesting.CreateAction).GetObject().(*authenticationv1.TokenRequest)
				requestedExpiry = tr.Spec.ExpirationSeconds
				return true, &authenticationv1.TokenRequest{
					Status: authenticationv1.TokenRequestStatus{Token: "sa-token-value"},
				}, nil
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.RequestToken(context.Background(), "default", 7*24*60*60)

			Expect(err).NotTo(HaveOccurred())
			Expect(requestedExpiry).NotTo(BeNil())
			Expect(*requestedExpiry).To(Equal(int64(7 * 24 * 60 * 60)))
		})

		It("returns an error when the token endpoint is unavailable", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
				if action.GetSubresource() != "token" {
					return false, nil, nil
				}
				return true, nil, forbiddenFor("serviceaccounts")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.RequestToken(context.Background(), "default", 30*24*60*60)

			Expect(err).To(HaveOccurred())
		})
	})
})
