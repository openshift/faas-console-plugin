#!/usr/bin/env bash
# SRVOCF-1169: build and deploy the two sample functions with func's KEDA deployer.
#   kafka-fn -> namespace faas-demo   (Kafka trigger, needs install-kafka.sh)
#   http-fn  -> namespace faas-demo-2 (HTTP trigger, needs enable-http-addon.sh)
#
# Pushes to the cluster's internal registry through its external route and
# creates an image pull secret per namespace. Works around the sandbox quirks
# (unwritable ~/.docker, ~/.config/func, Go caches) by using /tmp.
#
# Usage: ./deploy-functions.sh [kafka-fn|http-fn]   (default: both)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

# Expose the internal registry (idempotent) and wait for the route.
oc patch configs.imageregistry.operator.openshift.io/cluster --type=merge \
  --patch '{"spec":{"defaultRoute":true}}' >/dev/null
for _ in $(seq 1 30); do
  REGISTRY=$(oc get route default-route -n openshift-image-registry \
    --template='{{.spec.host}}' 2>/dev/null || true)
  [ -n "$REGISTRY" ] && break
  sleep 5
done
[ -n "$REGISTRY" ] || { echo "registry route not found" >&2; exit 1; }
echo "Registry: $REGISTRY"

export DOCKER_CONFIG=/tmp/srvocf/docker GOPATH=/tmp/srvocf/go GOCACHE=/tmp/srvocf/gocache
export FUNC_USERNAME="$(oc whoami)" FUNC_PASSWORD="$(oc whoami -t)"
mkdir -p "$DOCKER_CONFIG" "$GOPATH" "$GOCACHE"

deploy() {
  local fn="$1" ns="$2"
  oc create namespace "$ns" --dry-run=client -o yaml | oc apply -f -
  oc create secret docker-registry registry-route-creds -n "$ns" \
    --docker-server="$REGISTRY" \
    --docker-username="$FUNC_USERNAME" --docker-password="$FUNC_PASSWORD" \
    --dry-run=client -o yaml | oc apply -f -
  # --registry overrides the old cluster's route stored in func.yaml.
  func deploy -p "$HERE/../functions/$fn" --builder host --namespace "$ns" \
    --registry "$REGISTRY/$ns" --registry-insecure \
    --image-pull-secret registry-route-creds
}

case "${1:-all}" in
  kafka-fn) deploy kafka-fn faas-demo ;;
  http-fn)  deploy http-fn faas-demo-2 ;;
  *)        deploy kafka-fn faas-demo; deploy http-fn faas-demo-2 ;;
esac

oc get scaledobject,httpscaledobject,deploy -n faas-demo 2>/dev/null || true
oc get scaledobject,httpscaledobject,deploy -n faas-demo-2 2>/dev/null || true
