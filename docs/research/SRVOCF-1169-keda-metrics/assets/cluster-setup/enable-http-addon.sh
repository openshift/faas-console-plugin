#!/usr/bin/env bash
# SRVOCF-1169: enable the KEDA HTTP add-on shipped (opt-in) with CMA v2.20.2-2,
# documented only in the unpublished CMA v2.20.2 docs. Brings up
# keda-add-ons-http-{operator,interceptor,scaler} in openshift-keda. Needed by
# HTTP-triggered functions (func --deployer keda).
set -euo pipefail

oc patch kedacontroller keda -n openshift-keda --type=merge \
  -p '{"spec":{"httpAddon":{"enabled":true}}}'

for d in keda-add-ons-http-operator keda-add-ons-http-interceptor keda-add-ons-http-scaler; do
  for _ in $(seq 1 60); do
    oc get deployment "$d" -n openshift-keda >/dev/null 2>&1 && break
    sleep 5
  done
  oc wait --for=condition=Available "deployment/$d" -n openshift-keda --timeout=300s
done
oc get pods -n openshift-keda
