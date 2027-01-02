# Irrelevant metric inventory: SRVOCF-1169 KEDA telemetry research

Metrics that CMA v2.20.2-2's components expose but that say nothing about functions, plus platform series that are not needed (section 11) and DCGM exporter metrics (section 12). Moved out of [section 5 of the main research doc](README.md#5-metric-inventory), which keeps the relevant ones. Read live from the components' `/metrics` endpoints [S19, E2, E11, E20]. Source numbers refer to [sources.md](sources.md).

## 1. keda-operator metrics that are not about functions

| Metric | Meaning | Example (live) | Why not relevant |
|---|---|---|---|
| `keda_scaler_detail_errors_total` | Failed reads per trigger. The HPA asks KEDA for a trigger's value only while the workload runs; this counter counts only failures on those requests | `0` for a ScaledObject whose Prometheus server does not exist, while at zero replicas; `5` after scaling it to 1 (E11) | Misses every error while a function is at zero. `keda_scaled_object_errors_total` counts the same failures in all states |
| `keda_scaler_empty_upstream_responses_total` | A Prometheus trigger's query returned no data. Recorded only by the Prometheus scaler [S46] | `30` for a trigger querying `sum(metric_that_does_not_exist)`, while `keda_scaled_object_errors_total` stayed `0` (E20) | Only Prometheus triggers produce it, and func creates only `http` and `kafka` triggers [S17]. It would matter if func added Prometheus triggers, for example for GPU scaling on `avg(DCGM_FI_DEV_GPU_UTIL_RATIO{...})`: when the GPU exporter is missing or the query has a typo, KEDA treats the empty result as `0` (`ignoreNullValues` defaults to `true`), the function never scales up, and no error is counted. This counter would be the only metric that shows it |
| `keda_scaler_http_requests_total` | Outbound HTTP calls a scaler makes to read its value, by status code, for example a Prometheus trigger calling thanos-querier once per `pollingInterval` | `9` calls with `status_code="200"` (E20) | Only Prometheus and other HTTP-based triggers produce it, not `http` or `kafka`. Even there it adds only the status code to what `keda_scaled_object_errors_total` and the `KEDAScalerFailed` event already show, for example `403` when the token lost its permission. Missing when the trigger uses a CA ([BUG-3](bugs.md#bug-3-no-keda_scaler_http_-metrics-for-prometheus-triggers-with-a-custom-ca-or-tls-authentication)) |
| `keda_scaler_http_request_duration_seconds` | Duration of a scaler's outbound HTTP calls. Labels only `scaler` and `status_code` | 9 calls, 0.037 s in total | Cannot be tied to a function |
| `keda_resource_registered_total` | Number of KEDA resources per namespace and type | `2` ScaledObjects in `faas-scratch` | A count of ScaledObjects, not of functions or their activity |
| `keda_trigger_registered_total` | Number of triggers per type, whole cluster | `kafka` 2 | Cluster-wide, no function label |
| `keda_internal_scale_loop_latency_seconds` | How late KEDA's scale loop ran a ScaledObject compared with its schedule | `0.02` s for the interceptor's ScaledObject | KEDA's own health |
| `keda_build_info` | KEDA version | `version="2.20.2"` | Static |
| `keda_internal_metricsservice_grpc_server_*` | The 5 metrics `started_total`, `handled_total`, `msg_received_total`, `msg_sent_total`, `handling_seconds` of the gRPC calls keda-metrics-apiserver makes for the HPA | | KEDA's own internal traffic |

Documented for v2.20 but not exposed on the test cluster, because the objects they count are not used: `keda_scaled_job_errors_total` (ScaledJobs; func creates ScaledObjects) and `keda_cloudeventsource_events_emitted_total` / `keda_cloudeventsource_events_queued` (CloudEventSources; they appear once a CloudEventSource exists, section 9) [S3].

## 2. keda-metrics-apiserver

The metrics adapter's own `/metrics` describe the adapter, not the functions. The values it serves to the HPA through the external metrics API are the same as `keda_scaler_metrics_value` from keda-operator.

| Metric family | Meaning | Example (live) |
|---|---|---|
| `keda_internal_metricsservice_grpc_client_*` | The client side of the 5 gRPC metrics in section 1: the adapter's calls to keda-operator for each HPA read | `handled_total{grpc_method="GetMetrics", grpc_code="OK"}` 193 |
| `apiserver_*` and related (section 7) | The adapter runs a Kubernetes API server for the external metrics API; these describe it, for example `apiserver_request_total`, `apiserver_request_duration_seconds` | |

## 3. External metric names

Each trigger has an external metric name, listed in its ScaledObject's `.status.externalMetricNames`. It is the name the HPA reads through the external metrics API, and the `metric` label on the KEDA series, for example `keda_scaler_metrics_value{scaledObject="kafka-fn-kafka", metric="s0-kafka-demo-topic"}` [S19, E20]:

| ScaledObject | External metric names |
|---|---|
| `faas-demo/kafka-fn-kafka` | `s0-kafka-demo-topic` |
| `faas-demo-2/http-fn` | `s0-http-faas-demo-2_002Fhttp-fn` |
| `openshift-keda/keda-add-ons-http-interceptor` | `s0-http-openshift-keda_002Fkeda-add-ons-http-interceptor` |
| `faas-scratch/prom-demo` (three Prometheus triggers) | `s0-prometheus`, `s1-prometheus`, `s2-prometheus` |

```sh
oc get scaledobject -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}: {.status.externalMetricNames}{"\n"}{end}'
```

Not needed for the plugin: the external metrics API is not one of its read paths ([recommendation 2](README.md#2-recommendations)), and func creates one trigger per ScaledObject, so `scaledObject` already identifies the trigger. The `metric` label only tells triggers apart when a ScaledObject has several, as `prom-demo` does.

## 4. Admission webhooks (keda-admission)

| Metric | Meaning | Example (live) |
|---|---|---|
| `keda_webhook_scaled_object_validations_total` | ScaledObjects validated, per namespace and action (`create`, `update`) | `faas-demo-2`, `create`: 4 |
| `keda_webhook_scaled_object_validation_errors_total` | ScaledObjects rejected, with a `reason`. Appears only after the first rejection | `reason="missing-requests"`: 1, for a `cpu` trigger on a container without CPU requests (E20) |

The webhook itself is needed for functions: it rejects invalid ScaledObjects before they reach KEDA, for example a `cpu` trigger without CPU requests or a second ScaledObject for the same Deployment [S47]. The create call then fails with the reason, so func sees the rejection when it deploys. Its metrics are not needed: they count validations per namespace.

The upstream v2.20 docs name both metrics differently from what the code exposes: `keda_webhook_scaled_object_validation_total` and `keda_webhook_scaled_object_validation_errors`. Red Hat's docs use `keda_scaled_object_validation_total` and `keda_scaled_object_validation_errors` [S3][S44].

## 5. HTTP add-on scaler and operator

Not collected: the scaler has no Service, the operator no ServiceMonitor.

| Metric | Meaning | Example (live) |
|---|---|---|
| `scaler_pinger_endpoints` | Number of interceptor pods the scaler polls | `1` |
| `scaler_pinger_fetch_duration_seconds` | Duration of one round of fetching counts from all interceptors | 2188 rounds, 1.15 s in total |
| `scaler_pinger_unreachable_pods` | Interceptor pods it could not reach in the last round | `0` |

No label refers to a function; these describe the HTTP add-on's health. The HTTP add-on operator exposes only framework metrics (section 7).

## 6. CMA operator

Not collected, because its PodMonitor selects a label its pod does not have ([BUG-2](bugs.md#bug-2-cmas-podmonitor-for-its-own-operator-matches-no-pod)). It exposes only framework metrics (section 7).

## 7. Framework metrics

Every component exposes, next to its own metrics, metrics from the libraries it is built on: the Go runtime (`go_*`), the process (`process_*`), Kubernetes' controller-runtime and the Operator SDK (`controller_runtime_*`, `workqueue_*`, `leader_election_*`, `certwatcher_*`, `rest_client_*`), the Prometheus client (`promhttp_*`), and in keda-metrics-apiserver the Kubernetes API server library (`apiserver_*` and related). A `*` stands for all metrics with that prefix. They describe the health of KEDA's and the HTTP add-on's own pods, never a function. A function pod's CPU and memory come from the kubelet ([section 4.1](README.md#41-components)), its runtime metrics would come from [recommendation 1](README.md#2-recommendations).

Overview from the live scrapes [S19, E2]. Together the seven components expose 944 framework metrics (211 distinct names, most of them the 140 `go_*` metrics every Go component has); the full lists are in the scrape files in [evidence/E2-scrapes/](evidence/E2-scrapes/):

| Family | Exposed by | Metrics |
|---|---|---|
| `controller_runtime_*` | keda-operator, keda-admission, keda-metrics-apiserver, CMA operator, HTTP add-on operator | Reconcile loops of the Kubernetes controllers: `reconcile_total`, `reconcile_errors_total`, `reconcile_time_seconds`, `active_workers`, `max_concurrent_reconciles`, panic and timeout counters |
| `workqueue_*` | keda-operator, keda-metrics-apiserver, CMA operator, HTTP add-on operator | Internal queues of those controllers: `adds_total`, `depth`, `retries_total`, `queue_duration_seconds`, `work_duration_seconds`, `unfinished_work_seconds`, `longest_running_processor_seconds` |
| `rest_client_requests_total`, `leader_election_master_status`, `certwatcher_*` | the same | Calls to the Kubernetes API, leader election, certificate reloads |
| `apiserver_*`, `authentication_*`, `authorization_*` and related | keda-metrics-apiserver | Its API server for the external metrics API: requests, latency, audit, authentication |
| `go_*`, `process_*`, `promhttp_*` | all seven | Go runtime (memory, garbage collection, goroutines), process (CPU, memory, open files), the metrics endpoint itself |

Why none of them is relevant: they measure the health of KEDA's and the HTTP add-on's own pods, for example how long keda-operator's reconcile loop takes or how much memory the interceptor process uses. No label refers to a function.

## 8. Newer than v2.20, not available on CMA v2.20.2-2

KEDA v2.21 adds gRPC client metrics for external scalers (`keda_grpc_client_*`) and the flag `--enable-high-cardinality-metrics-labels` [S45]. The flag does not matter for functions: in v2.21 it makes the per-function labels (`namespace`, `scaled_resource`) of the scaler HTTP and gRPC metrics opt-in. On v2.20.2 `keda_scaler_http_requests_total` already carries them [S19, E20], the core series have their labels regardless, and the affected metrics concern only Prometheus- or API-scaled workloads.

## 9. CloudEventSource

- **What it is:** a KEDA resource that sends copies of KEDA's own status events as CloudEvents to an HTTP endpoint or Azure Event Grid. It is outgoing, scales nothing, and is marked experimental. It forwards only ScaledObject ready, failed, removed, paused and unpaused, plus TriggerAuthentication changes, no scale-up or scale-down events [S8].
- **On CMA v2.20.2-2:** CMA installs the CRD and it works: a receiver got `keda.scaledobject.ready.v1` and `keda.scaledobject.paused.v1`, and `keda_cloudeventsource_events_emitted_total` counted 2. None of Red Hat's CMA docs mentions it, so its support status is unclear [S19, E21].
- **No value for the plugin:** the plugin reads Kubernetes events directly, which include the scale steps ([recommendation 3](README.md#2-recommendations)). Forwarding events to an external system belongs to the logging spike [SRVOCF-1175](https://redhat.atlassian.net/browse/SRVOCF-1175).

## 10. Prometheus trigger as an HTTP fallback

A Prometheus trigger scales on any PromQL query. Without the HTTP add-on, an HTTP function could in principle scale on the request rate from the OpenShift router's metrics. It is not an option for func functions: func creates only `http` and `kafka` triggers [S17]. Even with it, nothing would hold requests that arrive at zero replicas, so they would fail until a pod is ready; this follows from the design and was not tested.

## 11. Platform series not needed for functions

kube-state-metrics series about functions that [section 5.4 of the main research doc](README.md#54-platform-series-about-functions) leaves out. The plugin backend can read a function's Deployment, HPA and ScaledObject through the Kubernetes API with the user's token, so a series is only kept if the views need its history or one value across many functions. Examples from kafka-fn and http-fn running [S19, E5].

| Metric | Meaning | Example (live) | Why not relevant |
|---|---|---|---|
| `kube_horizontalpodautoscaler_status_desired_replicas` | Replicas the HPA wants | `1` | The HPA writes its decision into the Deployment, so `kube_deployment_spec_replicas` has the same value and history |
| `kube_horizontalpodautoscaler_spec_max_replicas` | Upper limit, the ScaledObject's `maxReplicaCount` | `5` for kafka-fn, `3` for http-fn | Fixed configuration, read from the ScaledObject through the API |
| `kube_horizontalpodautoscaler_status_condition` | HPA conditions such as `ScalingActive`, `ScalingLimited` [S50] | `ScalingActive=true`, `false` at zero | The current condition is in the HPA's `status.conditions`. Hitting the limit shows as replicas equal to `maxReplicaCount`. `ScalingActive=false` at zero repeats `keda_scaler_active` `0` |
| `kube_pod_labels` | A pod's labels, as `label_*` | `label_function_knative_dev_name="kafka-fn"`, `label_boson_dev_function="true"` | Not a measurement, only a way to find a function's pods, and gone at zero replicas. The backend selects a function's pods by the pod name instead ([section 6.1](README.md#61-attribution)) |
| `kube_pod_status_ready` | `1` per ready pod | `1` | `kube_deployment_status_replicas_ready` gives the same per function, with history, and stays at zero |
| `kube_horizontalpodautoscaler_status_target_metric` | The value per replica the HPA last read | `3` for `s0-kafka-demo-topic` | Gone at zero replicas. `keda_scaler_metrics_value` holds the same signal and stays |

## 12. DCGM exporter

DCGM exporter metrics that [section 2 of gpu.md](gpu.md#2-gpu-metrics-for-function-workloads) leaves out. Read from the exporter's `/metrics` with an idle Tesla T4 (dcgm-exporter v4.9.0, GPU Operator v26.7.3) [S19, E27].

| Metric | Meaning | Example (live) | Why not relevant |
|---|---|---|---|
| `DCGM_FI_DEV_DEC_UTIL_RATIO`, `DCGM_FI_DEV_ENC_UTIL_RATIO` | Video decoder and encoder utilization | `0` | Video transcoding only |
| `DCGM_FI_DEV_FB_FREE_BYTES` | Free GPU memory | 14.6 GiB | Capacity minus used and reserved |
| `DCGM_FI_DEV_FB_RESERVED_BYTES` | GPU memory reserved by the driver | 447 MiB | Not used by the function |
| `DCGM_FI_DEV_SM_CLOCK_HERTZ`, `DCGM_FI_DEV_MEMORY_CLOCK_HERTZ` | Clock frequencies | 300 MHz, 405 MHz | Hardware tuning |
| `DCGM_FI_DEV_PCIE_REPLAY_TOTAL` | PCIe retries | `0` | Hardware health |
| `DCGM_FI_DEV_VGPU_LICENSE_STATUS` | vGPU license state | `0` | vGPU only |
| `DCGM_FI_PROF_GR_ENGINE_UTIL_RATIO` | Share of time the graphics engine is active | `0` | Overlaps `DCGM_FI_DEV_GPU_UTIL_RATIO` |
| `DCGM_FI_PROF_DRAM_UTIL_RATIO` | Share of cycles the memory interface is active | `0.000001` | Overlaps `DCGM_FI_DEV_MEMORY_UTIL_RATIO` |
| `DCGM_FI_PROF_PCIE_RX_BYTES`, `DCGM_FI_PROF_PCIE_TX_BYTES` | PCIe traffic rate | 48587, 52734 | Hardware level, not tied to a function's work |
