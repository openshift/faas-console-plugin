#!/usr/bin/env bash
# SRVOCF-1169: set up a fresh cluster for live testing with one command:
# CMA with the HTTP add-on and monitoring, Kafka, user-workload monitoring
# with the Kafka Exporter, and the two sample functions kafka-fn and http-fn.
# Runs the step scripts of section 3.3 in order and stops at the first failure.
# Prerequisites: oc logged in as cluster-admin, func v0.51.0, Go, jq.
# Usage: ./setup.sh
#
# Step by step instead, from the research directory
# (docs/research/SRVOCF-1169-keda-metrics):
#   ./assets/cluster-setup/install-cma.sh                      # 1. CMA operator and KedaController
#   ./assets/cluster-setup/enable-http-addon.sh                # 2. HTTP add-on
#   ./assets/cluster-setup/enable-cma-monitoring.sh            # 3. collection by OpenShift monitoring
#   ./assets/cluster-setup/install-kafka.sh                    # 4. Kafka operator, cluster and topic
#   ./assets/cluster-setup/enable-user-workload-monitoring.sh  # 5. user-workload monitoring, Kafka Exporter
#   ./assets/cluster-setup/deploy-functions.sh                 # 6. kafka-fn and http-fn
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
STEPS=(
  install-cma                       # 1. CMA operator and KedaController
  enable-http-addon                 # 2. HTTP add-on
  enable-cma-monitoring             # 3. collection by OpenShift monitoring
  install-kafka                     # 4. Kafka operator, cluster and topic
  enable-user-workload-monitoring   # 5. user-workload monitoring, Kafka Exporter
  deploy-functions                  # 6. kafka-fn and http-fn
)

oc whoami >/dev/null || { echo "Not logged in to a cluster (oc whoami failed)" >&2; exit 1; }
echo "Cluster: $(oc whoami --show-server) as $(oc whoami)"

start=$SECONDS
for i in "${!STEPS[@]}"; do
  step=${STEPS[$i]}
  t=$SECONDS
  echo
  echo "=== Step $((i + 1))/${#STEPS[@]}: $step ($(date +%T))"
  "$HERE/$step.sh"
  echo "=== Step $((i + 1)) done in $((SECONDS - t)) s"
done

echo
echo "Setup done in $(( (SECONDS - start) / 60 )) min $(( (SECONDS - start) % 60 )) s. Check with:"
echo "  $HERE/query-prom.sh 'up{namespace=\"openshift-keda\"}'   # 4 targets, all with value 1"
echo "  oc get scaledobject,httpscaledobject -A                  # kafka-fn-kafka and http-fn READY True"
