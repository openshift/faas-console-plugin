# E8f: KEDA Kafka scaler caps the reported lag (2026-12-14)

Observed: 3000 messages produced round-robin to demo-topic (3 partitions) while kafka-fn was at 0 replicas.
External metric / keda_scaler_metrics_value peaked at 15, not ~3000 (see E6-watch-timeline.txt 11:05:33).

Cause: KEDA v2.20.2 pkg/scalers/kafka_scaler.go, getTotalLag():
  if !AllowIdleConsumers || LimitToPartitionsWithLag || EnsureEvenDistributionOfPartitions {
      upperBound := totalTopicPartitions
      if (totalLag / LagThreshold) > upperBound { totalLag = upperBound * LagThreshold }
  }
-> with allowIdleConsumers=false (default), lagThreshold=5, 3 partitions: reported lag <= 15, replicas <= 3 (maxReplicaCount 5 never reached).
Source: https://github.com/kedacore/keda/blob/v2.20.2/pkg/scalers/kafka_scaler.go

Also: partitions without a committed offset count lag 1 each (scaleToZeroOnInvalidOffset=false default),
kafka-fn could not scale to zero after a single-partition burst (E8b). func v0.51.0 KEDATrigger exposes only
type, targetValue, lagThreshold, activationLagThreshold (schema/func_yaml-schema.json), so neither option is settable.
