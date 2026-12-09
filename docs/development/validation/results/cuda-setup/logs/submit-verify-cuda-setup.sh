#!/bin/bash
# Submit #75's packaging/verify_cuda_setup.sh unchanged, from the d12 checkout.
# Only the environment is set here: a new WORK folder, uv from the project's tools,
# uv's managed Pythons in the project folder, and caches inside WORK, so nothing
# from the hand-built environment (data/, cache/) is read or changed.
set -eu
P=${PROJECT:?set PROJECT to the project folder}
WORK=$P/d12-work
test ! -e "$WORK" || { echo "$WORK exists" >&2; exit 2; }
mkdir -p "$WORK/tmp" "$P/runs/d12"
export WORK
export PATH=$P/env/tools/bin:$PATH
export UV_PYTHON_INSTALL_DIR=$P/env/python
export HF_HOME=$WORK/cache/huggingface XDG_CACHE_HOME=$WORK/cache/xdg
export TORCH_HOME=$WORK/cache/torch TRITON_CACHE_DIR=$WORK/cache/triton
export TMPDIR=$WORK/tmp
export OMP_NUM_THREADS=16
unset ISD_STUDIO_DATA_DIR UV_CACHE_DIR PIP_CACHE_DIR
cd $P/code/isd-d12
sbatch --partition=<PARTITION> --cpus-per-task=16 --output=$P/runs/d12/slurm-%j.out \
  packaging/verify_cuda_setup.sh
