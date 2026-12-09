#!/usr/bin/env bash
# A real CUDA install of the RiboLoop provider on a Linux GPU node (issue #69, D12).
#
# For a Slurm cluster reached over SSH, without sudo. Only uv is needed beforehand: it
# installs Python 3.11 itself, so no python3-venv is needed anywhere. The compute node
# needs internet access. Every licence prompt is answered yes: the RiboLoop runtime
# (PolyForm Noncommercial), the checkpoints, heads and SAEs (CC BY-NC 4.0) and NVIDIA's
# CUDA and cuDNN licences. Run this only where those terms permit.
#
# Once, on the login node:
#
#   curl -LsSf https://astral.sh/uv/install.sh | sh          # uv in ~/.local/bin
#   git clone https://github.com/mbzuai-pai/ISD-Studio.git isd-d12
#   cd isd-d12 && git checkout COMMIT
#
# Then, from the checkout, submit with your cluster's partition and account:
#
#   WORK=/scratch/path/isd-d12-work sbatch --partition=PARTITION packaging/verify_cuda_setup.sh
#
# WORK (default ./d12-work) must be new or empty, with about 40 GB free: uv's cache,
# the provider environment (CUDA build about 7.1 GB), the gate's resources (about
# 5 GB), a CUDA wheelhouse (about 4.1 GB) and a second, air-gapped environment.
# The log is slurm-JOBID.out; each step starts with "== ". Delete WORK afterwards.
#
#SBATCH --job-name=isd-d12-cuda
#SBATCH --gres=gpu:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=48G
#SBATCH --time=04:00:00

set -eu # no pipefail: `yes` ends with SIGPIPE once setup stops reading answers

cd "${SLURM_SUBMIT_DIR:-$PWD}"
export PATH="$HOME/.local/bin:$PATH"
WORK=${WORK:-$PWD/d12-work}
mkdir -p "$WORK"
WORK=$(cd "$WORK" && pwd)
export UV_CACHE_DIR="$WORK/uv-cache"
export ISD_STUDIO_DATA_DIR="$WORK/data"
if [ -e "$ISD_STUDIO_DATA_DIR/providers" ]; then
  echo "$ISD_STUDIO_DATA_DIR already holds a provider; use a new WORK folder" >&2
  exit 2
fi
TRNA=GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA
runtime() { uv run --no-sync python -m isd_studio.runtime "$@"; }
agree() { yes y | "$@"; }
step() { printf '\n== %s (%s UTC)\n' "$1" "$(date -u +%H:%M:%S)"; }
status() {
  uv run --no-sync python -c 'import json
from isd_studio.providers import riboloop as r
print(json.dumps(r.torch_status(r.data_root()), indent=1))'
}

step "1. GPU, driver and tools"
nvidia-smi --query-gpu=name,driver_version,compute_cap --format=csv,noheader
uv --version
git log -1 --format='Studio commit %H'

step "2. Studio's own environment (uv installs Python 3.11 if needed)"
# The gate also checks the MCP server, so the mcp extra is needed (step 7).
uv sync --locked --extra runtime --extra cli --extra mcp

step "3. Provider status before setup: what setup would choose"
status

step "4. Clean setup, choosing the PyTorch build by itself"
SECONDS=0
agree runtime --install-riboloop
echo "setup took $SECONDS s"
VENV=$(uv run --no-sync python -c 'from isd_studio.providers import riboloop as r
print(r.data_root() / r.RUNTIME_REVISION)')
cat "$VENV/torch-build.json"
# The apparent size: some file systems report allocated space, which can be far less.
du -sh --apparent-size "$VENV"
status
if ! grep -q '"build": "cuda"' "$VENV/torch-build.json"; then
  echo "FAIL: setup did not install the CUDA build; its reason is above" >&2
  exit 1
fi

step "5. Resources for the release gate (about 5 GB)"
for m in 100M-Alpha 33M-Beta 160M-Beta; do agree runtime --model-resources download "$m"; done
agree runtime --model-resources catalog
for m in 10M-Alpha 100M-Alpha 33M-Beta 160M-Beta; do
  for h in function/ncrna_class/seed-44 structure/bprna/seed-44 \
    interaction/rbp/PUM2_K562/seed-44 interaction/interface; do
    agree runtime --model-resources head "$m/$h"
  done
done
for s in 10M16X-Final 100M16X-Final 33M16X-T5 33M16X-Coda 160M16X-Prelude 160M16X-T1 \
  160M16X-T2 160M16X-T3 160M16X-T4 160M16X-T5 160M16X-Coda; do
  agree runtime --atlas-resources install "RiboLoop-SAE-$s"
done

step "6. Device list and a prediction on the GPU, with its provenance"
TRNA=$TRNA uv run --no-sync python - <<'PY'
import os

from isd_studio.providers import predictions, riboloop

print("devices:", riboloop.device_options())
record = {"id": "trna", "sequence": os.environ["TRNA"]}
result = predictions.predict_batch(
    "rna_classification", "10M-Alpha", [record], device="cuda"
)
top = result["records"][0]["output"]["scores"][0]
print(
    "device", result["device"], "|", result["device_name"], "| torch",
    result["torch"], "| precision", result["precision"], "| top", top,
)
assert result["device"] == "cuda", result["device"]
assert result["device_name"] not in (None, "CPU"), result["device_name"]
assert result["torch"].endswith("+cu128"), result["torch"]
print("PASS: the prediction ran on the GPU with the CUDA build setup installed")
PY

step "7. Release gate on CPU and CUDA, with the environment setup made"
set +e
uv run --no-sync --with scikit-learn --with scipy --with pyarrow \
  python packaging/check_scientific_validation.py --output "$WORK/gate" --devices cpu cuda
gate=$?
set -e
echo "gate exit $gate; ledger in $WORK/gate/results.md"

step "8a. Setup again: the installed CUDA build is kept, nothing is fetched"
agree runtime --install-riboloop

step "8b. Switch to the CPU build (asks first; the old environment stays until the new one works)"
agree runtime --install-riboloop --torch cpu
status

step "8c. Setup again: keeps the CPU build and prints the command that switches"
agree runtime --install-riboloop

step "8d. Switch back to the CUDA build"
agree runtime --install-riboloop --torch cuda
status

step "9a. Prepare a CUDA wheelhouse (with network)"
uv run --no-sync python packaging/verify_airgapped_setup.py prepare "$WORK/wheelhouse" \
  "$ISD_STUDIO_DATA_DIR/providers/riboloop" --torch cuda

step "9b. Air-gapped setup in an unprivileged network namespace"
if ! unshare -rn true 2>/dev/null; then
  echo "NOT RUN: this node does not allow unprivileged network namespaces" \
    "(unshare -rn), so the air-gapped step needs sudo here (packaging/offline/linux-netns.sh)."
else
  echo "Interfaces inside the namespace:"
  unshare -rn cat /proc/net/dev | tail -n +3 | cut -d: -f1
  echo "Negative control: a connection from inside must fail"
  unshare -rn .venv/bin/python -I packaging/offline/probe.py blocked
  AIR="$WORK/airgapped"
  # An empty package cache: nothing from the online installs above can be reused.
  OFFLINE_CACHE="$WORK/uv-cache-offline"
  mkdir -p "$OFFLINE_CACHE"
  if command -v strace >/dev/null; then
    ISD_STUDIO_DATA_DIR="$AIR" UV_CACHE_DIR="$OFFLINE_CACHE" unshare -rn strace -f -qq -e trace=connect \
      -o "$WORK/connect.trace" .venv/bin/python packaging/verify_airgapped_setup.py \
      install "$WORK/wheelhouse"
    if grep -E 'AF_INET6?' "$WORK/connect.trace"; then
      echo "FAIL: the IP connection attempts above were made without network" >&2
      exit 1
    fi
    echo "strace: no IP connection was attempted during setup and the predictions"
  else
    ISD_STUDIO_DATA_DIR="$AIR" UV_CACHE_DIR="$OFFLINE_CACHE" unshare -rn .venv/bin/python \
      packaging/verify_airgapped_setup.py install "$WORK/wheelhouse"
    echo "strace is not installed: this shows that setup works without network," \
      "not that no connection was attempted"
  fi
fi

step "Done"
echo "gate exit $gate. Report: step 1, the setup time and du of step 4, torch-build.json," \
  "steps 6 and 9b, and $WORK/gate/results.md."
