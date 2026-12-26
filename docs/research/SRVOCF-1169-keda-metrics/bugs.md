# Discovered bugs: SRVOCF-1169 KEDA telemetry research

Bugs found while testing, to be reported to the owning team. Setup and versions: [section 3 of the main research doc](README.md#3-test-setup).

## BUG-1: Kafka function stops delivering one message, its partition stays blocked

- **Component:** func v0.51.0 KEDA deployer, Kafka path: the `kafka-runtime` sidecar (`gcr.io/knative-releases/knative.dev/func-adapter-kafka/cmd/fkafka-runtime:v0.1.0`) and the Go function runtime with `invoke: cloudevent`. Which of the two hangs is not known.
- **Owner:** func team.
- **Found:** 2026-12-16 on OCP v4.22.25, CMA v2.20.2-2, Streams for Apache Kafka v3.2.2-10. Seen in 3 of 4 bursts of 20,000 messages (the first one drained normally), once with a hand-patched ScaledObject and twice with func's defaults [E14, E17, E18 in [evidence/](evidence/README.md)]. Earlier bursts of up to 3000 messages always drained. Seen again on 2026-12-21 on a fresh cluster with func's defaults: a burst of 150,000 messages left partition 0 stuck at offset 18196 [E25].

**What happens.** During a burst, the sidecar's delivery of one message to the function times out. It retries the same message forever with growing backoff, and the partition makes no progress. The function's handler is called on every retry, but the sidecar never receives the response:

```
kafka-runtime:  {"level":"warn","error":"delivering event to http://127.0.0.1:8080/ failed: Post \"http://127.0.0.1:8080/\": context deadline exceeded",
                 "topic":"demo-topic","partition":1,"offset":19339,"attempt":8,"retryIn":12800,"message":"delivery to function failed; will retry"}
user-container: 2026/12/16 15:27:28 received event dev.knative.kafka.event: message 16517
user-container: 2026/12/16 15:28:04 received event dev.knative.kafka.event: message 16517
```

The other partitions keep working. The handler of the sample function only logs ([function.go](assets/functions/kafka-fn/function.go)), so it cannot block itself. The sidecar runs with `requestTimeout: 30000` and `maxConcurrency: 16`.

**Reproduction:**

1. Set up the cluster with the scripts from [section 3.3](README.md#33-setting-up-the-cluster) (steps 1 to 6).
2. Wait until kafka-fn is at zero replicas, then run `./assets/cluster-setup/make-kafka-traffic.sh 20000`.
3. After about 75 s, check the consumer group:

   ```sh
   oc exec -n faas-kafka demo-cluster-broker-0 -- /opt/kafka/bin/kafka-consumer-groups.sh \
     --bootstrap-server localhost:9092 --describe --group kafka-fn
   ```

**Expected:** lag 0 on all partitions, kafka-fn scales back to zero.

**Actual:** one partition keeps a lag that never goes down (1162 and 7829 in two runs, growing with later bursts). kafka-fn stays at its current replica count. The sidecar of the pod that owns the partition logs `context deadline exceeded` for the same offset over and over.

**Workaround:** delete the affected pod (`oc delete pod -n faas-demo -l function.knative.dev/name=kafka-fn`). The new pod delivers the message and the lag drops to 0.

**Impact on telemetry:** the failure is visible only as lag that does not go down (`keda_scaler_metrics_value`, or `kafka_consumergroup_lag` from the Kafka Exporter). There is no error metric for failed deliveries, and the sidecar exposes no metrics at all, so the reason is only in the sidecar log.

## BUG-2: CMA's PodMonitor for its own operator matches no pod

- **Component:** CMA v2.20.2-2, PodMonitor `keda-olm-operator` in `openshift-keda`.
- **Owner:** CMA team.
- **Found:** 2026-12-16 on OCP v4.22.25 [E19 in [evidence/](evidence/README.md)].

**What happens.** CMA creates a PodMonitor that selects pods with the label `name: keda-olm-operator`, the upstream name (`resources/keda-olm-operator.yaml` in openshift/custom-metrics-autoscaler-operator at commit 24df960). CMA's CSV runs its operator pod as `name: custom-metrics-autoscaler-operator` instead. The selector matches nothing, so Prometheus never scrapes the CMA operator, even with cluster monitoring enabled for the namespace.

**Reproduction:**

1. Install CMA and enable monitoring ([section 3.3](README.md#33-setting-up-the-cluster), steps 1 to 3).
2. Compare the selector with the pod labels:

   ```sh
   oc get podmonitor keda-olm-operator -n openshift-keda -o jsonpath='{.spec.selector}'
   oc get pods -n openshift-keda -l name=keda-olm-operator    # no pods
   oc get pods -n openshift-keda -l name=custom-metrics-autoscaler-operator
   ```

3. `./assets/cluster-setup/query-prom.sh 'count by (job) (up{namespace="openshift-keda"})'` lists keda-operator, keda-metrics-apiserver, keda-admission-webhooks (and the interceptor, if its ServiceMonitor was added), but no job for the CMA operator.

**Expected:** a target for the CMA operator. Its pod serves `/metrics` on port 8080.

**Actual:** no target.

**Impact on telemetry:** low. The CMA operator only exposes generic operator metrics (controller-runtime, workqueue, Go runtime), nothing about functions.

## BUG-3: No `keda_scaler_http_*` metrics for Prometheus triggers with a custom CA or TLS authentication

- **Component:** KEDA v2.20.2 (CMA v2.20.2-2), Prometheus scaler.
- **Owner:** upstream KEDA, through the CMA team.
- **Found:** 2026-12-18 on OCP v4.22.25 [E20 in [evidence/](evidence/README.md)].

**What happens.** KEDA v2.20 counts and times the outbound HTTP calls of scalers in `keda_scaler_http_requests_total` and `keda_scaler_http_request_duration_seconds`, through an instrumented HTTP transport. When a Prometheus trigger's authentication sets a CA (`ca`) or TLS client certificates, the scaler replaces that transport with a plain one (`pkg/scalers/prometheus_scaler.go`, lines 95 to 108 at v2.20.2), and its calls are no longer recorded. Red Hat's own example authenticates with a bearer token only and is not affected; a CA is needed when the TLS certificate of thanos-querier is to be verified against the cluster's service CA.

**Reproduction:**

1. Install CMA ([section 3.3](README.md#33-setting-up-the-cluster), steps 1 to 3).
2. Create a ScaledObject with two Prometheus triggers against `https://thanos-querier.openshift-monitoring.svc:9091` with bearer authentication: one whose TriggerAuthentication passes `ca`, one with `unsafeSsl: "true"` and no `ca` (manifests in E20).
3. `oc get --raw /api/v1/namespaces/openshift-keda/services/http:keda-operator:8080/proxy/metrics | grep keda_scaler_http_requests_total`

**Expected:** a series for each trigger.

**Actual:** only the trigger without `ca` has a series (`status_code="200"`). Both triggers work and report values in `keda_scaler_metrics_value`.

**Impact on telemetry:** low. The affected metrics describe KEDA's calls to Prometheus, not the functions, and only for Prometheus-scaled workloads.
