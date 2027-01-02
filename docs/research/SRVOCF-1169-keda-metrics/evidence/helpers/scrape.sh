#!/usr/bin/env bash
# scrape <suffix>: raw /metrics of each CMA component via the API server service proxy
set -u
OUT=evidence/E2-scrapes; S=$1
for t in keda-operator:8080 keda-metrics-apiserver:8080 keda-admission-webhooks:8080 keda-add-ons-http-interceptor-metrics:2223 keda-add-ons-http-operator-metrics:8080; do
  n=${t%%:*}
  oc get --raw "/api/v1/namespaces/openshift-keda/services/http:$t/proxy/metrics" > $OUT/$n.$S.prom 2>$OUT/$n.$S.err
  echo "$n: $(grep -c '^[a-z]' $OUT/$n.$S.prom) samples, $(grep '^# TYPE' $OUT/$n.$S.prom | wc -l) families $(head -c 200 $OUT/$n.$S.err)"
done
# scaler: find its metrics port
oc get svc keda-add-ons-http-external-scaler -n openshift-keda -o jsonpath='{.spec.ports}{"\n"}'
P=$(oc get pod -n openshift-keda -o name | grep add-ons-http-scaler | cut -d/ -f2)
oc get --raw "/api/v1/namespaces/openshift-keda/pods/http:$P:2223/proxy/metrics" > $OUT/keda-add-ons-http-scaler.$S.prom 2>&1
echo "keda-add-ons-http-scaler (pod proxy, no Service): $(grep -c '^[a-z]' $OUT/keda-add-ons-http-scaler.$S.prom) samples"
