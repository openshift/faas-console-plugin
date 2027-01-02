#!/usr/bin/env bash
# watch-lag <seconds>: every 10s replicas, HPA desired, KEDA external metric, exporter real lag (UWM)
R="$(cd "$(dirname "$0")/../.." && pwd)"
end=$(( $(date +%s) + $1 ))
while [ $(date +%s) -lt $end ]; do
  rep=$(oc get deploy kafka-fn -n faas-demo -o jsonpath='{.status.replicas}')
  des=$(oc get hpa keda-hpa-kafka-fn-kafka -n faas-demo -o jsonpath='{.status.desiredReplicas}')
  keda=$(oc get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/faas-demo/s0-kafka-demo-topic?labelSelector=scaledobject.keda.sh%2Fname%3Dkafka-fn-kafka" | jq -r '.items[0].value')
  real=$($R/assets/cluster-setup/query-prom.sh 'sum(kafka_consumergroup_lag{consumergroup="kafka-fn"})' | awk 'NR==1{print $1}')
  echo "$(date +%T) replicas=${rep:-0} hpa_desired=${des:-0} keda_value=$keda real_lag(exporter,30s scrape)=$real"
  sleep 8
done
