# E12: Red Hat CMA v2.20.2 docs, unpublished (2026-12-14)

docs.redhat.com OCP 4.22 'Nodes' book only covers CMA up to v2.19.0-4 (checked 2026-12-14).
The v2.20.2 content exists in openshift/openshift-docs main at commit 59866c045e:

- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-http-add-on-configure-app-scaling.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-http-add-on-install.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-http-add-on-overview.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-install.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-metrics-access.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-metrics-provided.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-cma-autoscaling-custom-uninstalling.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/modules/nodes-pods-autoscaling-custom-rn-220.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/nodes/cma/nodes-cma-autoscaling-custom-http-add-on.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/nodes/cma/nodes-cma-autoscaling-custom-install.adoc
- https://github.com/openshift/openshift-docs/blob/59866c045e/nodes/cma/nodes-cma-autoscaling-custom-metrics.adoc

Key points from modules/nodes-pods-autoscaling-custom-rn-220.adoc (issued 2026-12-03, advisory RHBA-2026:108010):
- configurable replicas for operator, metrics server, admission webhooks (spec.*.replicas)
- environment variables per component in the KedaController CR
- support for the HTTP Add-on extension, new assembly nodes/cma/nodes-cma-autoscaling-custom-http-add-on.adoc (InterceptorRoute targetValue; links keda.sh/http-add-on/0.16 docs, cluster runs v0.15.0, to be resolved in section 6)
