#!/usr/bin/env bash
# SRVOCF-1169: destroy the GPU cluster created by create-gpu-cluster.sh.
# Reads AWS credentials from the same env file (default: .gpu-cluster-env in
# <repo>/.tmp/gpu-cluster-data, override with GPU_CLUSTER_DATA or
# GPU_CLUSTER_ENV).
# Usage: ./destroy-gpu-cluster.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
DATA_DIR="${GPU_CLUSTER_DATA:-$REPO_ROOT/.tmp/gpu-cluster-data}"
mkdir -p "$DATA_DIR"
ENV_FILE="${GPU_CLUSTER_ENV:-$DATA_DIR/.gpu-cluster-env}"
WORK_DIR="${WORK_DIR:-$DATA_DIR/.gpu-cluster-work}"
INSTALL_DIR="$WORK_DIR/install"
TOOLS_DIR="$WORK_DIR/bin"

die() { echo "ERROR: $*" >&2; exit 1; }

if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
fi
: "${AWS_ACCESS_KEY_ID:?not set, export it or put it in $ENV_FILE}"
: "${AWS_SECRET_ACCESS_KEY:?not set, export it or put it in $ENV_FILE}"
if [ -n "${AWS_SESSION_TOKEN:-}" ]; then
  die "AWS_SESSION_TOKEN is set: session credentials do not work, use the static access keys of the IAM user"
fi
if [ ! -f "$INSTALL_DIR/metadata.json" ]; then
  die "no cluster metadata in $INSTALL_DIR, nothing to destroy"
fi
OPENSHIFT_INSTALL="$TOOLS_DIR/openshift-install"
if [ ! -x "$OPENSHIFT_INSTALL" ]; then
  OPENSHIFT_INSTALL="$(command -v openshift-install || true)"
fi
[ -n "$OPENSHIFT_INSTALL" ] || die "openshift-install not found in $TOOLS_DIR or PATH"

echo "Destroying cluster: $(jq -c . "$INSTALL_DIR/metadata.json")"
exec "$OPENSHIFT_INSTALL" destroy cluster --dir "$INSTALL_DIR" --log-level info
