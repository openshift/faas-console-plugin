#!/usr/bin/env bash
# SRVOCF-1169: install the Custom Metrics Autoscaler Operator (stable channel head,
# CMA v2.20.2-2 on OCP v4.22.25 as of 2026-12-14)
# into openshift-keda via OLM, then create the KedaController CR.
# Docs: https://docs.redhat.com/en/documentation/openshift_container_platform/4.22/html/nodes/automatically-scaling-pods-with-the-custom-metrics-autoscaler-operator
set -euo pipefail

oc apply -f - <<'EOF'
apiVersion: v1
kind: Namespace
metadata:
  name: openshift-keda
---
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: openshift-keda
  namespace: openshift-keda
---
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: openshift-custom-metrics-autoscaler-operator
  namespace: openshift-keda
spec:
  channel: stable
  installPlanApproval: Automatic
  name: openshift-custom-metrics-autoscaler-operator
  source: redhat-operators
  sourceNamespace: openshift-marketplace
EOF

# Wait for the CMA CSV by name: globally installed operators also show up as
# (copied) CSVs in openshift-keda, so the first CSV is not necessarily CMA's.
echo "Waiting for the CMA CSV to install..."
for _ in $(seq 1 90); do
  phase=$(oc get csv -n openshift-keda -o jsonpath='{range .items[?(@.spec.displayName=="Custom Metrics Autoscaler")]}{.status.phase}{end}' 2>/dev/null || true)
  [ "$phase" = "Succeeded" ] && break
  sleep 5
done
oc get csv -n openshift-keda | grep -E 'NAME|custom-metrics-autoscaler'

echo "Waiting for the KedaController CRD..."
for _ in $(seq 1 30); do
  oc get crd kedacontrollers.keda.sh >/dev/null 2>&1 && break
  sleep 5
done
oc wait --for=condition=Established crd/kedacontrollers.keda.sh --timeout=120s

# KedaController CR, defaults per the CMA docs (watch all namespaces)
oc apply -f - <<'EOF'
apiVersion: keda.sh/v1alpha1
kind: KedaController
metadata:
  name: keda
  namespace: openshift-keda
spec:
  watchNamespace: ""
  operator:
    logLevel: info
    logEncoder: console
  metricsServer:
    logLevel: "0"
EOF

echo "Waiting for KedaController operands..."
for _ in $(seq 1 30); do
  oc get deployment keda-operator keda-metrics-apiserver -n openshift-keda >/dev/null 2>&1 && break
  sleep 5
done
oc wait --for=condition=Available deployment/keda-operator -n openshift-keda --timeout=300s
oc wait --for=condition=Available deployment/keda-metrics-apiserver -n openshift-keda --timeout=300s
oc get pods -n openshift-keda
