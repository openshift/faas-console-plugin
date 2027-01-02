# SRVOCF-1169: GPU workloads

Companion to the [main research doc](README.md): KEDA's offering for GPU workloads, the GPU metrics available for functions, and the gaps. Source numbers refer to [sources.md](sources.md), evidence to [evidence/](evidence/README.md).

Every live result comes from one GPU cluster, built with [assets/gpu-cluster/](assets/gpu-cluster/README.md) [S19, E27]:

| Component | Version |
|---|---|
| OpenShift | v4.22.25, one worker `g4dn.xlarge` with one NVIDIA Tesla T4 |
| GPU stack | NFD Operator v4.22, NVIDIA GPU Operator v26.7.3 (`gpu-operator-certified`), driver v595.91.07 |
| DCGM exporter | v4.9.0 with DCGM v4.7.0 (image tag `4.7.0-4.9.0`), deployed by the GPU Operator |
| CMA | v2.20.2-3 (KEDA v2.20.2) |
| Function | `gpu-demo/gpu-fn`: a plain Deployment with func's labels and one GPU, kept busy by `dcgmproftester13`. func v0.51.0 cannot request a GPU ([gap 1](#4-gaps)) |

## 1. Scalers and signals

A trigger is the scaling rule in a ScaledObject, its signal the number it reads: requests per second for http-fn, Kafka lag for kafka-fn. For GPU workloads the signal can also come from the GPU or from the inference server running on it.

KEDA scales a function on a GPU like any other workload: each replica is a pod that requests its own GPU. What KEDA v2.20 lacks is a GPU scaler [S54]; the upstream proposal for one is still open [S55]. The only trigger CMA documents that can read GPU data is the Prometheus trigger [S24]: KEDA runs a PromQL query every polling interval and scales on the result. Tested live, after the fix for [gap 2](#4-gaps):

```yaml
triggers:
- type: prometheus
  metadata:
    serverAddress: https://thanos-querier.openshift-monitoring.svc.cluster.local:9092
    namespace: gpu-demo
    query: sum(DCGM_FI_DEV_GPU_UTIL_RATIO{pod=~"gpu-fn-[^-]+-[^-]+"})
    threshold: '0.5'
    authModes: bearer
  authenticationRef: {name: keda-trigger-auth-prometheus}
```

With gpu-fn's GPU fully busy, this trigger read `1` [S19, E27].

### 1.1 Triggers used for GPU workloads

The signals that documentation of other projects uses in its KEDA examples for GPU workloads:

| Signal | Trigger | Example in |
|---|---|---|
| Requests in progress at the inference server, `vllm:num_requests_running` | Prometheus | KServe docs [S63] |
| Time to first token of the inference server, p95 of `vllm:time_to_first_token_seconds` | Prometheus | Open Data Hub design proposal (draft) for Red Hat OpenShift AI [S64] |
| GPU utilization from DCGM | Prometheus | Red Hat's CMA docs [S24], Microsoft's AKS docs [S65] |

func creates only `http` and `kafka` triggers [S17]. An inference function deployed with func's `http` trigger scales on requests per second, like http-fn. The signals above need a `prometheus` trigger ([gap 3](#4-gaps)).

## 2. GPU metrics for function workloads

NVIDIA Data Center GPU Manager (DCGM) reads the state of NVIDIA data center GPUs [S60]. The DCGM exporter publishes it as Prometheus metrics. The GPU Operator runs it on every GPU node, and platform Prometheus collects it once the operator's namespace carries `openshift.io/cluster-monitoring=true` [S59]. It emits 20 metrics. Shares are ratios from 0 to 1: `DCGM_FI_PROF_TENSOR_UTIL_RATIO 0.88` means the tensor cores were active in 88 % of the cycles [S19, E27]. With [gaps 1 and 2](#4-gaps) closed, the metrics below are available per function while its pod holds a GPU. The ones about a function's work, live under load:

| Metric | Meaning | Example (live) | At zero | Why relevant |
|---|---|---|---|---|
| `DCGM_FI_DEV_GPU_UTIL_RATIO` | Share of time the GPU was busy | `1` | kept, without the function's pod labels | How busy the function keeps its GPU |
| `DCGM_FI_PROF_TENSOR_UTIL_RATIO` | Share of cycles the tensor cores were active | `0.88` | kept, without the function's pod labels | Whether AI work actually uses the tensor cores |
| `DCGM_FI_DEV_FB_USED_BYTES` | GPU memory in use. `DCGM_FI_DEV_FB_CAPACITY_BYTES` is the total | 501 MiB of 15 GiB | kept, without the function's pod labels | How much GPU memory a function needs, against the total |
| `DCGM_FI_DEV_MEMORY_UTIL_RATIO` | Share of time GPU memory was read or written | `0` (idle) | kept, without the function's pod labels | Shows memory-bound work |
| `DCGM_FI_DEV_BOARD_POWER_WATTS` | Power draw | 67.7 W | kept, without the function's pod labels | Power use per function |
| `DCGM_FI_DEV_GPU_ENERGY_JOULES_TOTAL` | Energy since the driver loaded, a counter | 23422 J | kept, without the function's pod labels | Energy over time, a cost signal |
| `DCGM_FI_DEV_GPU_TEMP_CELSIUS` | GPU temperature | 28 °C (idle) | kept, without the function's pod labels | Overheating slows the GPU down |
| `kube_pod_container_resource_limits{resource="nvidia_com_gpu"}` | GPUs allocated to a pod, from kube-state-metrics | `1` per gpu-fn pod | gone | Whether a function holds a GPU, also while Pending |

The other DCGM metrics are in [irrelevant-metrics.md](irrelevant-metrics.md#12-dcgm-exporter).

## 3. Attribution

The same problem as with KEDA and interceptor series ([section 6.1 of the main research doc](README.md#61-attribution)): the exporter labels a GPU's series with the `namespace`, `pod` and `container` of the pod holding it, but the scrape renames them to `exported_*` and sets `namespace="nvidia-gpu-operator"`, so the tenancy port hides them from the function's users. With `honorLabels: true` on the exporter's ServiceMonitor, set in the ClusterPolicy, the series keep the function's labels [S61][S19, E27]:

```
GET https://thanos-querier.openshift-monitoring.svc:9092/api/v1/query?namespace=gpu-demo&query=sum(DCGM_FI_DEV_GPU_UTIL_RATIO{pod=~"gpu-fn-[^-]+-[^-]+"})
{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1797951799.019,"1"]}]}}
```

## 4. Gaps

Blocking: a GPU function or its telemetry does not work until the gap is fixed.

| # | Gap | Impact | Fix | Owner |
|---|---|---|---|---|
| 1 | func v0.51.0 cannot request a GPU [S17] | GPU functions cannot be deployed with func | Allow `nvidia.com/gpu` in func.yaml's resource limits | func |
| 2 | The DCGM exporter's ServiceMonitor has no `honorLabels` by default [S61] | Function users see no GPU metrics | `honorLabels: true` in the ClusterPolicy, verified live [S19, E27] | Cluster admin |

Non-blocking: docs, limitations with a workaround, or nice-to-have.

| # | Gap | Impact | Fix | Owner |
|---|---|---|---|---|
| 3 | func creates no `prometheus` trigger [S17] | A func GPU function cannot scale on the inference-server or GPU signals of section 1.1 | Add the trigger type, with `ignoreNullValues: "false"`: by default KEDA treats a query without data as `0`, so a broken query looks like no load [S58] | func |
| 4 | Red Hat's CMA v2.20.2 GPU example queries the legacy name `DCGM_FI_DEV_GPU_UTIL` on the tenancy port [S24][S60] | It returns nothing on OCP v4.22.25 with GPU Operator v26.7.3, and KEDA silently scales on `0` [S19, E27] | Use `DCGM_FI_DEV_GPU_UTIL_RATIO` and mention gap 2 | CMA team |
| 5 | No native GPU scaler in KEDA, and CMA does not document the `external` trigger [S54][S24] | The Prometheus trigger is the only supported route | None today | Upstream KEDA, CMA team |
