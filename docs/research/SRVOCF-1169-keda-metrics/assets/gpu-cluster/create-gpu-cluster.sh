#!/usr/bin/env bash
# SRVOCF-1169: create an OCP v4.22 cluster on AWS (IPI) with one master and
# one g4dn.xlarge worker (NVIDIA Tesla T4), install the NFD Operator and the
# NVIDIA GPU Operator with a ClusterPolicy, verify that a CUDA test runs, and
# label nvidia-gpu-operator for collection by platform Prometheus. Takes
# about 1.5 to 2 h. Rerunning skips the install when the cluster is up.
# Tear down with ./destroy-gpu-cluster.sh.
#
# Variables, exported or in the env file (gitignored):
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY  required, static keys of an IAM
#                     user in openshift-installer (session tokens do not work)
#   BASE_DOMAIN       required, a public Route 53 zone of the AWS account
#   PULL_SECRET_FILE  default <work dir>/pull-secret.json
#   GPU_CLUSTER_DATA  data dir with env file and work dir, export only,
#                     default <repo>/.tmp/gpu-cluster-data
# Optional: CLUSTER_NAME (srvocf-gpu), AWS_REGION (eu-central-1),
# WORKER_MACHINE_TYPE (g4dn.xlarge), DRIVER_VERSION (595.91.07).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
DATA_DIR="${GPU_CLUSTER_DATA:-$REPO_ROOT/.tmp/gpu-cluster-data}"
mkdir -p "$DATA_DIR"
ENV_FILE="${GPU_CLUSTER_ENV:-$DATA_DIR/.gpu-cluster-env}"
WORK_DIR="${WORK_DIR:-$DATA_DIR/.gpu-cluster-work}"
INSTALL_DIR="$WORK_DIR/install"
TOOLS_DIR="$WORK_DIR/bin"
CLIENTS_BASE="https://mirror.openshift.com/pub/openshift-v4/clients/ocp/stable-4.22"
CLUSTER_POLICY_NAME=gpu-cluster-policy

die() { echo "ERROR: $*" >&2; exit 1; }
step() { echo; echo "=== $1 ($(date +%T))"; }

start_all=$SECONDS

# --- Step 1: environment and secrets ---------------------------------------
step "Step 1/9: environment and secrets"
if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
fi
: "${AWS_ACCESS_KEY_ID:?not set, export it or put it in $ENV_FILE}"
: "${AWS_SECRET_ACCESS_KEY:?not set, export it or put it in $ENV_FILE}"
if [ -n "${AWS_SESSION_TOKEN:-}" ]; then
  die "AWS_SESSION_TOKEN is set: session credentials do not work, the installer needs static access keys of the IAM user (default credentials mode)"
fi
CLUSTER_NAME="${CLUSTER_NAME:-srvocf-gpu}"
BASE_DOMAIN="${BASE_DOMAIN:?not set, export it or put it in $ENV_FILE (a public Route 53 zone of the AWS account)}"
AWS_REGION="${AWS_REGION:-eu-central-1}"
export AWS_REGION
WORKER_MACHINE_TYPE="${WORKER_MACHINE_TYPE:-g4dn.xlarge}"
DRIVER_VERSION="${DRIVER_VERSION:-595.91.07}"
PULL_SECRET_FILE="${PULL_SECRET_FILE:-$WORK_DIR/pull-secret.json}"
if [ ! -r "$PULL_SECRET_FILE" ]; then
  die "pull secret not readable: $PULL_SECRET_FILE (set PULL_SECRET_FILE in $ENV_FILE)"
fi
jq -e . "$PULL_SECRET_FILE" >/dev/null 2>&1 || die "$PULL_SECRET_FILE is not valid JSON"
if [ -f "$ENV_FILE" ] && [ "$(stat -c %a "$ENV_FILE")" != "600" ]; then
  echo "WARNING: $ENV_FILE should be chmod 600 (now $(stat -c %a "$ENV_FILE"))"
fi
mkdir -p "$WORK_DIR" "$TOOLS_DIR"
echo "Cluster: $CLUSTER_NAME.$BASE_DOMAIN in $AWS_REGION, worker type $WORKER_MACHINE_TYPE"
command -v aws >/dev/null 2>&1 || die "aws CLI required for the credential check"
aws sts get-caller-identity >/dev/null 2>&1 || die "AWS credentials rejected (check AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY)"
echo "AWS identity: $(aws sts get-caller-identity --query Arn --output text)"

# --- Step 2: tools ----------------------------------------------------------
step "Step 2/9: tools (openshift-install, oc)"
if ! command -v openshift-install >/dev/null 2>&1; then
  echo "openshift-install not in PATH, downloading from $CLIENTS_BASE"
  curl -fsSL "$CLIENTS_BASE/openshift-install-linux.tar.gz" | tar -xz -C "$TOOLS_DIR"
  export PATH="$TOOLS_DIR:$PATH"
fi
if ! command -v oc >/dev/null 2>&1; then
  echo "oc not in PATH, downloading from $CLIENTS_BASE"
  curl -fsSL "$CLIENTS_BASE/openshift-client-linux.tar.gz" | tar -xz -C "$TOOLS_DIR"
  export PATH="$TOOLS_DIR:$PATH"
fi
echo "openshift-install: $(openshift-install version 2>&1 | head -1)"
echo "oc: $(oc version --client 2>&1 | head -1)"

# --- Step 3: install-config.yaml --------------------------------------------
step "Step 3/9: install-config.yaml"
SKIP_CREATE=""
if [ -f "$INSTALL_DIR/auth/kubeconfig" ] \
   && KUBECONFIG="$INSTALL_DIR/auth/kubeconfig" timeout 20 oc whoami >/dev/null 2>&1; then
  SKIP_CREATE=1
  echo "Cluster already exists and is reachable, skipping creation"
elif [ -f "$INSTALL_DIR/metadata.json" ]; then
  die "install dir holds an unfinished install; run ./destroy-gpu-cluster.sh first"
fi
if [ -z "$SKIP_CREATE" ]; then
  mkdir -p "$INSTALL_DIR"
  PULL_SECRET="$(jq -c . "$PULL_SECRET_FILE")"
  cat > "$INSTALL_DIR/install-config.yaml" <<EOF
additionalTrustBundlePolicy: Proxyonly
apiVersion: v1
baseDomain: $BASE_DOMAIN
compute:
- architecture: amd64
  hyperthreading: Enabled
  name: worker
  platform:
    aws:
      type: $WORKER_MACHINE_TYPE
  replicas: 1
controlPlane:
  architecture: amd64
  hyperthreading: Enabled
  name: master
  platform: {}
  replicas: 1
metadata:
  name: $CLUSTER_NAME
networking:
  clusterNetwork:
  - cidr: 10.128.0.0/14
    hostPrefix: 23
  machineNetwork:
  - cidr: 10.0.0.0/16
  networkType: OVNKubernetes
  serviceNetwork:
  - 172.30.0.0/16
platform:
  aws:
    region: $AWS_REGION
    vpc: {}
publish: External
pullSecret: '$PULL_SECRET'
EOF
  echo "Wrote $INSTALL_DIR/install-config.yaml (contains the pull secret, gitignored)"
fi

# --- Step 4: create the cluster ----------------------------------------------
step "Step 4/9: create the cluster (about 40-60 min)"
if [ -n "$SKIP_CREATE" ]; then
  echo "Skipping, cluster is up"
else
  openshift-install create cluster --dir "$INSTALL_DIR" --log-level info
fi
export KUBECONFIG="$INSTALL_DIR/auth/kubeconfig"
echo "Logged in as: $(oc whoami)"
oc get nodes

# --- Step 5: GPU stack operators ----------------------------------------------
step "Step 5/9: NFD operator and gpu-operator-certified"
# NFD operator (Red Hat catalog). The Red Hat NFD operator handles SCCs and
# labels the node's OSTree version itself, no workarounds needed.
cat <<'EOF' | oc apply -f -
apiVersion: v1
kind: Namespace
metadata:
  name: openshift-nfd
---
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: nfd-operators
  namespace: openshift-nfd
spec:
  targetNamespaces:
  - openshift-nfd
---
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: nfd
  namespace: openshift-nfd
spec:
  channel: stable
  installPlanApproval: Automatic
  name: nfd
  source: redhat-operators
  sourceNamespace: openshift-marketplace
EOF
t=$SECONDS
while :; do
  NFD_CSV_PHASE="$(oc get csv -n openshift-nfd -o json 2>/dev/null \
    | jq -r '[.items[] | select(.metadata.name | startswith("nfd."))][0].status.phase // empty' || true)"
  if [ "$NFD_CSV_PHASE" = "Succeeded" ]; then
    echo "NFD CSV ready"
    break
  fi
  if (( SECONDS - t > 600 )); then
    oc get csv,installplan,subscription -n openshift-nfd >&2 || true
    die "NFD operator CSV did not reach Succeeded within 10 min"
  fi
  sleep 15
done
oc wait --for=condition=Available deployment/nfd-controller-manager -n openshift-nfd \
  --timeout=600s || die "NFD operator did not become ready"
echo "NFD operator ready"
cat <<'EOF' | oc apply -f -
apiVersion: nfd.openshift.io/v1
kind: NodeFeatureDiscovery
metadata:
  name: nfd-instance
  namespace: openshift-nfd
spec: {}
EOF
echo "NFD operator and instance deployed"
# GPU operator, certified build from the Red Hat catalog
cat <<'EOF' | oc apply -f -
apiVersion: v1
kind: Namespace
metadata:
  name: nvidia-gpu-operator
  labels:
    openshift.io/cluster-monitoring: "true"
---
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: nvidia-gpu-operator-group
  namespace: nvidia-gpu-operator
spec:
  targetNamespaces:
  - nvidia-gpu-operator
EOF
CHANNEL="$(oc get packagemanifest gpu-operator-certified -n openshift-marketplace \
  -o jsonpath='{.status.defaultChannel}' || true)"
[ -n "$CHANNEL" ] || die "packagemanifest gpu-operator-certified not found in openshift-marketplace"
echo "gpu-operator-certified channel: $CHANNEL"
cat <<EOF | oc apply -f -
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: gpu-operator-certified
  namespace: nvidia-gpu-operator
spec:
  channel: $CHANNEL
  installPlanApproval: Automatic
  name: gpu-operator-certified
  source: certified-operators
  sourceNamespace: openshift-marketplace
EOF
t=$SECONDS
CSV_NAME=""
while :; do
  CSV_NAME="$(oc get csv -n nvidia-gpu-operator -o json 2>/dev/null \
    | jq -r '.items[] | select(.metadata.name | startswith("gpu-operator-certified")) | select(.status.phase == "Succeeded") | .metadata.name' | head -1 || true)"
  if [ -n "$CSV_NAME" ]; then
    break
  fi
  if (( SECONDS - t > 900 )); then
    oc get csv,installplan,subscription -n nvidia-gpu-operator >&2 || true
    die "gpu-operator-certified CSV did not reach Succeeded within 15 min"
  fi
  sleep 15
done
echo "CSV ready: $CSV_NAME"

# --- Step 6: driver toolkit OSTree label ---------------------------------------
step "Step 6/9: driver toolkit OSTree label on the worker"
WORKER="$(oc get nodes -l node-role.kubernetes.io/worker= -o jsonpath='{.items[0].metadata.name}')"
[ -n "$WORKER" ] || die "no worker node found"
echo "Worker node: $WORKER"
OSTREE_LABEL="feature.node.kubernetes.io/system-os_release.OSTREE_VERSION"
# NFD labels the node automatically; wait for it, manual fallback below
echo "Waiting for NFD to set the OSTree label (up to 10 min)"
OSTREE=""
t=$SECONDS
while :; do
  OSTREE="$(oc get node "$WORKER" -o json | jq -r --arg l "$OSTREE_LABEL" '.metadata.labels[$l] // empty' 2>/dev/null || true)"
  if [ -n "$OSTREE" ]; then
    echo "NFD labeled the node, RHCOS OSTREE_VERSION: $OSTREE"
    break
  fi
  if (( SECONDS - t > 600 )); then
    echo "WARNING: NFD did not set $OSTREE_LABEL, labeling manually"
    break
  fi
  sleep 15
done
if [ -z "$OSTREE" ]; then
  OSTREE="$(timeout 300 oc debug node/"$WORKER" -- chroot /host sh -c 'grep OSTREE_VERSION /etc/os-release' 2>/dev/null | sed -n 's/^OSTREE_VERSION=//p' | tr -d "\"'" | tail -n 1)"
  [ -n "$OSTREE" ] || die "could not read the node's OSTREE_VERSION"
  echo "RHCOS OSTREE_VERSION: $OSTREE"
  oc label node "$WORKER" "$OSTREE_LABEL=$OSTREE" --overwrite
  echo "Labeled $WORKER with its OSTREE_VERSION"
fi
if oc get imagestream driver-toolkit -n openshift -o json \
   | jq -e --arg v "$OSTREE" '[.spec.tags[].name] | index($v) != null' >/dev/null; then
  echo "driver-toolkit imagestream has a matching tag"
else
  echo "WARNING: no driver-toolkit tag matches $OSTREE, the driver build may stall"
fi

# --- Step 7: ClusterPolicy ready ------------------------------------------------
step "Step 7/9: ClusterPolicy ready (driver build, typically 5-15 min, timeout 45 min)"
# ClusterPolicy from the CSV's alm-examples with the driver fields set,
# as in NVIDIA's install-gpu-ocp.html (empty spec does not deploy)
oc get csv -n nvidia-gpu-operator "$CSV_NAME" -o jsonpath='{.metadata.annotations.alm-examples}' \
  | jq -r 'map(select(.kind == "ClusterPolicy")) | .[0]' \
  | jq --arg repo nvcr.io/nvidia --arg image driver --arg ver "$DRIVER_VERSION" \
    '.spec.driver.repository = $repo | .spec.driver.image = $image | .spec.driver.version = $ver' \
  | oc apply -f - || die "failed to create the ClusterPolicy"
echo "Created ClusterPolicy $CLUSTER_POLICY_NAME"
t=$SECONDS
while :; do
  status="$(oc get clusterpolicy "$CLUSTER_POLICY_NAME" \
    -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || true)"
  if [ "$status" = "True" ]; then
    echo
    echo "ClusterPolicy ready after $((SECONDS - t)) s"
    break
  fi
  if (( SECONDS - t > 2700 )); then
    echo >&2
    oc get pods -n nvidia-gpu-operator >&2 || true
    die "ClusterPolicy $CLUSTER_POLICY_NAME not ready after 45 min"
  fi
  printf '.'
  sleep 20
done

# --- Step 8: verify the GPU ------------------------------------------------------
step "Step 8/9: verify the GPU and run cuda-vectoradd"
GPUS="$(oc get node "$WORKER" -o jsonpath='{.status.allocatable.nvidia\.com/gpu}')"
[ "$GPUS" = "1" ] || die "expected 1 allocatable nvidia.com/gpu on $WORKER, got '${GPUS:-none}'"
echo "Node advertises nvidia.com/gpu: $GPUS"
PRODUCT="$(oc get node "$WORKER" -o jsonpath='{.metadata.labels.nvidia\.com/gpu\.product}' 2>/dev/null || true)"
echo "GPU product: ${PRODUCT:-no nvidia.com/gpu.product label}"
cat <<'EOF' | oc apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: cuda-vectoradd
spec:
  restartPolicy: OnFailure
  containers:
  - name: cuda-vectoradd
    image: nvcr.io/nvidia/k8s/cuda-sample:vectoradd-cuda12.5.0
    resources:
      limits:
        nvidia.com/gpu: 1
EOF
t=$SECONDS
while :; do
  phase="$(oc get pod cuda-vectoradd -o jsonpath='{.status.phase}' 2>/dev/null || true)"
  if [ "$phase" = "Succeeded" ]; then
    break
  fi
  if [ "$phase" = "Failed" ]; then
    oc logs cuda-vectoradd >&2 || true
    die "cuda-vectoradd failed"
  fi
  if (( SECONDS - t > 600 )); then
    die "cuda-vectoradd did not finish within 10 min (phase: ${phase:-unknown})"
  fi
  sleep 10
done
oc logs cuda-vectoradd | grep -q "Test PASSED" \
  || die "cuda-vectoradd finished without 'Test PASSED': $(oc logs cuda-vectoradd | tail -5)"
oc delete pod cuda-vectoradd --wait=false >/dev/null
echo "cuda-vectoradd: Test PASSED"
# platform Prometheus collects the GPU operator namespace (DCGM exporter);
# needed by the investigation session, harmless otherwise
oc label namespace nvidia-gpu-operator openshift.io/cluster-monitoring=true --overwrite
echo "nvidia-gpu-operator labeled openshift.io/cluster-monitoring=true"

# --- Step 9: summary ---------------------------------------------------------------
step "Step 9/9: summary"
OCP_VERSION="$(oc get clusterversion -o jsonpath='{.items[0].status.desired.version}')"
CONSOLE="$(oc get route console -n openshift-console -o jsonpath='{.spec.host}')"
echo "GPU operator pods:"
oc get pods -n nvidia-gpu-operator
cat <<EOF

GPU cluster is up.

  API server:      $(oc whoami --show-server)
  Console:         https://$CONSOLE
  Kubeconfig:      $INSTALL_DIR/auth/kubeconfig
  kubeadmin pass:  $INSTALL_DIR/auth/kubeadmin-password
  Worker node:     $WORKER ($WORKER_MACHINE_TYPE, GPU: ${PRODUCT:-see node labels})
  Versions:        OCP $OCP_VERSION, gpu-operator-certified $CSV_NAME
  Total time:      $(( (SECONDS - start_all) / 60 )) min

Tear it down when done (the account may also reap it after about 12 h):
  $HERE/destroy-gpu-cluster.sh
EOF
