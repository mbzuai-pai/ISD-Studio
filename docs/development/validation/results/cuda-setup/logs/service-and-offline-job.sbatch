#!/bin/bash
# After #75's verify_cuda_setup.sh (job 1) and a CUDA wheelhouse prepared on the login
# node with Studio's own command: (A) a running service's device list and provider status
# across build switches, and a prediction submitted through the service on the GPU;
# (B) setup from the login-node wheelhouse inside a network namespace with no interface
# but loopback, recording every connect() with strace.
#SBATCH --job-name=isd-d12-extra
#SBATCH --partition=<PARTITION>
#SBATCH --gres=gpu:1
#SBATCH --cpus-per-task=16
#SBATCH --mem=48G
#SBATCH --time=02:00:00
set -u
P=${PROJECT:?set PROJECT to the project folder}
WORK=$P/d12-work
RUN=$P/runs/d12/extra-$SLURM_JOB_ID; mkdir -p "$RUN"
cd $P/code/isd-d12
export PATH=$P/env/tools/bin:$PATH UV_PYTHON_INSTALL_DIR=$P/env/python
export HF_HOME=$WORK/cache/huggingface XDG_CACHE_HOME=$WORK/cache/xdg
export TORCH_HOME=$WORK/cache/torch TRITON_CACHE_DIR=$WORK/cache/triton
export TMPDIR=$WORK/tmp OMP_NUM_THREADS=16
export UV_CACHE_DIR=$WORK/uv-cache ISD_STUDIO_DATA_DIR=$WORK/data
step() { printf '\n== %s (%s UTC)\n' "$1" "$(date -u +%H:%M:%S)"; }
PORT=$((20000 + SLURM_JOB_ID % 10000)); URL=http://127.0.0.1:$PORT
cli() { .venv/bin/isd-studio --url "$URL" "$@"; }
# The documented way for programs other than Studio's clients (docs/user/interfaces.md).
get() { cli auth-header | curl -s --noproxy '*' -H @- "$URL$1"; }
show_devices() { get /devices | .venv/bin/python -c 'import json,sys; d=json.load(sys.stdin); print("devices:", [x["id"] for x in d["devices"]], "| torch", d.get("torch"))'; }
show_provider() { get /providers/riboloop | .venv/bin/python -c 'import json,sys; t=json.load(sys.stdin)["torch"]; print(json.dumps({k: t[k] for k in ("build","version","label","reason","recommended_build","gpu_unused","switch_to","switch_command","switch_download","cpu_setup_command","note")}, indent=1)); print("nvidia_gpu:", json.dumps(t["nvidia_gpu"]))'; }
switch() { yes y | .venv/bin/python -m isd_studio.runtime --install-riboloop --torch "$1"; echo "setup exit $?"; }
predict_gpu() {
  local job
  job=$(cli predict "$RUN/predict.json" --project "$PROJECT" --device "$1" 2>"$RUN/submit.err" | .venv/bin/python -c 'import json,sys; print(json.load(sys.stdin)["id"])') \
    || { echo "submit refused: $(tr -s '\n' ' ' < "$RUN/submit.err" | cut -c1-400)"; return 0; }
  cli wait "$job" --timeout 900 >/dev/null
  cli result "$job" | .venv/bin/python -c 'import json,sys; r=json.load(sys.stdin); print("job", '"$job"', "| device", r.get("device"), "|", r.get("device_name"), "| torch", r.get("torch"), "| precision", r.get("precision"), "| top", r["records"][0]["output"]["scores"][0])'
}

step "0. Commit, GPU, threads"
git log -1 --format='Studio commit %H'; git status --short
nvidia-smi --query-gpu=name,driver_version,compute_cap --format=csv,noheader
lscpu | grep -E '^Model name'; echo "cpus allowed $(nproc); OMP_NUM_THREADS=$OMP_NUM_THREADS"
cat "$ISD_STUDIO_DATA_DIR/providers/riboloop/"*/torch-build.json 2>/dev/null | head -3

step "A0. Start the service (isd-studio serve, with its own per-launch secret)"
.venv/bin/isd-studio serve --port $PORT > "$RUN/serve.log" 2>&1 &
SERVE=$!
for i in $(seq 120); do curl -s --noproxy '*' "$URL/health" >/dev/null && break; sleep 1; done
curl -s --noproxy '*' "$URL/health"; echo
echo "unauthenticated /devices: HTTP $(curl -s -o /dev/null -w '%{http_code}' --noproxy '*' "$URL/devices")"
PROJECT=$(cli create-project d12-verify | .venv/bin/python -c 'import json,sys; print(json.load(sys.stdin)["id"])')
printf '{"model": "10M-Alpha", "workflow": "rna_classification", "records": [{"id": "trna", "sequence": "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA"}]}\n' > "$RUN/predict.json"

step "A1. CUDA build installed: device list, provider status, a prediction through the service"
show_devices; show_provider; predict_gpu cuda

step "A2. Switch to the CPU build while the service runs"
switch cpu
show_devices; show_provider; predict_gpu cuda; predict_gpu cpu

step "A3. Setup again with the CPU build: keeps it, prints the switch command"
yes y | .venv/bin/python -m isd_studio.runtime --install-riboloop; echo "setup exit $?"

step "A4. Switch back to the CUDA build while the service runs"
switch cuda
show_devices; show_provider; predict_gpu cuda
kill -INT $SERVE; wait $SERVE; echo "service exit $?"

step "B0. Network namespace: interfaces and the negative control"
echo "Interfaces inside:"; unshare -rn cat /proc/net/dev | tail -n +3 | cut -d: -f1
unshare -rn .venv/bin/python -I packaging/offline/probe.py blocked; echo "probe exit $?"
echo "Outside, for comparison: HTTP $(curl -s -o /dev/null -w '%{http_code}' --max-time 20 https://pypi.org/simple/)"
echo "Inside: $(unshare -rn curl -s -o /dev/null -w '%{http_code}' --max-time 20 https://pypi.org/simple/ 2>&1; echo " curl exit $?")"

step "B1. Setup from the login-node wheelhouse without network (new data folder, empty uv cache)"
AIR=$WORK/airgapped-login; AIRCACHE=$WORK/uv-cache-air; mkdir -p "$AIRCACHE"
SECONDS=0
ISD_STUDIO_DATA_DIR=$AIR UV_CACHE_DIR=$AIRCACHE unshare -rn strace -f -qq -e trace=connect \
  -o "$RUN/connect.trace" .venv/bin/python packaging/verify_airgapped_setup.py install "$WORK/wheelhouse-login"
echo "install exit $? after $SECONDS s"
echo "connect() calls: $(wc -l < "$RUN/connect.trace"); by family:"; grep -oE 'sa_family=AF_[A-Z0-9]+' "$RUN/connect.trace" | sort | uniq -c
grep -E 'AF_INET6?' "$RUN/connect.trace" | head -5 || echo "no IP connection attempted"
cat "$AIR/providers/riboloop/"*/torch-build.json; echo
du -sh "$AIR/providers/riboloop/"*/ 2>/dev/null
step "Done"
