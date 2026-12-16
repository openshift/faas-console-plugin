package cluster

import (
	"context"
	"errors"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	projectv1 "github.com/openshift/api/project/v1"
	projectfake "github.com/openshift/client-go/project/clientset/versioned/fake"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func projectObject(name string) *projectv1.Project {
	return projectInPhase(name, corev1.NamespaceActive)
}

func namespaceInPhase(name string, phase corev1.NamespacePhase) *corev1.Namespace {
	return &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Status:     corev1.NamespaceStatus{Phase: phase},
	}
}

func projectInPhase(name string, phase corev1.NamespacePhase) *projectv1.Project {
	return &projectv1.Project{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Status:     projectv1.ProjectStatus{Phase: phase},
	}
}

var _ = Describe("Projects", func() {
	Describe("ListProjects", func() {
		It("returns the names of the projects the caller can see", func() {
			cl := &k8sClient{projectClient: projectfake.NewClientset(projectObject("team-a"), projectObject("team-b"))}

			names, err := cl.ListProjects(context.Background())
			Expect(err).NotTo(HaveOccurred())
			Expect(names).To(ConsistOf("team-a", "team-b"))
		})

		It("leaves out projects that are being deleted", func() {
			cl := &k8sClient{projectClient: projectfake.NewClientset(
				projectObject("team-a"),
				projectInPhase("team-old", corev1.NamespaceTerminating),
			)}

			names, err := cl.ListProjects(context.Background())
			Expect(err).NotTo(HaveOccurred())
			Expect(names).To(ConsistOf("team-a"))
		})

		It("returns an empty, non-nil list when the caller can see no projects", func() {
			cl := &k8sClient{projectClient: projectfake.NewClientset()}

			names, err := cl.ListProjects(context.Background())
			Expect(err).NotTo(HaveOccurred())
			Expect(names).NotTo(BeNil())
			Expect(names).To(BeEmpty())
		})

		It("returns a wrapped error when the list fails", func() {
			pc := projectfake.NewClientset()
			apiErr := k8serrors.NewInternalError(errors.New("etcd unavailable"))
			pc.PrependReactor("list", "projects", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, apiErr
			})
			cl := &k8sClient{projectClient: pc}

			_, err := cl.ListProjects(context.Background())
			Expect(err).To(MatchError(ContainSubstring("list projects")))
			Expect(errors.Is(err, apiErr)).To(BeTrue())
		})
	})

	Describe("CheckProject", func() {
		It("returns nil when the project is active", func() {
			cs := fake.NewSimpleClientset(namespaceInPhase("demo", corev1.NamespaceActive))
			cl := &k8sClient{kubeClient: cs}

			err := cl.CheckProject(context.Background(), "demo")

			Expect(err).NotTo(HaveOccurred())
		})

		It("returns ErrProjectTerminating when the project is being deleted", func() {
			cs := fake.NewSimpleClientset(namespaceInPhase("demo", corev1.NamespaceTerminating))
			cl := &k8sClient{kubeClient: cs}

			err := cl.CheckProject(context.Background(), "demo")

			Expect(err).To(MatchError(ErrProjectTerminating))
		})

		It("returns ErrProjectNotFound when the project does not exist", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("get", "namespaces", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, k8serrors.NewNotFound(schema.GroupResource{Resource: "namespaces"}, "missing")
			})
			cl := &k8sClient{kubeClient: cs}

			err := cl.CheckProject(context.Background(), "missing")

			Expect(err).To(MatchError(ErrProjectNotFound))
		})

		It("returns ErrProjectForbidden when the project is not accessible", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("get", "namespaces", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("namespaces")
			})
			cl := &k8sClient{kubeClient: cs}

			err := cl.CheckProject(context.Background(), "restricted")

			Expect(err).To(MatchError(ErrProjectForbidden))
		})

		It("returns a wrapped error for other failures", func() {
			cs := fake.NewSimpleClientset()
			apiErr := k8serrors.NewInternalError(errors.New("etcd unavailable"))
			cs.PrependReactor("get", "namespaces", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, apiErr
			})
			cl := &k8sClient{kubeClient: cs}

			err := cl.CheckProject(context.Background(), "demo")

			Expect(err).To(MatchError(ContainSubstring("get project demo")))
			Expect(errors.Is(err, apiErr)).To(BeTrue())
			Expect(errors.Is(err, ErrProjectNotFound)).To(BeFalse())
			Expect(errors.Is(err, ErrProjectForbidden)).To(BeFalse())
		})
	})

	DescribeTable("IsSystemProject",
		func(name string, expected bool) {
			Expect(IsSystemProject(name)).To(Equal(expected))
		},
		Entry("default", "default", true),
		Entry("openshift", "openshift", true),
		Entry("openshift- prefix", "openshift-monitoring", true),
		Entry("kube- prefix", "kube-system", true),
		Entry("knative-serving", "knative-serving", true),
		Entry("knative-serving-ingress", "knative-serving-ingress", true),
		Entry("knative-eventing", "knative-eventing", true),
		Entry("user project that starts with knative-", "knative-demo", false),
		Entry("user project", "my-functions", false),
		Entry("name that only starts with default", "defaulted", false),
		Entry("name that only starts with openshift", "openshiftish", false),
		Entry("empty", "", false),
	)
})
