# GPU cluster for SRVOCF-1169

OpenShift cluster with one GPU node, used on 2026-12-22 for the live GPU tests in [gpu.md](../../gpu.md). The scripts in this directory create and destroy it.

## What the script creates

| Component | Value |
|---|---|
| Cluster | OCP v4.22.25 on AWS (IPI) in eu-central-1, named `srvocf-gpu` in the Route 53 zone given as `BASE_DOMAIN` |
| Nodes | 1 master (default type) and 1 worker `g4dn.xlarge` with one NVIDIA Tesla T4 |
| GPU stack | Red Hat supported route: NFD Operator (`stable` channel, `openshift-nfd`) and `gpu-operator-certified` v26.7.3 (OperatorHub, channel `v26.7`) |
| ClusterPolicy | `gpu-cluster-policy` with driver `nvcr.io/nvidia/driver:595.91.07`, built against the OCP driver-toolkit |
| Verification | `nvidia.com/gpu: 1` allocatable on the worker, cuda-vectoradd "Test PASSED" |
| Monitoring | `nvidia-gpu-operator` labeled `openshift.io/cluster-monitoring=true`, so platform Prometheus collects the DCGM exporter |

## Scripts

- `create-gpu-cluster.sh`: one command for cluster + GPU stack + verification (about 1.5-2 h). Resumable: with the cluster up it skips creation and repeats the idempotent GPU steps.
- `destroy-gpu-cluster.sh`: teardown.

Credentials: `BASE_DOMAIN` and static access keys of an IAM user in the group `openshift-installer`, exported in the shell or read from `.tmp/gpu-cluster-data/.gpu-cluster-env` at the repository root (gitignored, the scripts create the directory if missing), same for create and destroy. If the key was invalidated, create a fresh one for destroy. Pull secret: `.tmp/gpu-cluster-data/.gpu-cluster-work/pull-secret.json`.

## Lessons learned (why the scripts look like they do)

- **Default credentials mode only**: the installer refuses session credentials and needs static keys to generate the in-cluster cloud-creds secrets. `credentialsMode: Manual` is NOT an alternative: it starves machine-api of credentials and the worker node never launches.
- **NFD OperatorGroup needs `targetNamespaces: [openshift-nfd]`**: an empty `spec: {}` OperatorGroup is AllNamespaces, which the NFD CSV does not support (`UnsupportedOperatorGroup`).
- **OSTree label**: the GPU operator needs `feature.node.kubernetes.io/system-os_release.OSTREE_VERSION` on the worker. NFD sets it, but can take over 10 min; the script waits, then labels manually (read the live value, RHCOS v9.8 writes it single-quoted).
- **Label keys with dots break jsonpath**: read node labels via `oc get -o json | jq` with `--arg`, not via jsonpath.
