#!/usr/bin/env bash
# SRVOCF-1169: wire CMA's telemetry into the OpenShift cluster-monitoring stack.
#
# CMA creates ServiceMonitors for keda-operator, keda-metrics-apiserver and
# keda-admission-webhooks in openshift-keda, but after a CLI install:
#   1. the namespace lacks the openshift.io/cluster-monitoring=true label the
#      platform Prometheus requires (serviceMonitorNamespaceSelector).
#   2. the prometheus-k8s service account needs a Role in openshift-keda for
#      service discovery. Since CMA v2.20 (keda-olm-operator commit 4bf940b120)
#      the KedaController creates it (openshift-keda-prometheus) as soon as the
#      label is set. CMA v2.19.0-4 did not, so this script creates one as a
#      fallback if the operator's Role does not appear.
#   3. there is no ServiceMonitor for the HTTP add-on interceptor's metrics
#      service (port 2223). This script adds one.
set -euo pipefail

oc label ns openshift-keda openshift.io/cluster-monitoring=true --overwrite

echo "Waiting for the KedaController to create Role openshift-keda-prometheus..."
for _ in $(seq 1 12); do
  oc get role openshift-keda-prometheus -n openshift-keda >/dev/null 2>&1 && break
  sleep 5
done

if oc get role openshift-keda-prometheus -n openshift-keda >/dev/null 2>&1; then
  echo "Operator-managed Role found, no manual RBAC needed."
else
  echo "No operator-managed Role (CMA older than v2.20), creating prometheus-k8s Role."
  oc apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: prometheus-k8s
  namespace: openshift-keda
rules:
- apiGroups: [""]
  resources: [services, endpoints, pods]
  verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: prometheus-k8s
  namespace: openshift-keda
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: prometheus-k8s
subjects:
- kind: ServiceAccount
  name: prometheus-k8s
  namespace: openshift-monitoring
EOF
fi

# ServiceMonitor for the HTTP add-on interceptor metrics service (port 2223).
oc apply -f - <<'EOF'
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: keda-add-ons-http-interceptor
  namespace: openshift-keda
  labels:
    app.kubernetes.io/name: keda-add-ons-http-interceptor
spec:
  namespaceSelector:
    any: false
  selector:
    matchLabels:
      app.kubernetes.io/name: http-add-on
      app.kubernetes.io/component: interceptor
  endpoints:
  - port: metrics
    interval: 30s
EOF

echo "Done. Ingestion starts on the next Prometheus config reload (within ~2 min)."
echo "Verify with: ./query-prom.sh 'up{namespace=\"openshift-keda\"}'"
