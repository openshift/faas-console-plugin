# Glossary: SRVOCF-1169 KEDA telemetry research

Terms used in the [main research doc](README.md), with examples from the test setup ([section 3](README.md#3-test-setup)). Source numbers refer to [sources.md](sources.md).

| Term | Meaning, with an example from the test setup |
|---|---|
| Activation, `activationLagThreshold` | The threshold above which a trigger asks for at least one replica, so KEDA wakes the function from 0 to 1. kafka-fn uses `activationLagThreshold: 1`: more than 1 waiting message wakes it [S26] |
| Attribution | Assigning a series to a function and namespace by its labels. `scaledObject="kafka-fn-kafka"` plus `exported_namespace="faas-demo"` means kafka-fn in `faas-demo` ([section 6](README.md#6-filtering-to-functions)) |
| CMA | Custom Metrics Autoscaler Operator, Red Hat's build of KEDA. v2.20.2-2 is based on KEDA v2.20.2 |
| CMO | Cluster Monitoring Operator. Deploys and manages OpenShift's platform monitoring stack (Prometheus, thanos-querier, kube-state-metrics, metrics-server, ...) [S29] |
| Committed offset (`CURRENT-OFFSET`) | The position a consumer group has saved in Kafka for a partition: the next message it will read. Everything before it counts as processed. After a restart reading resumes there. `kafka-consumer-groups.sh` shows it as `CURRENT-OFFSET`; `-` means nothing committed yet [S34] |
| Consumer | Program that reads messages from a topic. For kafka-fn it is the `kafka-runtime` sidecar, which posts each message to the function as a CloudEvent |
| Consumer group | Consumers that share the work on a topic under one name (`kafka-fn`). Each partition is read by exactly one consumer of the group, so with 3 partitions at most 3 kafka-fn pods work in parallel. Other groups read the same messages independently [S34] |
| `cooldownPeriod` | How long a trigger must be inactive before KEDA scales to zero. kafka-fn: 30 s [S9] |
| Core metrics API | `metrics.k8s.io`, the Kubernetes API for current pod and node CPU and memory, served by metrics-server. Used by `oc adm top` and by HPAs with `cpu` or `memory` targets |
| DCGM, DCGM exporter | NVIDIA Data Center GPU Manager reads the state of NVIDIA data center GPUs; the DCGM exporter publishes it as Prometheus metrics. Example: `DCGM_FI_DEV_GPU_UTIL_RATIO 1` for the Tesla T4 that gpu-fn used ([gpu.md](gpu.md#2-gpu-metrics-for-function-workloads)) |
| `exported_namespace` | The name Prometheus gives a scraped series' own `namespace` label when the scrape's `namespace` label (the scraped pod's namespace) takes its place. On KEDA series it holds the ScaledObject's namespace |
| External metrics API | `external.metrics.k8s.io`, the Kubernetes API through which the HPA reads metrics that do not belong to a pod. Served by keda-metrics-apiserver. One metric per ScaledObject trigger, current value only [S4] |
| `honorLabels` | ServiceMonitor setting: when a label of the scraped series collides with a label Prometheus adds, the scraped one wins. With it, gpu-fn's GPU series kept `namespace="gpu-demo"` instead of `nvidia-gpu-operator` ([gpu.md](gpu.md#3-attribution)) |
| HPA | HorizontalPodAutoscaler. Kubernetes autoscaler that KEDA creates per ScaledObject (`keda-hpa-<scaledobject>`). Every 15 s it computes replicas from its metrics; with several metrics the largest result wins [S28] |
| HTTP add-on | KEDA extension for scaling on HTTP traffic: interceptor, scaler and operator. Shipped with CMA, off by default |
| HTTPScaledObject | HTTP add-on resource that maps host names to a Service and a scaling target. func creates one per HTTP function |
| Interceptor | HTTP add-on proxy in the request path. Counts and times requests and holds them during a cold start |
| Kafka Exporter | Strimzi component that exposes consumer-group offsets and the real lag per partition as metrics (`kafka_consumergroup_lag`). Runs in Kafka's namespace (`faas-kafka`) and needs user-workload monitoring to be collected |
| KEDA | Kubernetes Event-driven Autoscaling, the upstream project CMA is built from |
| keda-operator | KEDA's main component in `openshift-keda`. Runs the scale loop, scales a workload between 0 and 1 replicas, creates the HPA for 1 to N, and exposes the `keda_*` metrics. Example: `keda_scaler_metrics_value 15` for kafka-fn-kafka |
| KedaController | The custom resource in `openshift-keda` that configures CMA's components, for example `spec.httpAddon.enabled` |
| kube-state-metrics | Platform component that turns Kubernetes object state into metrics, for example `kube_pod_labels` or `kube_horizontalpodautoscaler_status_current_replicas` [S29] |
| kubelet (cAdvisor) | The agent on every node; its cAdvisor endpoint measures each container's CPU and memory. Example: `container_memory_working_set_bytes` of 6.9 MiB for http-fn's `user-container` |
| Lag | Messages in a partition that the consumer group has not processed yet: log-end offset minus committed offset. Summed over all partitions it is the load signal for Kafka functions. Example: offsets 1097 and 1100 give lag 3 [S26][S34] |
| Lag cap | KEDA reports at most partitions x `lagThreshold` (here 3 x 5 = 15) by default, because more consumers than partitions would sit idle. So the reported value is not the real backlog. With `allowIdleConsumers: true` the cap is off and KEDA reports the real lag [S27] |
| `lagThreshold` | KEDA's target lag per replica, used as the HPA's target. kafka-fn: 5, so a lag of 12 asks for 3 replicas (12 / 5, rounded up) [S26] |
| Log-end offset (`LOG-END-OFFSET`) | The offset the next new message in a partition will get, which equals the number of messages ever written to it [S34] |
| Metrics adapter | keda-metrics-apiserver. Serves the external metrics API by asking keda-operator; has no data of its own |
| Offset | A message's position in its partition, counted from 0. "Partition 1, offset 1097" is exactly one message [S34] |
| Partition | One of the ordered, append-only parts a topic is split into. `demo-topic` has 3. Partitions let several consumers read in parallel [S34] |
| Platform series | Series from the monitoring stack's own targets (kubelet, kube-state-metrics, node-exporter, ...), present on every cluster without setup |
| PodMonitor | Like a ServiceMonitor, but selects pods directly instead of a Service. Used for the Kafka Exporter |
| `pollingInterval` | How often keda-operator asks a trigger's scaler for its value. kafka-fn: 10 s (default 30 s) [S9] |
| Producer | Program that writes messages to a topic. In the tests: the pod started by `make-kafka-traffic.sh` |
| Prometheus, PromQL | The time-series database of the monitoring stack, and its query language |
| Scale loop | keda-operator's regular check of every ScaledObject's triggers, every `pollingInterval` |
| ScaledObject | KEDA resource that binds a Deployment to triggers. func creates `kafka-fn-kafka` and `http-fn` |
| `scaledownPeriod` | HTTP add-on equivalent of `cooldownPeriod`. http-fn: 300 s |
| Scaler | The KEDA code for one trigger type, for example `kafkaScaler`, or `externalPushScaler` for the HTTP add-on |
| Series, label | One time series in Prometheus: a metric name plus a unique set of labels, for example `keda_scaler_active{scaledObject="kafka-fn-kafka", ...}` |
| ServiceMonitor | Resource that tells Prometheus which Service endpoints to scrape |
| Signal | The number a trigger reads to decide how many replicas a workload needs: requests per second for http-fn, lag for kafka-fn, GPU utilization for a GPU workload |
| Tenancy port | Port 9092 of thanos-querier. Takes a `namespace` parameter, checks that the caller may view that project and returns only series with that `namespace` label [S30] |
| thanos-querier | The cluster's central PromQL endpoint over all Prometheus instances [S29] |
| Topic | A named stream of messages, `demo-topic`. Unlike a classic queue, reading does not delete messages: they stay for a retention period, and each consumer group keeps its own position [S34] |
| Trigger | One scaling rule in a ScaledObject (`spec.triggers`), for example `type: kafka` with its settings |
| `triggerIndex` | A trigger's position in `spec.triggers`, starting at 0. Part of every per-trigger series and of the metric name (`s0-...`) |
| User-workload monitoring | Optional second Prometheus for user projects, enabled by a cluster admin. Needed for metrics that live in user namespaces [S31] |
