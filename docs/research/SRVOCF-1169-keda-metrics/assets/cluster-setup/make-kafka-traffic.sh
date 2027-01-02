#!/usr/bin/env bash
# SRVOCF-1169: produce N messages (default 300) to the demo-topic consumed by
# the kafka-fn sample function, to generate consumer-group lag and trigger
# scale-up. Uses the same image as the Strimzi broker pods.
# Messages are spread round-robin over all partitions: KEDA keeps one replica
# for any partition without a committed offset (scaleToZeroOnInvalidOffset
# defaults to false and func v0.51.0 does not expose it), so a burst into a
# single partition would block scale-to-zero.
set -euo pipefail
N="${1:-300}"
# Remove a leftover pod from an interrupted run.
oc delete pod kafka-producer -n faas-kafka --ignore-not-found >/dev/null
oc run kafka-producer -n faas-kafka --rm -i --restart=Never \
  --image="registry.redhat.io/amq-streams/kafka-42-rhel9@sha256:f688be965783079c330d8c5a89b85ea6dfed6a92850f2a0c1338cb188c3cf4d8" -- \
  bash -c "for i in \$(seq 1 $N); do echo \"message \$i\"; done | /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server demo-cluster-kafka-bootstrap.faas-kafka.svc:9092 --topic demo-topic --producer-property partitioner.class=org.apache.kafka.clients.producer.RoundRobinPartitioner"

cat <<EOT
Produced $N messages. What to watch:

  Replicas going 0 -> 1 (KEDA) -> up to 3 (HPA) and back to 0:
    oc get deploy kafka-fn -n faas-demo -w

  What KEDA reports to the HPA: TARGETS = lag value per replica / target 5.
  KEDA caps the lag value at partitions x lagThreshold (3 x 5 = 15), so it is
  a scaling signal, not the real number of waiting messages:
    oc get hpa keda-hpa-kafka-fn-kafka -n faas-demo -w

  Real lag per partition (messages not yet consumed):
    oc exec -n faas-kafka demo-cluster-broker-0 -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group kafka-fn
EOT
