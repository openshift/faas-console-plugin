#!/usr/bin/env bash
# watch <seconds> <file>: replicas + external-metric values every 10s
end=$(( $(date +%s) + $1 ))
while [ $(date +%s) -lt $end ]; do
  k=$(oc get deploy kafka-fn -n faas-demo -o jsonpath='{.status.replicas}')
  h=$(oc get deploy http-fn -n faas-demo-2 -o jsonpath='{.status.replicas}')
  lag=$(oc get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/faas-demo/s0-kafka-demo-topic?labelSelector=scaledobject.keda.sh%2Fname%3Dkafka-fn-kafka" | python3 -c 'import json,sys;print(json.load(sys.stdin)["items"][0]["value"])' 2>/dev/null)
  hr=$(oc get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/faas-demo-2/s0-http-faas-demo-2_002Fhttp-fn?labelSelector=scaledobject.keda.sh%2Fname%3Dhttp-fn" | python3 -c 'import json,sys;print(json.load(sys.stdin)["items"][0]["value"])' 2>/dev/null)
  echo "$(date +%T) kafka-fn replicas=${k:-0} lag=$lag | http-fn replicas=${h:-0} metric=$hr"
  sleep 10
done
