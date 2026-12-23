# Implementation details: SRVOCF-1169 KEDA telemetry research

How to implement the [recommendations in the main research doc](README.md#2-recommendations). Numbers follow the recommendations. Source numbers refer to [sources.md](sources.md), evidence to [evidence/](evidence/README.md).

## 1. Function metrics

- func creates a ServiceMonitor per function that exposes `/metrics`. Prometheus collects nothing without it.
- `podTargetLabels: [function.knative.dev/name]` in that ServiceMonitor copies func's function label [S15] from the pod onto every collected series, so the function metrics carry the function name as a label. The field exists on OCP v4.22.25 [S19, E26]. Not tested with a real function, because func's runtimes do not offer `/metrics` yet.
- The series are collected by user-workload monitoring, which sets `namespace` to the ServiceMonitor's namespace, so the tenancy port returns them to the function's users [S19, E15].

## 2. Prometheus queries

- Request: `GET https://thanos-querier.openshift-monitoring.svc:9092/api/v1/query` (or `query_range`) with the caller's token, `namespace=` repeated for each of the user's projects, and the PromQL in `query=` [S19, E10d].
  - Repeating `namespace=` is the only form that works: a comma-separated list or a regex gives 403 [S19, E10d], namespaces in a POST body give 400 [S19, E24].
  - One namespace the user cannot access fails the whole request with 403, so the backend sends only the user's namespaces [S19, E10d].
- Many namespaces: the tenancy port checks each one in turn [S52]. With a cold cache 30 namespaces took 4.0 s and 86 took 15.2 s; warm about 13 ms. The cache lasts at least 4 minutes per thanos-querier replica [S19, E24]. Users with `cluster-monitoring-view`, typically cluster admins, can use port 9091 without `namespace=` instead [S30][S19, E24].
- Selecting a function's series by its name ([section 6.1](README.md#61-attribution)):

  | Series | Selector for function `<fn>` |
  |---|---|
  | `keda_*` | `scaledObject="<fn>-kafka"` (Kafka) or `scaledObject="<fn>"` (HTTP), plus `exported_namespace` until recommendation 4 is in place |
  | `interceptor_*` | `route_name="<fn>"`, plus `route_namespace` until recommendation 4 is in place |
  | `kube_deployment_*` | `deployment="<fn>"` |
  | `container_*`, `kube_pod_container_*` | `pod=~"<fn>-[^-]+-[^-]+"`; for `container_*` also `container!="", container!="POD"` to drop the pod-level and pause-container series [S51][S19, E22, E25] |

## 3. Events

- List or watch `events` in the function's namespace with the caller's token, filtered on the involved object:
  - ScaledObject events (scale steps, scaler failures): `oc get events -n faas-demo --field-selector involvedObject.kind=ScaledObject` [S19, E7, E16].
  - Pod events for crashes, for example `BackOff` (`Back-off restarting failed container user-container ...`) [S19, E22].

## 4. Attribution (option A)

- keda-operator's ServiceMonitor: `honorLabels: true`. KEDA's own `namespace` label (the ScaledObject's namespace) then wins over the scraped pod's `namespace="openshift-keda"` [S19, E10b]. Tested with a second ServiceMonitor ([evidence/E10b-test-servicemonitor.yaml](evidence/E10b-test-servicemonitor.yaml)), because the KedaController reverts edits to its own.
- Interceptor's ServiceMonitor: a `metricRelabelings` rule that copies `route_namespace` into `namespace`, for example:

  ```yaml
  metricRelabelings:
  - sourceLabels: [route_namespace]
    regex: (.+)
    targetLabel: namespace
    action: replace
  ```

  The rule used in the test was not recorded verbatim; this one has the same effect, which was verified: `namespace="faas-demo-2"` on http-fn's series for a `view` user [S19, E10b].
- OpenShift scrapes its own kube-state-metrics and kubelet with `honorLabels: true` for the same reason [S19, E26].
- CMA has no KedaController setting for either, so both need a CMA change [S19, E26].
- Option B (fallback): the backend queries port 9091 with its own `cluster-monitoring-view` permission, checks the user's access to each namespace itself, and filters on `exported_namespace` and `route_namespace` [S19, E10c].

## 5. Kafka lag

- In the ScaledObject func creates: trigger metadata `allowIdleConsumers: "true"` and `spec.maxReplicaCount` no higher than the topic's partition count, so no replica sits without a partition [S26][S19, E17].
- func v0.51.0 cannot set `allowIdleConsumers`; it only exposes `lagThreshold` and `activationLagThreshold` [S19, E8f].
