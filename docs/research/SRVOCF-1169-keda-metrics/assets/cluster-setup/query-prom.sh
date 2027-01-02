#!/usr/bin/env bash
# SRVOCF-1169: run a PromQL query against the central thanos-querier
# (what the OCP console's Observe -> Metrics view queries).
# Prints one line per series: value, then all labels sorted by name.
# Usage: ./query-prom.sh 'up{namespace="openshift-keda"}'
set -euo pipefail

QUERY="$1"
QUERIER=$(oc get pod -n openshift-monitoring -l app.kubernetes.io/name=thanos-query -o jsonpath='{.items[0].metadata.name}')

oc exec -n openshift-monitoring "$QUERIER" -c thanos-query -- sh -c \
  "curl -s --get -H 'Authorization: Bearer \$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)' \
   --data-urlencode 'query=$QUERY' http://localhost:9090/api/v1/query" \
  | jq -r '
      if .status != "success" then error("query failed: \(.error // .)") else . end
      | (.data.result[]
         | "\(.value[1] | (" " * (14 - length)) + .)  \(.metric | to_entries | sort_by(.key) | map("\(.key)=\(.value)") | join(","))"),
        "(\(.data.result | length) series)"'
