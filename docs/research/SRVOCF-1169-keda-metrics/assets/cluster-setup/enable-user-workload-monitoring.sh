#!/usr/bin/env bash
# SRVOCF-1169: enable OpenShift user-workload monitoring and collect the
# Strimzi Kafka Exporter (per-partition consumer-group lag) in faas-kafka.
#
# Platform Prometheus only scrapes namespaces labeled
# openshift.io/cluster-monitoring=true. Metrics endpoints in user namespaces
# (a function's own /metrics, the Kafka Exporter in faas-kafka) are scraped by
# the user-workload Prometheus, which a cluster admin enables here.
set -euo pipefail

# 1. Enable user-workload monitoring. An existing cluster-monitoring-config is
#    not changed: it must already contain enableUserWorkload: true.
if oc get configmap cluster-monitoring-config -n openshift-monitoring >/dev/null 2>&1; then
  CONFIG="$(oc get configmap cluster-monitoring-config -n openshift-monitoring -o jsonpath='{.data.config\.yaml}')"
  if ! grep -q 'enableUserWorkload: *true' <<<"$CONFIG"; then
    echo "ERROR: cluster-monitoring-config exists without enableUserWorkload: true." >&2
    echo "Add it to the existing config and rerun. Current config:" >&2
    echo "$CONFIG" >&2
    exit 1
  fi
  echo "cluster-monitoring-config already enables user-workload monitoring"
else
  oc apply -f - <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: cluster-monitoring-config
  namespace: openshift-monitoring
data:
  config.yaml: |
    enableUserWorkload: true
EOF
fi

echo "Waiting for the user-workload Prometheus..."
for _ in $(seq 1 60); do
  oc get statefulset prometheus-user-workload -n openshift-user-workload-monitoring >/dev/null 2>&1 && break
  sleep 5
done
oc rollout status statefulset/prometheus-user-workload -n openshift-user-workload-monitoring --timeout=300s

# 2. Turn on the Strimzi Kafka Exporter for the demo cluster.
oc patch kafka demo-cluster -n faas-kafka --type=merge \
  -p '{"spec":{"kafkaExporter":{"topicRegex":".*","groupRegex":".*"}}}'
for _ in $(seq 1 60); do
  oc get deployment demo-cluster-kafka-exporter -n faas-kafka >/dev/null 2>&1 && break
  sleep 5
done
oc wait --for=condition=Available deployment/demo-cluster-kafka-exporter -n faas-kafka --timeout=300s

# 3. Tell the user-workload Prometheus to scrape the exporter.
oc apply -f - <<'EOF'
apiVersion: monitoring.coreos.com/v1
kind: PodMonitor
metadata:
  name: kafka-exporter
  namespace: faas-kafka
spec:
  selector:
    matchLabels:
      strimzi.io/name: demo-cluster-kafka-exporter
  podMetricsEndpoints:
  - port: tcp-prometheus
    interval: 30s
EOF

echo "Done. Verify with: ./query-prom.sh 'kafka_consumergroup_lag'"
