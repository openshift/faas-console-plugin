#!/usr/bin/env bash
# SRVOCF-1169: send N GET requests (default 1) to the http-fn sample function
# through its interceptor bridge Service, from a short-lived pod in faas-demo-2.
# The first request after scale-to-zero is a cold start (0 -> 1 replica).
# Prints one line per request: HTTP status and total time in seconds.
set -euo pipefail
N="${1:-1}"
URL="http://http-fn-interceptor-bridge.faas-demo-2.svc:8080/"
# Remove a leftover pod from an interrupted run.
oc delete pod http-client -n faas-demo-2 --ignore-not-found >/dev/null
oc run http-client -n faas-demo-2 --rm -i --restart=Never \
  --image=registry.access.redhat.com/ubi9/ubi-minimal -- \
  sh -c "for i in \$(seq 1 $N); do curl -s -o /dev/null -w '%{http_code} %{time_total}s\n' $URL; sleep 0.5; done" \
  2>&1 | grep -vE 'Warning: would violate|recorded in container|command prompt|deleted from'

cat <<EOT
What to watch:

  Replicas going 0 -> 1 on the first request, back to 0 after 5 idle minutes:
    oc get deploy http-fn -n faas-demo-2 -w

  Requests the interceptor forwarded to http-fn (counter, per status code):
    ./query-prom.sh 'interceptor_request_count_total{route_name="http-fn"}'
EOT
