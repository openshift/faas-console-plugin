#!/usr/bin/env bash
# snap <label>: PromQL snapshot of function-related series via thanos-querier
set -u
cd "$(dirname "$0")/../.."
Q=./assets/cluster-setup/query-prom.sh; L=$1; OUT=evidence/snapshots/$L.txt; mkdir -p evidence/snapshots
run() { echo "### $1"; $Q "$1" 2>&1; echo; }
{
echo "# snapshot $L $(date -Is)"
echo "# replicas: $(oc get deploy kafka-fn -n faas-demo -o jsonpath='kafka-fn={.status.replicas}') $(oc get deploy http-fn -n faas-demo-2 -o jsonpath='http-fn={.status.replicas}')"
run '{__name__=~"keda_scaler_.*|keda_scaled_object_.*",exported_namespace=~"faas-demo.*"}'
run '{__name__=~"kube_horizontalpodautoscaler_.*",horizontalpodautoscaler=~"keda-hpa-.*|http-fn"}'
run '{__name__=~"kube_deployment_.*",deployment=~"kafka-fn|http-fn"}'
run 'kube_pod_labels{namespace=~"faas-demo.*"}'
run 'kube_pod_status_ready{namespace=~"faas-demo.*",condition="true"}'
run 'sum by (namespace,pod,container) (rate(container_cpu_usage_seconds_total{namespace=~"faas-demo.*",container!=""}[2m]))'
run 'container_memory_working_set_bytes{namespace=~"faas-demo.*",container!=""}'
run '{__name__=~"interceptor_.*"}'
run 'count by (__name__) ({__name__=~"kube_deployment_labels|kube_horizontalpodautoscaler_labels|kube_horizontalpodautoscaler_annotations"})'
} > $OUT
echo "$OUT: $(grep -c . $OUT) lines"
