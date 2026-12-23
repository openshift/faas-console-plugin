#!/usr/bin/env bash
# SRVOCF-1169: install Red Hat Streams for Apache Kafka (amq-streams) and a
# single-broker Kafka cluster for the Kafka-triggered sample function.
set -euo pipefail

oc apply -f - <<'EOF'
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: amq-streams
  namespace: openshift-operators
spec:
  channel: stable
  installPlanApproval: Automatic
  name: amq-streams
  source: redhat-operators
  sourceNamespace: openshift-marketplace
EOF

echo "Waiting for amq-streams CSV..."
for _ in $(seq 1 60); do
  phase=$(oc get csv -n openshift-operators -o jsonpath='{range .items[?(@.spec.displayName=="Streams for Apache Kafka")]}{.status.phase}{end}' 2>/dev/null || true)
  [ "$phase" = "Succeeded" ] && break
  sleep 5
done
oc get csv -n openshift-operators | grep amqstreams

oc create namespace faas-kafka --dry-run=client -o yaml | oc apply -f -

# Single-broker, ephemeral-storage KRaft Kafka cluster (spike-grade, not production).
oc apply -f - <<'EOF'
apiVersion: kafka.strimzi.io/v1
kind: Kafka
metadata:
  name: demo-cluster
  namespace: faas-kafka
  annotations:
    strimzi.io/node-pools: enabled
    strimzi.io/kraft: enabled
spec:
  kafka:
    listeners:
    - name: plain
      port: 9092
      type: internal
      tls: false
    config:
      offsets.topic.replication.factor: 1
      transaction.state.log.replication.factor: 1
      transaction.state.log.min.isr: 1
      default.replication.factor: 1
      min.insync.replicas: 1
  entityOperator:
    topicOperator: {}
---
apiVersion: kafka.strimzi.io/v1
kind: KafkaNodePool
metadata:
  name: broker
  namespace: faas-kafka
  labels:
    strimzi.io/cluster: demo-cluster
spec:
  replicas: 1
  roles:
  - controller
  - broker
  storage:
    type: ephemeral
EOF

echo "Waiting for Kafka cluster..."
oc wait --for=condition=Ready kafka/demo-cluster -n faas-kafka --timeout=600s

# Topic consumed by the kafka-fn sample function (3 partitions).
oc apply -f - <<'EOF'
apiVersion: kafka.strimzi.io/v1
kind: KafkaTopic
metadata:
  name: demo-topic
  namespace: faas-kafka
  labels:
    strimzi.io/cluster: demo-cluster
spec:
  partitions: 3
  replicas: 1
EOF
oc wait --for=condition=Ready kafkatopic/demo-topic -n faas-kafka --timeout=120s

oc get pods -n faas-kafka
oc get kafkatopic -n faas-kafka
