package cluster

import (
	"context"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	rbacv1 "k8s.io/api/rbac/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

var _ = Describe("ProvisionRBAC", func() {

	It("creates all resources and reports them as provisioned", func() {
		cs := fake.NewSimpleClientset()
		cl := &k8sClient{kubeClient: cs}

		p, err := ProvisionRBAC(context.Background(), cl, "default")

		Expect(err).NotTo(HaveOccurred())
		Expect(p.ServiceAccount).To(BeTrue())
		Expect(p.Role).To(BeTrue())
		Expect(p.RoleBinding).To(BeTrue())
		Expect(p.ImageBuilderBinding).To(BeTrue())
	})

	It("reports false for pre-existing resources", func() {
		existingRole := roleBody("default")
		existingRole.ResourceVersion = "1"
		cs := fake.NewSimpleClientset(existingRole)
		cl := &k8sClient{kubeClient: cs}

		_, err := cl.CreateServiceAccount(context.Background(), "default")
		Expect(err).NotTo(HaveOccurred())
		_, err = cl.CreateRoleBinding(context.Background(), "default")
		Expect(err).NotTo(HaveOccurred())
		_, err = cl.CreateImageBuilderBinding(context.Background(), "default")
		Expect(err).NotTo(HaveOccurred())

		p, err := ProvisionRBAC(context.Background(), cl, "default")

		Expect(err).NotTo(HaveOccurred())
		Expect(p.ServiceAccount).To(BeFalse())
		Expect(p.Role).To(BeFalse())
		Expect(p.RoleBinding).To(BeFalse())
		Expect(p.ImageBuilderBinding).To(BeFalse())
	})

	It("returns an error when creating the service account fails", func() {
		cs := fake.NewSimpleClientset()
		cs.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, forbiddenFor("serviceaccounts")
		})
		cl := &k8sClient{kubeClient: cs}

		_, err := ProvisionRBAC(context.Background(), cl, "default")

		Expect(err).To(HaveOccurred())
		Expect(err.Error()).To(ContainSubstring("create service account"))
	})

	It("returns an error when applying the role fails", func() {
		cs := fake.NewSimpleClientset()
		cs.PrependReactor("create", "roles", func(action k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, forbiddenFor("roles")
		})
		cl := &k8sClient{kubeClient: cs}

		_, err := ProvisionRBAC(context.Background(), cl, "default")

		Expect(err).To(HaveOccurred())
		Expect(err.Error()).To(ContainSubstring("apply role"))
	})

	It("returns an error when creating the role binding fails", func() {
		cs := fake.NewSimpleClientset()
		cs.PrependReactor("create", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, forbiddenFor("rolebindings")
		})
		cl := &k8sClient{kubeClient: cs}

		_, err := ProvisionRBAC(context.Background(), cl, "default")

		Expect(err).To(HaveOccurred())
		Expect(err.Error()).To(ContainSubstring("create role binding"))
	})

	It("returns an error when creating the image builder binding fails", func() {
		rbCount := 0
		cs := fake.NewSimpleClientset()
		cs.PrependReactor("create", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
			rbCount++
			if rbCount == 1 {
				return false, nil, nil
			}
			return true, nil, forbiddenFor("rolebindings")
		})
		cl := &k8sClient{kubeClient: cs}

		_, err := ProvisionRBAC(context.Background(), cl, "default")

		Expect(err).To(HaveOccurred())
		Expect(err.Error()).To(ContainSubstring("create image builder binding"))
	})
})

var _ = Describe("RBAC client methods", func() {

	Describe("ApplyRole", func() {
		It("creates the role with the required permissions when it does not exist", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			created, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeTrue())

			role, err := cs.RbacV1().Roles("default").Get(context.Background(), roleName, metav1.GetOptions{})
			Expect(err).NotTo(HaveOccurred())
			var resources []string
			for _, rule := range role.Rules {
				resources = append(resources, rule.Resources...)
			}
			Expect(resources).To(ContainElements("pods", "pods/exec", "services", "configmaps"))
		})

		It("returns false when the role already exists", func() {
			existing := &rbacv1.Role{
				ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: "default", ResourceVersion: "42"},
			}
			cs := fake.NewSimpleClientset(existing)
			cl := &k8sClient{kubeClient: cs}

			created, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeFalse())

			var capturedRV string
			for _, a := range cs.Actions() {
				if a.GetVerb() == "update" {
					capturedRV = a.(k8stesting.UpdateAction).GetObject().(*rbacv1.Role).ResourceVersion
				}
			}
			Expect(capturedRV).To(Equal("42"))
		})

		It("returns an error when role creation fails with a non-conflict error", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "roles", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("roles")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})

		It("returns an error when fetching the existing role fails", func() {
			existing := &rbacv1.Role{
				ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: "default", ResourceVersion: "1"},
			}
			cs := fake.NewSimpleClientset(existing)
			cs.PrependReactor("get", "roles", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("roles")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})

		It("returns an error when the existing role has no resourceVersion", func() {
			existing := &rbacv1.Role{
				ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: "default"},
			}
			cs := fake.NewSimpleClientset(existing)
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})

		It("returns an error when updating the existing role fails", func() {
			existing := &rbacv1.Role{
				ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: "default", ResourceVersion: "42"},
			}
			cs := fake.NewSimpleClientset(existing)
			cs.PrependReactor("update", "roles", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("roles")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})
	})

	Describe("DeleteRole", func() {
		It("deletes the role from the namespace", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.ApplyRole(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			Expect(cl.DeleteRole(context.Background(), "default")).To(Succeed())

			_, err = cs.RbacV1().Roles("default").Get(context.Background(), roleName, metav1.GetOptions{})
			Expect(k8serrors.IsNotFound(err)).To(BeTrue())
		})

		It("succeeds when the role does not exist", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteRole(context.Background(), "default")).To(Succeed())
		})

		It("returns an error for non-NotFound failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("delete", "roles", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("roles")
			})
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteRole(context.Background(), "default")).NotTo(Succeed())
		})
	})

	Describe("CreateRoleBinding", func() {
		It("binds the service account to the deployer role", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			created, err := cl.CreateRoleBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeTrue())

			rb, err := cs.RbacV1().RoleBindings("default").Get(context.Background(), roleName, metav1.GetOptions{})
			Expect(err).NotTo(HaveOccurred())
			Expect(rb.RoleRef.Kind).To(Equal("Role"))
			Expect(rb.RoleRef.Name).To(Equal(roleName))
		})

		It("returns false when the binding already exists", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.CreateRoleBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			created, err := cl.CreateRoleBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeFalse())
		})

		It("returns an error for non-conflict failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("rolebindings")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.CreateRoleBinding(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})
	})

	Describe("DeleteRoleBinding", func() {
		It("deletes the role binding from the namespace", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.CreateRoleBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			Expect(cl.DeleteRoleBinding(context.Background(), "default")).To(Succeed())

			_, err = cs.RbacV1().RoleBindings("default").Get(context.Background(), roleName, metav1.GetOptions{})
			Expect(k8serrors.IsNotFound(err)).To(BeTrue())
		})

		It("succeeds when the role binding does not exist", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteRoleBinding(context.Background(), "default")).To(Succeed())
		})

		It("returns an error for non-NotFound failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("delete", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("rolebindings")
			})
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteRoleBinding(context.Background(), "default")).NotTo(Succeed())
		})
	})

	Describe("CreateImageBuilderBinding", func() {
		It("binds the service account to the image-builder cluster role", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			created, err := cl.CreateImageBuilderBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeTrue())

			rb, err := cs.RbacV1().RoleBindings("default").Get(context.Background(), saName+"-image-builder", metav1.GetOptions{})
			Expect(err).NotTo(HaveOccurred())
			Expect(rb.RoleRef.Kind).To(Equal("ClusterRole"))
			Expect(rb.RoleRef.Name).To(Equal("system:image-builder"))
		})

		It("returns false when the binding already exists", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.CreateImageBuilderBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			created, err := cl.CreateImageBuilderBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())
			Expect(created).To(BeFalse())
		})

		It("returns an error for non-conflict failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("create", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("rolebindings")
			})
			cl := &k8sClient{kubeClient: cs}

			_, err := cl.CreateImageBuilderBinding(context.Background(), "default")
			Expect(err).To(HaveOccurred())
		})
	})

	Describe("DeleteImageBuilderBinding", func() {
		It("deletes the image builder binding from the namespace", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}
			_, err := cl.CreateImageBuilderBinding(context.Background(), "default")
			Expect(err).NotTo(HaveOccurred())

			Expect(cl.DeleteImageBuilderBinding(context.Background(), "default")).To(Succeed())

			_, err = cs.RbacV1().RoleBindings("default").Get(context.Background(), saName+"-image-builder", metav1.GetOptions{})
			Expect(k8serrors.IsNotFound(err)).To(BeTrue())
		})

		It("succeeds when the binding does not exist", func() {
			cs := fake.NewSimpleClientset()
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteImageBuilderBinding(context.Background(), "default")).To(Succeed())
		})

		It("returns an error for non-NotFound failures", func() {
			cs := fake.NewSimpleClientset()
			cs.PrependReactor("delete", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
				return true, nil, forbiddenFor("rolebindings")
			})
			cl := &k8sClient{kubeClient: cs}

			Expect(cl.DeleteImageBuilderBinding(context.Background(), "default")).NotTo(Succeed())
		})
	})
})
