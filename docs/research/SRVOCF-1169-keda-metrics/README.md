# SRVOCF-1169: Validate KEDA telemetry sources and function-level filtering

- Jira: https://redhat.atlassian.net/browse/SRVOCF-1169

## Contents

- [1. TL;DR](#1-tldr)
- [2. Recommendations](#2-recommendations)
- [3. Test setup](#3-test-setup)
  - [3.1 Cluster and versions](#31-cluster-and-versions)
  - [3.2 Sample functions](#32-sample-functions)
  - [3.3 Setting up the cluster](#33-setting-up-the-cluster)
  - [3.4 Live-testing commands](#34-live-testing-commands)
  - [3.5 Environment quirks](#35-environment-quirks)
- [4. Background](#4-background)
  - [4.1 Components](#41-components)
  - [4.2 Kafka and HTTP triggers compared](#42-kafka-and-http-triggers-compared)
  - [4.3 A Kafka signal, end to end](#43-a-kafka-signal-end-to-end)
  - [4.4 An HTTP signal, end to end](#44-an-http-signal-end-to-end)
  - [4.5 Ways to read the data](#45-ways-to-read-the-data)
- [5. Metric inventory](#5-metric-inventory)
  - [5.1 Components with metrics about functions](#51-components-with-metrics-about-functions)
  - [5.2 keda-operator](#52-keda-operator)
  - [5.3 HTTP add-on interceptor](#53-http-add-on-interceptor)
  - [5.4 Platform series about functions](#54-platform-series-about-functions)
  - [5.5 Kubernetes events](#55-kubernetes-events)
  - [5.6 Red Hat docs, live cluster and upstream docs compared](#56-red-hat-docs-live-cluster-and-upstream-docs-compared)
- [6. Filtering to functions](#6-filtering-to-functions)
  - [6.1 Attribution](#61-attribution)
  - [6.2 Function view](#62-function-view)
  - [6.3 Functions overview](#63-functions-overview)
- [7. Gaps and required changes](#7-gaps-and-required-changes)
- [8. GPU workloads](#8-gpu-workloads)
- [9. Companion docs](#9-companion-docs)

## 1. TL;DR

The spike's questions, answered with live evidence. _Reading this section and the sections it links to is enough_; everything else is optional background.

1. **What telemetry exists for functions, and where does it come from?** keda-operator reports each function's scaling signal, scaling errors and pause state. The HTTP add-on interceptor reports requests, status codes and latency per HTTP function. kube-state-metrics and the kubelet report replicas, restarts, CPU and memory ([section 5](#5-metric-inventory)). Kafka functions get no message metrics, only their lag, because nothing in the message path counts messages ([section 4.2](#42-kafka-and-http-triggers-compared)). Platform Prometheus collects all of it after one setup step ([section 3.3](#33-setting-up-the-cluster)), and the plugin backend reads it through thanos-querier with the user's token ([recommendation 2](#2-recommendations)).
2. **What telemetry is missing but needed?** The metrics only the function itself can report: for all functions the metrics of the libraries they use, such as database connections or outbound HTTP calls, and for Kafka functions messages processed, errors and duration. They need a `/metrics` endpoint in func's runtimes and in the `kafka-runtime` sidecar ([recommendation 1](#2-recommendations), [gap 3](#7-gaps-and-required-changes)).
3. **Can it be attributed to functions, to a function and to a namespace?** Yes, by the function's name in each series ([section 6.1](#61-attribution)). To read KEDA and interceptor series with the user's token, [gap 2](#7-gaps-and-required-changes) must be closed first.

| Acceptance criterion | Answer | Section |
|---|---|---|
| A metric inventory table for KEDA: metric name, producing component, collection setup, query access | 5 keda-operator, 3 interceptor and 5 platform metrics relevant for functions, with their component and collection; the read paths and who may use them | [5](#5-metric-inventory), [4.5](#45-ways-to-read-the-data) |
| HTTP vs Kafka differences and scale-to-zero behavior | HTTP needs the add-on and gets request metrics, Kafka is built in and gets only its lag. At zero replicas pod series disappear, KEDA and Deployment series stay | [4.3](#43-a-kafka-signal-end-to-end), [4.4](#44-an-http-signal-end-to-end), [4.2](#42-kafka-and-http-triggers-compared), "At zero" columns in [5](#5-metric-inventory) |
| KEDA's offering for GPU workloads: scalers and signals, GPU metrics for functions, limitations as gaps | No GPU scaler; the Prometheus trigger on DCGM metrics is the only supported route. func cannot request a GPU yet. Tested on a cluster with a GPU node | [gpu.md](gpu.md) |
| Filtering validated on all three levels with PoC queries against sample workloads | Selected function: the function view. Functions overview with all projects selected (the whole cluster for a cluster admin) or one project: the overview | [6.2](#62-function-view), [6.3](#63-functions-overview) |
| Missing labels, attribution limitations, and deployment or runtime changes documented as gaps | 5 blocking and 5 non-blocking gaps, plus 2 blocking GPU gaps | [7](#7-gaps-and-required-changes), [GPU gaps](gpu.md#4-gaps) |
| Findings written up as a research doc in `docs/research/` | This doc and its companion docs | [9](#9-companion-docs) |

## 2. Recommendations

How the plugin backend should read function telemetry. The backend serves metrics to the frontend through its own API, acts with the caller's OpenShift token, and shows every user the functions in the namespaces they can access, in a functions overview narrowed by the project filter and in a function view [S35]. A few implementation tips are in [implementation.md](implementation.md).

1. **Function metrics: a `/metrics` endpoint in func's function runtimes and in the `kafka-runtime` sidecar**
   - Gives us, for all functions, the metrics of the libraries a function uses, for example how many database connections are in use and how long requests wait for one, or the errors and latency of outbound HTTP calls. These are the metrics users most want to add and see in a dashboard, because they explain why a function is slow or failing [S42][S43].
   - Gives us, for Kafka functions, what no source offers today: messages processed, handler errors and duration, failed deliveries and retries. Today the `kafka-runtime` sidecar only serves health checks [S19, E8g]. HTTP functions already get requests, errors and duration from the interceptor.
   - To be implemented in func, on or off by default (to be decided).
   - Important: collecting them needs user-workload monitoring, which a cluster admin enables.
2. **Metrics: query Prometheus through thanos-querier's tenancy port (9092), with the caller's token**
   - Gives us history for charts and one query language for all series, for example `keda_scaler_metrics_value` and `keda_scaler_active` (KEDA), `interceptor_request_count_total` and `interceptor_request_duration_seconds` (interceptor), `kube_deployment_spec_replicas` and `kube_pod_container_status_restarts_total` (kube-state-metrics), `container_cpu_usage_seconds_total` and `container_memory_working_set_bytes` (kubelet), and the function metrics of recommendation 1 [S30][S19, E10].
3. **Activity: read Kubernetes events live, with the caller's token**
   - Gives us every scale step and every scaler failure with its reason. Prometheus misses short changes and has no error text: a burst from 0 to 3 replicas and back within 45 s left one sample with value 1 [S19, E16].
   - Important: events are kept for 3 hours [S32]. Longer history needs a logging stack, covered by the separate spike [SRVOCF-1175](https://redhat.atlassian.net/browse/SRVOCF-1175) [S37].
4. **Attribution: the function's namespace in the `namespace` label of KEDA and interceptor series (option A)**
   - Gives us the function's KEDA and interceptor series for users of its namespace. Today they carry `namespace="openshift-keda"`, so the tenancy port hides them.
   - Needs a CMA change, because CMA resets changes to its ServiceMonitors and has no setting for this [S19, E10, E26] ([gap 2](#7-gaps-and-required-changes)).
   - Important: the fallback (option B) works today, but the backend then holds a cluster-wide credential [S35]. Details in [section 6](#6-filtering-to-functions).
5. **Kafka lag: func sets `allowIdleConsumers: true` with `maxReplicaCount` no higher than the partition count**
   - Gives us the real backlog of a Kafka function as a KEDA series, covered by recommendation 4, without the Kafka Exporter.
   - KEDA then reports the real lag instead of a value capped at partitions x `lagThreshold` [S19, E14, E17]. func v0.51.0 cannot set it yet ([gap 4](#7-gaps-and-required-changes)).
   - Important: the Kafka Exporter also has the real lag, but its series carry Kafka's namespace, which cannot be relabeled [S19, E15]. Details in [section 4.3](#43-a-kafka-signal-end-to-end).

Needed on the cluster:

- CMA with the HTTP add-on enabled (`spec.httpAddon.enabled: true`) [S24].
- After an `oc` install, the label `openshift.io/cluster-monitoring=true` on `openshift-keda`. With any install, a ServiceMonitor for the interceptor ([section 3.5](#35-environment-quirks)).
- User-workload monitoring for metrics endpoints in user namespaces: the function metrics of recommendation 1, and the Kafka Exporter if it is used. KEDA's and the interceptor's metrics do not need it ([section 4.5](#45-ways-to-read-the-data)).

## 3. Test setup

Every live result in this document comes from the setup below. It can be rebuilt on an empty cluster in about 8 minutes with the scripts in [assets/cluster-setup/](assets/cluster-setup/). The raw outputs are in [evidence/](evidence/README.md) [S19].

### 3.1 Cluster and versions

| Component | Version | Notes |
|---|---|---|
| OpenShift | v4.22.25 (Kubernetes v1.35.10), ROSA | Dev cluster, cluster-admin access, lives about 8 hours [S19] |
| Custom Metrics Autoscaler Operator (CMA) | v2.20.2-2 | Red Hat build of upstream KEDA v2.20.2 (`keda_build_info{version="2.20.2"}`), installed from the `stable` channel of `redhat-operators` into `openshift-keda` [S1][S19]. Upstream KEDA is at v2.21.2, released 2026-12-16 [S2] |
| KEDA HTTP add-on | v0.15.0 | Shipped with CMA, off by default, enabled in the KedaController (the custom resource that configures CMA's components) [S20][S24] |
| Streams for Apache Kafka | v3.2.2-10 (Kafka v4.2.0) | Single-broker KRaft cluster `demo-cluster` in `faas-kafka`, topic `demo-topic` with 3 partitions [S22][S19] |
| func CLI | v0.51.0 | KEDA deployer (`--deployer keda`), host builder [S18] |
| OpenShift monitoring | built into OCP v4.22.25 | Platform Prometheus and thanos-querier. User-workload monitoring is off by default (no `cluster-monitoring-config` ConfigMap) and enabled by step 5 [S19] |

Also pre-installed on the cluster, not used here: OpenShift Serverless v1.37.4 (Knative Serving) and the Serverless Functions operator v2.0.1 (Technology Preview) with its console plugin.

### 3.2 Sample functions

Two Go functions, one per trigger type, each in its own namespace so that namespace filtering can be shown. Sources are in [assets/functions/](assets/functions/).

| | kafka-fn | http-fn |
|---|---|---|
| Namespace | `faas-demo` | `faas-demo-2` |
| Trigger | Kafka: topic `demo-topic`, consumer group `kafka-fn` | HTTP, through the HTTP add-on's interceptor |
| Scaling settings in `func.yaml` | min 0, max 5, `lagThreshold: 5`, `activationLagThreshold: 1`, `pollingInterval: 10`, `cooldownPeriod: 30` | min 0, max 3, `targetValue: 5` (func turns it into a request-rate target of 5 requests/s over a 1-minute window [S13]) |
| Created by func | Deployment `kafka-fn` with containers `user-container` and `kafka-runtime`, ScaledObject `kafka-fn-kafka` [S13][S14] | Deployment and Service `http-fn`, HTTPScaledObject `http-fn`, Service `http-fn-interceptor-bridge`, ScaledObject `http-fn` with an `external-push` trigger [S13][S23] |
| Created by KEDA | HPA `keda-hpa-kafka-fn-kafka` | HPA `keda-hpa-http-fn` |
| How it is invoked | The `kafka-runtime` sidecar consumes the topic and posts each message to the user container as a CloudEvent (`invoke: cloudevent` [S17]) | Requests to the bridge Service, an ExternalName for the interceptor in `openshift-keda`, are counted by the interceptor and forwarded to `http-fn` |

The objects in the table, in short ([section 4](#4-background) explains them with examples):

- **ScaledObject**: KEDA resource that binds a Deployment to one or more triggers (Kafka lag, HTTP requests, ...). KEDA scales between 0 and 1 replica itself.
- **HPA** (HorizontalPodAutoscaler): standard Kubernetes autoscaler that KEDA creates for every ScaledObject. It scales between 1 and the maximum, using the values KEDA reports.
- **HTTPScaledObject**: HTTP add-on resource that routes a host name to a Service and makes the add-on create the ScaledObject.
- **Interceptor**: HTTP add-on proxy that every request to an HTTP-scaled function passes through. It counts requests and holds them during a cold start.

### 3.3 Setting up the cluster

Prerequisites: `oc` logged in as cluster-admin, func v0.51.0, a Go toolchain (the host builder compiles locally) and jq. One command sets everything up in about 8 minutes and stops at the first failure [S19, E29]:

```sh
docs/research/SRVOCF-1169-keda-metrics/assets/cluster-setup/setup.sh
```

It runs six step scripts, listed in its header for running them one by one:

1. Installs CMA in `openshift-keda` with its KedaController [S21].
2. Enables the HTTP add-on [S24].
3. Labels `openshift-keda` for OpenShift monitoring and adds a ServiceMonitor for the interceptor ([section 3.5](#35-environment-quirks)).
4. Installs Streams for Apache Kafka, a Kafka cluster and the topic `demo-topic` [S22].
5. Enables user-workload monitoring and the Kafka Exporter, which reports the real Kafka lag.
6. Builds and deploys kafka-fn and http-fn with func.

Check that it worked, from the research directory:

```sh
./assets/cluster-setup/query-prom.sh 'up{namespace="openshift-keda"}'   # 4 targets, all with value 1
oc get scaledobject,httpscaledobject -A                    # kafka-fn-kafka and http-fn READY True
```

Output, shortened (`...` marks removed labels and columns) [S19, E28]:

```
1  __name__=up,container=interceptor,endpoint=metrics,...,namespace=openshift-keda,...
1  __name__=up,container=keda-admission-webhooks,endpoint=metrics,...,namespace=openshift-keda,...
1  __name__=up,container=keda-metrics-apiserver,endpoint=metrics,...,namespace=openshift-keda,...
1  __name__=up,container=keda-operator,endpoint=metrics,...,namespace=openshift-keda,...
(4 series)

NAMESPACE        NAME                                                 ... MIN   MAX   READY   TRIGGERS
faas-demo-2      scaledobject.keda.sh/http-fn                         ... 0     3     True    external-push
faas-demo        scaledobject.keda.sh/kafka-fn-kafka                  ... 0     5     True    kafka
openshift-keda   scaledobject.keda.sh/keda-add-ons-http-interceptor   ... 1     50    True    external
```

The third ScaledObject belongs to the HTTP add-on itself: it scales the interceptor.

### 3.4 Live-testing commands

| Purpose | Command |
|---|---|
| Produce N Kafka messages, spread over all partitions | `./assets/cluster-setup/make-kafka-traffic.sh 300` |
| Send N HTTP requests through the interceptor (the first one after scale-to-zero is a cold start) | `./assets/cluster-setup/make-http-traffic.sh 10` |
| Watch scaling | `oc get pods -n faas-demo -w` and `oc get events -n faas-demo --field-selector involvedObject.kind=ScaledObject` |
| Run a PromQL query against thanos-querier (the cluster's central query endpoint for all monitoring data) | `./assets/cluster-setup/query-prom.sh '<promql>'` |
| Read a CMA component's raw metrics, without Prometheus | `oc get --raw /api/v1/namespaces/openshift-keda/services/http:keda-operator:8080/proxy/metrics` |
| Read the value a ScaledObject currently reports to its HPA (external metrics API) | `oc get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/faas-demo/s0-kafka-demo-topic?labelSelector=scaledobject.keda.sh%2Fname%3Dkafka-fn-kafka"` |
| Show Kafka consumer group offsets and lag | `oc exec -n faas-kafka demo-cluster-broker-0 -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group kafka-fn` |

Example: three requests to http-fn while it was at zero replicas. The first one waited for the cold start [S19, E28]:

```
$ ./assets/cluster-setup/make-http-traffic.sh 3
200 2.258014s
200 0.002815s
200 0.002802s
```

### 3.5 Environment quirks

- **Short-lived clusters.** Dev clusters live about 8 hours. The evidence was captured in one session and saved to [evidence/](evidence/README.md) right away. Re-checks start with a redeploy (section 3.3).
- **CMA metrics after an `oc` install.** Platform Prometheus ignores `openshift-keda` until it has the label `openshift.io/cluster-monitoring=true` (step 3). CMA then creates the permissions Prometheus needs [S40]. A console install sets the label by itself [S39]. Red Hat's docs do not mention the label ([gap 6](#7-gaps-and-required-changes)). The interceptor always needs the ServiceMonitor from step 3 ([gap 1](#7-gaps-and-required-changes)).
- **Copied CSVs.** Operators installed for all namespaces show up as copied CSVs in every namespace, including `openshift-keda`. Scripts must pick their CSV by name, which `install-cma.sh` does.
- **Registry route and pull secret.** func pushes images through the internal registry's external route. The pods then pull from the same route and need an image pull secret (`registry-route-creds`) in each namespace. `deploy-functions.sh` sets up both.
- **func.yaml changes on deploy.** `func deploy` writes the current cluster's registry route and image digest back into `func.yaml`.
- **kafka-fn needs a CloudEvents handler.** With `invoke: cloudevent` the default Go HTTP template crashed (seen in the first research phase). kafka-fn's `function.go` uses a CloudEvents handler (`Handle(ctx, event.Event)`) instead.
- **Spread Kafka messages over all partitions.** KEDA keeps one replica for every partition that has no committed offset yet, so a burst into a single partition leaves kafka-fn stuck at one replica. `make-kafka-traffic.sh` uses round-robin partitioning. The KEDA setting `scaleToZeroOnInvalidOffset: true` would count such partitions as lag 0, but func v0.51.0 cannot set it yet [S26][S19, E8f] ([gap 4](#7-gaps-and-required-changes)).
- **No port-forward needed.** `oc get --raw .../proxy/...` reads any Service or pod endpoint through the API server, and `query-prom.sh` runs its query inside the thanos-querier pod with `oc exec`. Both worked more reliably here than `oc port-forward`.
- **Read-only home directory.** `deploy-functions.sh` keeps registry credentials and Go caches under `/tmp/srvocf`. This only matters in sandboxed environments.

## 4. Background

This section explains, with the two sample functions from [section 3](#3-test-setup), where the numbers come from and how they can be read. The later sections build on it. Terms are explained at first use and collected in the [glossary](glossary.md).

### 4.1 Components

Two paths run side by side. The **scaling path** moves replicas. The **monitoring path** stores what happened, so that dashboards can show it.

Scaling path:

```mermaid
flowchart LR
  kafka["Kafka topic<br/>demo-topic"] -- lag --> op["keda-operator"]
  ic["interceptor"] -- request counts --> sc["HTTP add-on scaler"]
  sc -- push --> op
  op -- "scales 0 to 1<br/>and 1 to 0" --> deps["Deployments<br/>kafka-fn, http-fn"]
  op -- gRPC --> ad["keda-metrics-apiserver"]
  ad -- external metrics API --> hpa["HPA"]
  hpa -- "scales 1 to N" --> deps
```

Monitoring path:

```mermaid
flowchart LR
  keda["keda-operator, interceptor<br/>/metrics in openshift-keda"] -- scrape --> prom["platform Prometheus"]
  plat["kube-state-metrics, kubelet"] -- scrape --> prom
  user["/metrics in user namespaces<br/>e.g. Kafka Exporter"] -- scrape --> uwm["user-workload Prometheus<br/>(optional)"]
  prom --> tq["thanos-querier"]
  uwm --> tq
  tq -- PromQL --> readers["console, plugin backend"]
  ms["metrics-server"] --> core["core metrics API"]
  ev["keda-operator, HPA"] --> events["Kubernetes events"]
```

| Component | Namespace | What it does | What it offers to read |
|---|---|---|---|
| keda-operator | `openshift-keda` | Watches ScaledObjects. Asks each trigger's **scaler** for its current value every `pollingInterval` (the **scale loop**). Scales a workload between 0 and 1 replica itself and creates an HPA for 1 to N [S25] | `keda_*` metrics on port 8080, Kubernetes events [S3][S5] |
| keda-metrics-apiserver (the **metrics adapter**) | `openshift-keda` | Serves the **external metrics API** that the HPA reads. Each request is forwarded to keda-operator over gRPC [S25][S4] | The external metrics API. Its own `/metrics` only describe the adapter itself |
| keda-admission | `openshift-keda` | Admission webhook that validates ScaledObjects when they are created or changed [S3] | Webhook metrics ([section 5](#5-metric-inventory)) |
| HTTP add-on interceptor | `openshift-keda` | Proxy that every request to an HTTP-scaled function passes through. Counts requests per route and holds them while the function starts [S33] | `interceptor_*` metrics on port 2223, current counts on its admin endpoint `/queue` (port 9090) |
| HTTP add-on scaler | `openshift-keda` | Reads the counts from every interceptor pod every 0.5 s, turns them into a request rate and pushes it to keda-operator [S33] | `scaler_pinger_*` metrics (no Service, not collected) |
| HTTP add-on operator | `openshift-keda` | Turns HTTPScaledObjects into interceptor routes and ScaledObjects | Only generic operator metrics |
| HPA controller | control plane | Every 15 s reads each HPA's metrics and computes the replica count [S28] | HPA status, as metrics through kube-state-metrics |
| kube-state-metrics | `openshift-monitoring` | Turns the state of Kubernetes objects into metrics [S29] | `kube_pod_labels`, `kube_deployment_*`, `kube_horizontalpodautoscaler_*` |
| kubelet (cAdvisor) | every node | Measures each container's resource usage [S29] | `container_cpu_usage_seconds_total`, `container_memory_working_set_bytes` |
| metrics-server | `openshift-monitoring` | Keeps the current CPU and memory usage of pods and nodes [S29] | The **core metrics API** (`metrics.k8s.io`) |
| platform Prometheus (`prometheus-k8s`) | `openshift-monitoring` | Collects ("scrapes") metrics from targets described by ServiceMonitors in namespaces labeled `openshift.io/cluster-monitoring=true`, and keeps them for 15 days [S19, E13] | Stored series |
| thanos-querier | `openshift-monitoring` | The single query endpoint over all Prometheus instances of the cluster [S29][S30] | PromQL on port 9091 (whole cluster) and 9092 (one project at a time) |
| Cluster Monitoring Operator (**CMO**) | `openshift-monitoring` | Deploys and updates the whole platform monitoring stack above [S29] | |

The series from the monitoring stack's own targets (kubelet, kube-state-metrics, node-exporter and others) are called **platform series** in this document. They exist on every OpenShift cluster without any setup and carry the `namespace` of the object they describe. In the live cluster `container_*` came from `job="kubelet"` and `kube_*` from `job="kube-state-metrics"` [S19].

### 4.2 Kafka and HTTP triggers compared

| | Kafka (built into KEDA) | HTTP (add-on) |
|---|---|---|
| Extra components | none | interceptor, scaler and operator in `openshift-keda` |
| Setup | none | `spec.httpAddon.enabled: true`, plus a ServiceMonitor for the interceptor |
| Request path | Kafka, `kafka-runtime` sidecar, function | client, interceptor, function: one extra hop |
| At zero replicas | Messages wait in Kafka until a pod consumes them | The interceptor holds requests until a pod is ready (cold start 2.68 s in the tests) |
| Metrics per function | Only the scaling signal: lag and active state | Requests, status codes and duration from the interceptor |
| func trigger | `kafka` | `http` |

Sources: [S1][S24][S26], live [S19, E7, E8].

### 4.3 A Kafka signal, end to end

Kafka scaling works out of the box with CMA: the Kafka scaler is built into KEDA and documented by Red Hat for CMA [S1][S26]. What the cluster needs:

- CMA installed, with its KedaController ([section 3.3](#33-setting-up-the-cluster), step 1).
- A Kafka cluster the functions can reach, here Streams for Apache Kafka (step 4).
- A function deployed with func's `kafka` trigger, which creates the ScaledObject and the `kafka-runtime` sidecar that consumes the topic [S13][S14].

What happened when 3000 messages were sent to `demo-topic` while kafka-fn was at zero replicas [S19]. Kafka terms (topic, partition, offset, lag and others) are explained in the [glossary](glossary.md).

1. The producer wrote 3000 messages, spread over the 3 partitions. Nothing consumed them yet, so the consumer group `kafka-fn` had a **lag** (messages not yet processed) of about 3000.
2. keda-operator's scale loop checks the Kafka trigger every 10 s (`pollingInterval: 10`). It reads the lag of every partition from Kafka, adds them up and caps the total at partitions x `lagThreshold` = 3 x 5 = 15 [S26][S27]. Because the lag was above `activationLagThreshold: 1`, the trigger counted as **active**.
3. The ScaledObject was active but had zero replicas, so keda-operator scaled kafka-fn from 0 to 1 itself and recorded an event.
4. With one replica running, the HPA takes over. Every 15 s it asks the external metrics API for `s0-kafka-demo-topic`. keda-metrics-apiserver forwards the question to keda-operator, which answers with the current lag value. The HPA computes replicas = value / 5 (`lagThreshold` is the HPA's target per replica) [S25][S28].
5. The single pod consumed the backlog within seconds, so the lag fell to 0 and the trigger turned inactive. After `cooldownPeriod: 30` seconds without activity keda-operator scaled kafka-fn back to 0 and recorded another event [S9].
6. Meanwhile platform Prometheus scraped keda-operator's `/metrics` every 60 s and stored the trigger's value and active state as time series.

The timeline, read every 10 s: the replica count, and the value the external metrics API returned for the trigger (commands from [section 3.4](#34-live-testing-commands)) [S19, E6]:

```
11:05:21 kafka-fn replicas=0 value=0
11:05:33 kafka-fn replicas=0 value=15   <- burst arrived, lag capped at 15, trigger active
11:05:46 kafka-fn replicas=1 value=15   <- keda-operator scaled 0 -> 1
11:06:00 kafka-fn replicas=1 value=3    <- backlog almost consumed
...
```

The events of the same run:

```
$ oc get events -n faas-demo --field-selector involvedObject.kind=ScaledObject
Normal   KEDAScaleTargetActivated     scaledobject/kafka-fn-kafka   Scaled apps/v1.Deployment faas-demo/kafka-fn from 0 to 1, triggered by s0-kafka-demo-topic
Normal   KEDAScaleTargetDeactivated   scaledobject/kafka-fn-kafka   Deactivated apps/v1.Deployment faas-demo/kafka-fn from 1 to 0
```

What Prometheus stored is one series per trigger. A real sample from the burst, shortened:

```
keda_scaler_metrics_value{scaledObject="kafka-fn-kafka", exported_namespace="faas-demo", scaler="kafkaScaler",
  metric="s0-kafka-demo-topic", triggerIndex="0", type="scaledobject", namespace="openshift-keda", job="keda-operator", ...}  15
```

| Label | Meaning | Example |
|---|---|---|
| `scaledObject` | Name of the ScaledObject | `kafka-fn-kafka` (func names it `<function>-kafka`) |
| `exported_namespace` | Namespace of the ScaledObject. KEDA calls this label `namespace`, but the scrape adds its own `namespace` label (the namespace of the scraped pod), so Prometheus renames KEDA's to `exported_namespace` | `faas-demo` |
| `namespace` | Namespace of the scraped pod, here keda-operator | `openshift-keda` |
| `scaler` | Scaler type | `kafkaScaler`, `externalPushScaler` (HTTP) |
| `triggerIndex` | Position of the trigger in the ScaledObject's `spec.triggers` list, starting at 0. A ScaledObject can have several triggers; each gets its own series, and the HPA uses whichever demands the most replicas [S28] | `0` |
| `metric` | Name of the trigger's external metric: `s<triggerIndex>-` plus a scaler-specific name | `s0-kafka-demo-topic` |
| `type` | `scaledobject` or `scaledjob` | `scaledobject` |

The two series a functions dashboard uses most:

- **`keda_scaler_metrics_value`**: the number the trigger currently reports, which is the number the HPA scales on. Example:
  - kafka-fn, `15`: not the backlog. By default KEDA caps the value at partitions x `lagThreshold` = 3 x 5 = 15, just enough for one replica per partition [S26][S27]. During a burst of 20,000 messages it still reported 15 [S19, E14]. A dashboard needs the real lag, so [recommendation 5](#2-recommendations) makes KEDA report it.
- **`keda_scaler_active`**: `1` if the trigger asks for at least one replica, `0` if the function may go to zero. Example: right after deployment kafka-fn showed `keda_scaler_active 1` with value `3`, because its 3 partitions had no committed offsets yet and KEDA counts each as lag 1 (more than `activationLagThreshold: 1`). After all partitions had been consumed it showed `0`, and keda-operator scaled kafka-fn to zero [S19][S26].

Both series exist as long as the ScaledObject exists, also at zero replicas. Prometheus scrapes keda-operator only every 60 s, so a short burst can appear late or not at all, and value and active state of one scrape may come from different moments.

> **Note:** A Kafka function that stops processing shows up only as lag that does not go down. In the tests one message per burst could get stuck between the `kafka-runtime` sidecar and the function, blocking its partition, with no error metric and only warnings in the sidecar log ([BUG-1 in bugs.md](bugs.md#bug-1-kafka-function-stops-delivering-one-message-its-partition-stays-blocked)).

### 4.4 An HTTP signal, end to end

HTTP scaling needs the HTTP add-on: KEDA itself cannot count requests, so a proxy, the interceptor, has to sit in the request path. CMA ships the add-on, off by default, and Red Hat documents it since CMA v2.20.2 [S24]. What the cluster needs:

- CMA installed, with the HTTP add-on enabled (`spec.httpAddon.enabled: true` in the KedaController, [section 3.3](#33-setting-up-the-cluster), step 2).
- A ServiceMonitor for the interceptor, so its request metrics are collected (step 3).
- A function deployed with func's `http` trigger, which creates the HTTPScaledObject and the bridge Service through which requests reach the interceptor [S13][S23]. The HTTPScaledObject is deprecated in favor of InterceptorRoute ([gap 5](#7-gaps-and-required-changes)).

What happened when one request was sent to http-fn at zero replicas [S19]:

1. The client called `http-fn-interceptor-bridge.faas-demo-2.svc:8080`. That Service is an ExternalName pointing to the interceptor in `openshift-keda`. The interceptor matched the host name against the HTTPScaledObject `http-fn`, counted the request and, because http-fn had no ready pod, held it.
2. The HTTP add-on scaler fetched the counts from every interceptor pod's admin endpoint every 0.5 s. Live response, for illustration:

   ```
   $ oc get --raw "/api/v1/namespaces/openshift-keda/pods/http:<interceptor-pod>:9090/proxy/queue"
   {"faas-demo-2/http-fn":{"Concurrency":0,"RequestCount":20}}
   ```

3. The scaler turned the counts into a request rate over the 1-minute window func configured, rounded up, and streamed "active" to keda-operator every 200 ms through the ScaledObject's `external-push` trigger [S33]. `keda_scaler_metrics_value` for http-fn became `1`, `keda_scaler_active` `1`.
4. keda-operator scaled http-fn from 0 to 1 (`KEDAScaleTargetActivated ... triggered by s0-http-faas-demo-2_002Fhttp-fn`; `_002F` stands for the `/` in `faas-demo-2/http-fn`). As soon as the pod was ready, the interceptor forwarded the held request. The client got `200` after 2.68 s.
5. The interceptor recorded the request in its own metrics, which platform Prometheus scraped every 30 s:

   ```
   interceptor_request_count_total{route_name="http-fn", route_namespace="faas-demo-2", code="200", method="GET", namespace="openshift-keda", ...}  61
   ```

   `route_name` and `route_namespace` identify the function, `namespace` is again the scraped pod's namespace.
6. After 300 s without requests (the HTTPScaledObject's `scaledownPeriod`) the rate was 0, the trigger inactive, and keda-operator scaled http-fn back to 0.

The difference to Kafka: the interceptor sits in the request path, so it can count and time every request. Nothing like it sits between Kafka and kafka-fn ([section 4.2](#42-kafka-and-http-triggers-compared)).

### 4.5 Ways to read the data

| Read path | Served by | What it returns | History | Who may read it | Example |
|---|---|---|---|---|---|
| **Prometheus through thanos-querier** | thanos-querier | Every collected series: `keda_*`, `interceptor_*`, `kube_*`, `container_*` | 15 days | Port 9091: users with `cluster-monitoring-view`, whole cluster. Port 9092 (the **tenancy port**): users with `view` in a project, only series whose `namespace` label is that project [S30][S19, E10] | `./assets/cluster-setup/query-prom.sh 'keda_scaler_metrics_value'` |
| **External metrics API** | keda-metrics-apiserver | The current value of one ScaledObject trigger (the same number as `keda_scaler_metrics_value`) | none | The HPA controller and the `keda-external-metrics-reader` role. Not `view`, `edit` or `admin` [S19, E4, E10] | `oc get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/faas-demo/s0-kafka-demo-topic?labelSelector=scaledobject.keda.sh%2Fname%3Dkafka-fn-kafka"` |
| **Core metrics API** | metrics-server | Current CPU and memory per pod | none | `view` in the project [S19, E9, E10] | `oc adm top pods -n faas-demo` |
| **Kubernetes events** | API server | Scale events such as `KEDAScaleTargetActivated`, `KEDAScaleTargetDeactivated`, `KEDAScalerFailed` [S5] | 3 hours, the OpenShift default [S32] | `view` in the project | `oc get events -n faas-demo --field-selector involvedObject.kind=ScaledObject` |
| KEDA raw metrics stream | keda-operator (gRPC) | Raw scaler values as a stream, opt-in through the operator's `RAW_METRICS_GRPC_PROTOCOL` setting [S25] | none | Not covered by OpenShift user permissions; needs a client of keda-operator's internal gRPC service | not tested |

Questions the review raised about these paths:

- **Why are both Prometheus and the external metrics API offered?** They serve different readers. The external metrics API is the Kubernetes interface the HPA reads; it only knows "now". Prometheus is the monitoring store; it keeps history for charts. The HPA cannot query Prometheus, and dashboards need history, so KEDA feeds both with the same number [S25].
- **Should the metrics adapter be used instead of keda-operator?** No. The adapter has no data of its own: it answers the HPA's requests by asking keda-operator. Its `/metrics` describe the adapter (gRPC calls, API server statistics), not the functions.
- **What does the external metrics API being a "per-function, synchronous read path" mean for us?** It returns a current value for one function on request, without any monitoring setup. But normal users are not allowed to read it, and it has no history, so it cannot feed charts. It would only be a fallback for "current value" displays, after an admin grants an extra ClusterRole.
- **Where do CPU and memory come from?** Not from KEDA. For `cpu` and `memory` triggers the HPA reads the core metrics API, served by OpenShift's metrics-server [S25][S29]. For dashboards the same data is in Prometheus as `container_cpu_usage_seconds_total` and `container_memory_working_set_bytes` from the kubelet, with history.
- **Are events available through a unified KEDA API?** No. Events are only available through the Kubernetes API. The metrics adapter does not serve them, and Prometheus has no event series. OpenShift keeps them for 3 hours by default.
- **Is thanos-querier the central entry point?** Yes. It is the single query endpoint for every series in the cluster's Prometheus instances, and also for user-workload monitoring if that is enabled [S29]. The plugin backend should use it as well ([Recommendations](#2-recommendations)).
- **When is user-workload monitoring needed?** When the plugin shows metrics from an endpoint in a user namespace: the function's own `/metrics`, which func's runtimes do not offer yet [S41] ([recommendation 1](#2-recommendations)), or the Kafka Exporter in `faas-kafka` [S19, E15].

## 5. Metric inventory

The metrics of CMA v2.20.2-2 that say something about functions, read live from the components' `/metrics` endpoints [S19, E2, E11, E20] and compared with the upstream KEDA v2.20 docs [S3] and Red Hat's CMA docs [S1][S24]. The labels of the KEDA series are explained in [section 4.3](#43-a-kafka-signal-end-to-end).

### 5.1 Components with metrics about functions

| Component | Endpoint | Collected after setup step 3 | What its metrics are about |
|---|---|---|---|
| keda-operator | Service, port 8080 | yes | The scaling signal per trigger and scaling errors (section 5.2) |
| HTTP add-on interceptor | Service, port 2223 | yes, with the ServiceMonitor from step 3 | HTTP requests per function (section 5.3) |
| kube-state-metrics | `openshift-monitoring`, always collected | yes, no setup | Replicas and container restarts of every function (section 5.4) |
| kubelet (cAdvisor) | every node, always collected | yes, no setup | CPU and memory per function container (section 5.4) |

keda-operator also writes Kubernetes events (section 5.5).

Not relevant for functions, details in [irrelevant-metrics.md](irrelevant-metrics.md):

- **keda-metrics-apiserver:** its metrics only describe its own work; the scaling values it passes to the HPA come from keda-operator and are already in `keda_scaler_metrics_value`.
- **keda-admission:** counts ScaledObject validations. The webhook itself is needed, its metrics are not.
- **CMA operator:** generic operator metrics only, and not collected ([BUG-2](bugs.md#bug-2-cmas-podmonitor-for-its-own-operator-matches-no-pod)).
- **HTTP add-on scaler and operator:** the add-on's own health, not collected.
- **CloudEventSource** (forwarding KEDA's status events) and the **Prometheus trigger as an HTTP fallback**: no value for func functions.
- **Framework metrics** of all seven components (944 metric names, such as `go_*`, `process_*`, `controller_runtime_*`): the components' own health.
- **keda-operator metrics without function relevance**, such as `keda_scaler_detail_errors_total`, `keda_build_info`, and the metrics only Prometheus triggers produce, which func does not create.

### 5.2 keda-operator

| Metric | Meaning | Example (live) | At zero | Why relevant |
|---|---|---|---|---|
| `keda_scaler_metrics_value` | The value each trigger reports to the HPA | `15` for kafka-fn-kafka (capped lag), `1` for http-fn (requests per second) | kept, `0` | The scaling signal: the load a function scales on |
| `keda_scaler_active` | `1` if the trigger asks for at least one replica, else `0` | `1` for kafka-fn-kafka while lag is waiting, then `0` | kept, `0` | Shows whether a function is wanted or may sleep |
| `keda_scaled_object_errors_total` | Failed reads of any of the ScaledObject's triggers, counted in KEDA's scale loop | `15` for a ScaledObject whose Prometheus server does not exist (E11) | kept | Shows that scaling is broken, also at zero replicas |
| `keda_scaled_object_paused` | `1` if the ScaledObject is paused (annotation `autoscaling.keda.sh/paused`) | `0` | kept | Explains why a function does not scale |
| `keda_scaler_metrics_latency_seconds` | How long the last read of the trigger's value took | `0.002` s for kafka-fn-kafka | kept | A slow Kafka delays scaling |

What the errors mean for the plugin:

- `keda_scaled_object_errors_total` counts failures of the autoscaling, not of the function: KEDA could not read a trigger's source, for example because Kafka was unreachable. A function's own errors come only from [recommendation 1](#2-recommendations).
- Use `keda_scaled_object_errors_total` (its increase) as the "scaling is broken" signal in the function view. It counts at zero replicas too [S19, E11].
- Take the reason from the `KEDAScalerFailed` event (section 5.5). It is also the only signal when a scaler cannot even be created, for example because of a wrong Kafka address: the counter does not count that.

### 5.3 HTTP add-on interceptor

CMA v2.20.2-2 ships HTTP add-on v0.15.0 [S19, E1]. Its interceptor exposes three metrics per function, labeled `route_name` (the function) and `route_namespace` (its namespace) [S19, E2][S48]. Upstream v0.16.0 adds two metrics and a label that CMA v2.20.2-2 does not have [S49].

| Metric | Meaning | Example (live) | At zero | Why relevant |
|---|---|---|---|---|
| `interceptor_request_count_total` | Requests handled, also labeled `code` and `method` | `61` for http-fn, `code="200"` | kept | Request rate and error rate of an HTTP function |
| `interceptor_request_duration_seconds` | Histogram from request received to response written, including the wait for a cold start. Highest bucket 10 s | sum `2.70` s over 61 requests, almost all of it the one cold start (2.68 s at the client) [S19, E2, E7] | kept | Latency, for example p95 |
| `interceptor_request_concurrency` | Requests currently in the interceptor, including requests held during a cold start | `0` | kept, `0` | Current load of a function |
| `interceptor_cold_start_duration_seconds` | **Needs v0.16.** Histogram of the wait for a function scaled to zero, labeled `outcome` (`ready`, `timeout`, `cancelled`) | not available | | Cold-start time per function |
| `interceptor_cold_start_rejections_total` | **Needs v0.16.** Requests rejected while waiting for a cold start, once a configured limit of waiting requests is reached (unlimited by default) | not available | | Only with a limit configured |
| `cold_start` label | **Needs v0.16.** On request count and duration: whether the request waited for a cold start. v0.16 also raises the highest duration bucket to 300 s | not available | | Separates cold from warm latency |

> **Note:** On v0.15.0 a cold start longer than 10 s falls into the `+Inf` bucket, so its duration is lost ([gap 8](#7-gaps-and-required-changes)). CMA ships no ServiceMonitor for the interceptor ([gap 1](#7-gaps-and-required-changes)). Every series also carries the interceptor's `pod` label: with several interceptor replicas, queries must sum over them [S19, E5].

### 5.4 Platform series about functions

kube-state-metrics and the kubelet ([section 4.1](#41-components)) produce series about every workload, functions included. They need no setup. At zero replicas the pod and container series disappear, while the Deployment series stay. The disappeared series keep their history: with kafka-fn at zero, a range query (`max_over_time(...[30m])`) still returned the restarts and memory of its gone pods [S19, E22].

| Metric | Meaning | Example (live) | At zero | Why relevant |
|---|---|---|---|---|
| `kube_deployment_spec_replicas` | Replicas the Deployment should have, set by KEDA (0 or 1) or the HPA (1 to N) | `1` | kept, `0` | The replica count over time; no KEDA series has it |
| `kube_deployment_status_replicas_ready` | Ready replicas | `1` | kept, `0` | Pods that actually work. Belongs in one chart with `spec_replicas`: a gap between the two lines means pods do not come up, for example 3 wanted and 0 ready [S19, E22] |
| `kube_pod_container_status_restarts_total` | Restarts per container. The reason of the last one is in `kube_pod_container_status_last_terminated_reason` | `4` for `user-container` with reason `OOMKilled` (memory limit set too low on purpose), `0` for `kafka-runtime` [S19, E22] | gone | Shows a crashing function |
| `container_cpu_usage_seconds_total` | CPU seconds used per container, read with `rate()` | `0.00067` cores for `kafka-runtime`, `0.00005` for `user-container` | gone once the `rate()` window no longer reaches a running pod | CPU per function, sidecar included |
| `container_memory_working_set_bytes` | Memory in use per container | 8 MiB for `kafka-runtime`, 7 MiB for `user-container` | gone | Memory per function |

### 5.5 Kubernetes events

KEDA writes Kubernetes events on the ScaledObject. The ones that matter for functions [S5]:

| Event | Type | Meaning | Example (live) |
|---|---|---|---|
| `KEDAScaleTargetActivated` | Normal | Scaled from 0 to 1, with the triggering metric | `Scaled apps/v1.Deployment faas-demo/kafka-fn from 0 to 1, triggered by s0-kafka-demo-topic` |
| `KEDAScaleTargetDeactivated` | Normal | Scaled to 0 | `Deactivated apps/v1.Deployment faas-demo/kafka-fn from 3 to 0` |
| `KEDAScalerFailed` | Warning | A scaler could not be created or could not read its source, with the reason | `error creating kafka client: ... lookup does-not-exist.faas-kafka.svc ... no such host` (E11) |
| `ScaledObjectReady`, `KEDAScalersStarted` | Normal | The ScaledObject was accepted and its scalers run | `ScaledObject is ready for scaling`, `Scaler kafka is built` |
| `KEDAScaleTargetActivationFailed`, `KEDAScaleTargetDeactivationFailed` | Warning | KEDA could not scale to 1 or to 0 | not seen |
| `ScaledObjectPaused`, `ScaledObjectUnpaused`, `ScaledObjectFallbackActivated`, `ScaledObjectFallbackDeactivated` | Normal | Pausing and fallback | not seen |

They are read through the Kubernetes API only, not through the metrics adapter ([recommendation 3](#2-recommendations)).

### 5.6 Red Hat docs, live cluster and upstream docs compared

Red Hat's metrics page lists the same names in the published OCP v4.22 docs and in the unpublished CMA v2.20.2 docs [S1][S24][S44]. Most of them are not exposed, because CMA uses the upstream names ([gap 7](#7-gaps-and-required-changes)). Dashboards must use the names in the "Live" column:

| Red Hat docs | Live on CMA v2.20.2-2 | Upstream KEDA v2.20 docs [S3] | Relevant for functions |
|---|---|---|---|
| `keda_scaler_activity` | `keda_scaler_active` | `keda_scaler_active` | yes |
| `keda_scaler_metrics_value` | `keda_scaler_metrics_value` | `keda_scaler_metrics_value` | yes |
| `keda_scaler_metrics_latency` | `keda_scaler_metrics_latency_seconds` | `keda_scaler_metrics_latency_seconds` | yes |
| `keda_scaler_errors` | `keda_scaler_detail_errors_total` | `keda_scaler_detail_errors_total` | no |
| `keda_scaler_errors_total` | not exposed | not listed | |
| `keda_scaled_object_errors` | `keda_scaled_object_errors_total` | `keda_scaled_object_errors_total` | yes |
| `keda_resource_totals` | `keda_resource_registered_total` | `keda_resource_registered_total` | no |
| `keda_trigger_totals` | `keda_trigger_registered_total` | `keda_trigger_registered_total` | no |
| `keda_scaled_object_validation_total` | `keda_webhook_scaled_object_validations_total` | `keda_webhook_scaled_object_validation_total` (differs from what the code exposes) | no |
| `keda_scaled_object_validation_errors` | `keda_webhook_scaled_object_validation_errors_total` | `keda_webhook_scaled_object_validation_errors` (differs from what the code exposes) | no |
| not listed | `keda_scaled_object_paused` | `keda_scaled_object_paused` | yes |
| not listed | `keda_scaler_empty_upstream_responses_total` | `keda_scaler_empty_upstream_responses_total` | no, Prometheus triggers only |
| not listed | `keda_scaler_http_requests_total` | `keda_scaler_http_requests_total` | no, Prometheus and API triggers only |
| not listed | `keda_scaler_http_request_duration_seconds` | `keda_scaler_http_request_duration_seconds` | no |
| not listed | `keda_internal_scale_loop_latency_seconds`, `keda_internal_metricsservice_grpc_*` | same | no |
| not listed | `keda_build_info` | `keda_build_info` | no |

## 6. Filtering to functions

The plugin backend knows which functions a user can see and asks Prometheus for their series [S35]. This section shows which labels select a function's series, and the queries for the function view and the functions overview.

### 6.1 Attribution

Attribution means telling from a series' labels which function and namespace it belongs to. Series are selected by the function's name, which func uses for the Deployment, the ScaledObject and the interceptor route.

The problem: KEDA and interceptor series carry the namespace of the pod that produced them, `openshift-keda`, in `namespace`. The function's namespace is in `exported_namespace` or `route_namespace`. The tenancy port returns only series whose `namespace` is one of the requested projects, so it hides them from the function's users.

Example: http-fn's request series is `interceptor_request_count_total{route_name="http-fn", route_namespace="faas-demo-2", namespace="openshift-keda", ...}`. A `view` user of `faas-demo-2` gets the function's Deployment series, but not its request series [S19, E25]:

```
GET https://thanos-querier.openshift-monitoring.svc:9092/api/v1/query?namespace=faas-demo-2&query=interceptor_request_count_total{route_name="http-fn"}
{"status":"success","data":{"resultType":"vector","result":[]}}

GET https://thanos-querier.openshift-monitoring.svc:9092/api/v1/query?namespace=faas-demo-2&query=kube_deployment_spec_replicas{deployment="http-fn"}
{"status":"success","data":{"resultType":"vector","result":[{"metric":{"deployment":"http-fn","namespace":"faas-demo-2",...},"value":[1797847289.887,"1"]}]}}
```

The solution, one of two options:

- **Option A (recommended):** relabel at collection time, so that `namespace` holds the function's namespace. Needs a CMA change, see [recommendation 4](#2-recommendations) and [gap 2](#7-gaps-and-required-changes).
- **Option B (fallback):** the backend queries port 9091 with its own cluster-wide permission and filters on `exported_namespace` and `route_namespace`, which works today but gives the backend a cluster-wide credential [S19, E10c][S35].

With option A, every series family carries the function's namespace in `namespace`, and the tenancy port returns all of them. For kafka-fn in `faas-demo` and http-fn in `faas-demo-2`:

| Series | Function label | Namespace label today | Tenancy port today | With option A |
|---|---|---|---|---|
| `keda_*` | `scaledObject="kafka-fn-kafka"`. func names it `<function>-kafka` for Kafka and `<function>` for HTTP | `exported_namespace="faas-demo"` | no, `namespace` is `openshift-keda` | yes, `namespace="faas-demo"` |
| `interceptor_*` | `route_name="http-fn"` | `route_namespace="faas-demo-2"` | no, `namespace` is `openshift-keda` | yes, `namespace="faas-demo-2"` |
| `kube_deployment_*` | `deployment="kafka-fn"` | `namespace="faas-demo"` | yes | yes |
| `container_*`, `kube_pod_container_*` | `pod=~"kafka-fn-[^-]+-[^-]+"`, because pod names are `<deployment>-<hash>-<suffix>` [S51] | `namespace="faas-demo"` | yes | yes |

### 6.2 Function view

One function in one namespace. The queries ran with option B, because option A is not in place. With option A, `exported_namespace` and `route_namespace` become `namespace`, and the request goes to the tenancy port with `namespace=<project>` [S19, E25].

```sh
# kafka-fn in faas-demo
./assets/cluster-setup/query-prom.sh 'keda_scaler_metrics_value{exported_namespace="faas-demo", scaledObject="kafka-fn-kafka"}'
./assets/cluster-setup/query-prom.sh 'sum by (container) (rate(container_cpu_usage_seconds_total{namespace="faas-demo", pod=~"kafka-fn-[^-]+-[^-]+", container!="", container!="POD"}[5m]))'
# http-fn in faas-demo-2
./assets/cluster-setup/query-prom.sh 'sum by (code) (rate(interceptor_request_count_total{route_namespace="faas-demo-2", route_name="http-fn"}[5m]))'
./assets/cluster-setup/query-prom.sh 'sum by (container) (container_memory_working_set_bytes{namespace="faas-demo-2", pod=~"http-fn-[^-]+-[^-]+", container!="", container!="POD"})'
```

Results, with kafka-fn on 3 replicas after 150,000 messages and http-fn running after 60 requests:

| Query | Result |
|---|---|
| kafka-fn scaling value | `15`, the capped lag |
| kafka-fn CPU per container | `kafka-runtime` 0.0013 cores, `user-container` 0.0002 cores |
| http-fn requests per second | 0.17, all `code="200"` |
| http-fn memory per container | `user-container` 6.9 MiB |

### 6.3 Functions overview

All of the user's functions in the projects selected in the project filter. With one project selected in the project filter, the request carries a single `namespace=` and returns only that project's functions. The queries are the ones from 6.2, grouped by function instead of filtered to one. The replicas request ran as a `view` user of `faas-demo` and `faas-demo-2` on the tenancy port. The KEDA and interceptor requests ran with option B, because option A is not in place [S19, E25].

```sh
# replicas, as the view user
GET https://thanos-querier.openshift-monitoring.svc:9092/api/v1/query
    ?namespace=faas-demo&namespace=faas-demo-2
    &query=sum by (namespace, deployment) (kube_deployment_spec_replicas{deployment=~"kafka-fn|http-fn"})
# scaling value and requests per second, option B
./assets/cluster-setup/query-prom.sh 'sum by (exported_namespace, scaledObject) (keda_scaler_metrics_value{exported_namespace=~"faas-demo|faas-demo-2"})'
./assets/cluster-setup/query-prom.sh 'sum by (route_namespace, route_name) (rate(interceptor_request_count_total{route_namespace=~"faas-demo|faas-demo-2"}[5m]))'
```

| Query | kafka-fn in `faas-demo` | http-fn in `faas-demo-2` |
|---|---|---|
| Replicas | `3` | `1` |
| Scaling value | `15` | `0` |
| Requests per second | no series (Kafka function) | 0.17 |

> **Note:** Many projects in one request are slow the first time:
>
> - The tenancy port checks the user's access to each `namespace=` value, one after another [S52].
> - With a cold cache, 30 namespaces took 4.0 s and 86 took 15.2 s. Warm, about 13 ms [S19, E24].
> - The cache lasts at least 4 minutes, per thanos-querier replica [S19, E24].
> - One forbidden namespace fails the whole request with 403 [S19, E10d].
> - Users with many projects, typically cluster admins, have `cluster-monitoring-view` and can use port 9091 without `namespace=` [S30][S19, E24].

## 7. Gaps and required changes

What stands between the recommendations and a working implementation, with the owner of each fix.

Blocking: a recommendation does not work until the gap is fixed.

| # | Gap | Impact | Fix | Owner | Section |
|---|---|---|---|---|---|
| 1 | CMA ships no ServiceMonitor for the HTTP add-on interceptor [S19, E3] | No request metrics of HTTP functions are collected | CMA creates one when `spec.httpAddon.enabled` is `true` | CMA team | [3.3](#33-setting-up-the-cluster), [5.3](#53-http-add-on-interceptor) |
| 2 | CMA's ServiceMonitors keep the scraped pod's `namespace` (`openshift-keda`): no `honorLabels`, no relabeling, and no KedaController setting for it [S19, E10b, E26] | The tenancy port hides all KEDA and interceptor series from the functions' users (option A is blocked) | `honorLabels: true` on keda-operator's ServiceMonitor, `route_namespace` copied into `namespace` on the interceptor's, as OpenShift does for its own exporters | CMA team | [2](#2-recommendations) (rec 4), [6.1](#61-attribution) |
| 3 | func's runtimes and the `kafka-runtime` sidecar offer no `/metrics`, and func creates no ServiceMonitor [S41][S19, E8g] | No library metrics for any function, no processing metrics for Kafka functions | Recommendation 1 | func | [2](#2-recommendations) (rec 1) |
| 4 | func v0.51.0 cannot set the Kafka trigger's `allowIdleConsumers` and `scaleToZeroOnInvalidOffset` [S19, E8f] | KEDA reports a capped lag; partitions without a committed offset keep a function from scaling to zero | Expose both, and set `allowIdleConsumers: true` with `maxReplicaCount` no higher than the partition count | func | [2](#2-recommendations) (rec 5), [3.5](#35-environment-quirks), [4.3](#43-a-kafka-signal-end-to-end) |
| 5 | func v0.51.0 creates HTTPScaledObjects, deprecated since HTTP add-on v0.14.0 in favor of InterceptorRoute, which Red Hat's CMA v2.20.2 docs describe [S24][S49] | Works on v0.15 and v0.16. The next upstream release removes HTTPScaledObject [S49], so HTTP functions stop scaling once CMA ships it | Move to InterceptorRoute before CMA ships that release | func | [4.4](#44-an-http-signal-end-to-end) |

Non-blocking: docs, nice-to-have metrics, or something we can work around ourselves.

| # | Gap | Impact | Fix | Owner | Section |
|---|---|---|---|---|---|
| 6 | Red Hat's CMA docs do not mention the namespace label `openshift.io/cluster-monitoring=true` [S19, E19] | After an `oc` install no CMA metrics are collected until an admin sets the label | A hint in the install docs. A console install sets the label by itself | CMA team | [3.5](#35-environment-quirks) |
| 7 | Red Hat's CMA metrics docs list names that CMA does not expose, for example `keda_scaler_activity` [S44] | Dashboards built from the docs find nothing | List the upstream names CMA exposes | CMA team | [5.6](#56-red-hat-docs-live-cluster-and-upstream-docs-compared) |
| 8 | CMA ships HTTP add-on v0.15.0, while Red Hat's docs link the v0.16 docs [S19, E1, E12] | No cold-start metrics; cold starts over 10 s fall into the `+Inf` bucket | Ship v0.16 [S49] | CMA team | [5.3](#53-http-add-on-interceptor) |
| 9 | func's Kafka ScaledObject carries no function labels, unlike the HTTPScaledObject [S19, E23] | Kafka functions' KEDA series and HPA are found only by the name `<function>-kafka` | Label the ScaledObject like the HTTPScaledObject; KEDA copies the labels to the HPA [S12] | func | [6.1](#61-attribution) |
| 10 | [BUG-1](bugs.md#bug-1-kafka-function-stops-delivering-one-message-its-partition-stays-blocked): a Kafka function stops delivering one message and its partition stays blocked | A func reliability bug, not a telemetry gap. Visible only as lag that does not go down | Find and fix the hang in the sidecar or the function runtime | func | [4.3](#43-a-kafka-signal-end-to-end) |

## 8. GPU workloads

KEDA's offering for GPU workloads, the GPU metrics available for functions and the GPU gaps are in [gpu.md](gpu.md), tested live on an OpenShift cluster with an NVIDIA GPU.

## 9. Companion docs

- [gpu.md](gpu.md): GPU workloads
- [sources.md](sources.md): sources
- [glossary.md](glossary.md): terms
- [implementation.md](implementation.md): implementation details of the recommendations
- [bugs.md](bugs.md): bugs found
- [irrelevant-metrics.md](irrelevant-metrics.md): metrics not relevant for functions
