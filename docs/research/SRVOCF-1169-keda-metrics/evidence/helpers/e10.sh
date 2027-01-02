#!/usr/bin/env bash
# e10 <outfile> <port> <ns> <query>...: run queries against thanos-querier from a pod with fn-viewer token
OUT=$1; PORT=$2; NS=$3; shift 3
TOKEN=$(oc create token fn-viewer -n faas-demo --duration=1h)
CMDS=""
for q in "$@"; do
  enc=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$q")
  if [ -n "$NS" ]; then url="https://thanos-querier.openshift-monitoring.svc:$PORT/api/v1/query?namespace=$NS&query=$enc"; else url="https://thanos-querier.openshift-monitoring.svc:$PORT/api/v1/query?query=$enc"; fi
  CMDS="$CMDS echo '### port=$PORT namespace=$NS query: $q'; curl -sk -w '\nHTTP %{http_code}\n' -H \"Authorization: Bearer \$T\" '$url';"
done
oc run e10 -n faas-demo --rm -i --restart=Never --image=registry.access.redhat.com/ubi9/ubi-minimal --env=T="$TOKEN" -- sh -c "$CMDS" 2>&1 | grep -vE 'Warning: would|recorded in container|command prompt|deleted from' >> "$OUT"
