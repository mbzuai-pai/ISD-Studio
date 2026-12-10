#!/bin/bash
# Verification of the MKL first-call guard (PR #83), CPU only, fresh processes throughout.
# PART=worker: Studio's Atlas worker exactly as Studio starts it, on the 33M16X-T5 Beta row at
#   1,022 nt; guarded (checkout at GUARD_COMMIT) and unguarded (checkout at c9f12a2) arms
#   alternating 2:1, NG and NU processes.
# PART=reference: the gate's reference process exactly as the gate runs it, same row, arms 2:1.
# PART=gate: the guarded gate's embeddings, atlas and evidence areas for the seven moved rows.
#SBATCH --job-name=isd-d13-verify
#SBATCH --partition=<PARTITION>
#SBATCH --cpus-per-task=16
#SBATCH --mem=48G
#SBATCH --time=06:00:00
set -u
P=${PROJECT:?}; FINAL=$P/final; TOOLS=$P/runs/tools/d13
U=$P/code/isd-final; G=${GUARD_DIR:-$P/code/isd-guard}
OUT=$FINAL/verify-${PART:?}-${MACHINE:?}; test ! -e "$OUT" || { echo "$OUT exists" >&2; exit 2; }
mkdir -p "$OUT/runs" "$OUT/tmp"
export PATH=$P/env/tools/bin:$PATH UV_PYTHON_INSTALL_DIR=$P/env/python UV_CACHE_DIR=$FINAL/uv-cache
export HF_HOME=$FINAL/cache/huggingface ISD_STUDIO_DATA_DIR=$FINAL/data TMPDIR=$OUT/tmp
export OMP_NUM_THREADS=16 MKL_NUM_THREADS=16 OMP_DYNAMIC=FALSE MKL_DYNAMIC=FALSE
PY=$FINAL/data/providers/riboloop/bd1ad93d4de5a097b64aa46cebdc2d6a2283153c/bin/python
status() { echo "$(date -u +%H:%M:%S) $*" | tee -a "$OUT/status.txt"; }
# The guarded checkout, made here (nothing runs on the login node).
git -C "$U" fetch -q origin engine/m4-mkl-first-call-guard || exit 3
if [ ! -d "$G/.git" ] && [ ! -f "$G/.git" ]; then git -C "$U" worktree add -q --detach "$G" "${GUARD_COMMIT:?}" || exit 3; fi
git -C "$G" checkout -q --detach "${GUARD_COMMIT:?}" || exit 3
(cd "$G" && uv sync -q --locked --extra runtime --extra cli --extra mcp)
{ echo "guarded $(git -C "$G" rev-parse HEAD)"; echo "unguarded $(git -C "$U" rev-parse HEAD)"
  lscpu | grep -E '^Model name|^Stepping'; echo "microcode $(grep -m1 microcode /proc/cpuinfo | awk '{print $3}')"
  echo "kernel $(uname -r)"; env | grep -E '^(OMP|MKL)_' | sort
  echo "other jobs on this node (CPUs, GRES): $(squeue -h -w "$(hostname)" -o '%i %C %b' | grep -v "^$SLURM_JOB_ID " | awk '{print $2" "$3}' | paste -sd';')"
} > "$OUT/machine.txt"
status "start part $PART on machine $MACHINE"
# Each checkout's own requests: Studio's code records argv paths inside that checkout.
for arm in guarded unguarded; do
  C=$([ $arm = guarded ] && echo "$G" || echo "$U")
  (cd "$C" && uv run --no-sync --with pyarrow --with scikit-learn --with scipy python "$TOOLS/d13_prepare.py" --repo "$C" --output "$OUT/requests-$arm.json") > "$OUT/prepare-$arm.txt" 2>&1 || { status "prepare $arm failed"; exit 4; }
done
CASE=atlas-33M16X-T5-1022
STUDIO_OUT=$FINAL/d13-A/t16-r1/$CASE/studio-real-out.json
run_arm() {  # $1 arm, $2 index
  C=$([ $1 = guarded ] && echo "$G" || echo "$U")
  if [ "$PART" = worker ]; then
    "$PY" -I "$TOOLS/d13_probe.py" --requests "$OUT/requests-$1.json" --checkout "$C" --case $CASE --path studio-real --out "$OUT/runs/$1-$2.json" 2>> "$OUT/log.txt"
  else
    "$PY" -I "$TOOLS/d13_probe.py" --requests "$OUT/requests-$1.json" --checkout "$C" --case $CASE --path reference-real --studio-output "$STUDIO_OUT" --out "$OUT/runs/$1-$2.json" 2>> "$OUT/log.txt"
  fi
}
if [ "$PART" = worker ] || [ "$PART" = reference ]; then
  NU=${NU:-600}
  for i in $(seq 1 "$NU"); do
    run_arm guarded $((2 * i - 1)); run_arm unguarded $i; run_arm guarded $((2 * i))
    [ $((i % 100)) = 0 ] && status "$PART: $((2 * i)) guarded, $i unguarded"
  done
fi
if [ "$PART" = gate ]; then
  cd "$G"
  for r in $(seq 1 "${GATE_RUNS:-5}"); do
    uv run --no-sync --with scikit-learn --with scipy --with pyarrow python packaging/check_scientific_validation.py \
      --output "$OUT/gate-$r" --areas embeddings atlas evidence --models 160M-Beta \
      --saes RiboLoop-SAE-33M16X-T5 RiboLoop-SAE-160M16X-Coda --devices cpu > "$OUT/gate-$r.log" 2>&1
    status "gate run $r exit $? $(tail -1 "$OUT/gate-$r.log" | cut -c1-120)"
  done
fi
rm -rf -- "$OUT/tmp"; status "done"
