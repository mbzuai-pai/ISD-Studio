#!/bin/bash
# On the login node, with network: a CUDA wheelhouse made by Studio's own
# --riboloop-wheelhouse (through #75's verify_airgapped_setup.py prepare), plus the
# pinned checkpoint and head copied from the setup-made data folder.
set -u
P=${PROJECT:?set PROJECT to the project folder}
WORK=$P/d12-work
export PATH=$P/env/tools/bin:$PATH UV_PYTHON_INSTALL_DIR=$P/env/python
export HF_HOME=$WORK/cache/huggingface XDG_CACHE_HOME=$WORK/cache/xdg TMPDIR=$WORK/tmp
export UV_CACHE_DIR=$WORK/uv-cache ISD_STUDIO_DATA_DIR=$WORK/data
cd $P/code/isd-d12
echo "start $(date -u +%H:%M:%S) UTC on the login node; commit $(git rev-parse HEAD)"
SECONDS=0
.venv/bin/python packaging/verify_airgapped_setup.py prepare "$WORK/wheelhouse-login" \
  "$WORK/data/providers/riboloop" --torch cuda
echo "prepare exit $? after $SECONDS s"
ls "$WORK/wheelhouse-login" | wc -l
du -s --apparent-size --block-size=1 "$WORK/wheelhouse-login" | cut -f1
cat "$WORK/wheelhouse-login/riboloop-wheelhouse.json"; echo
echo "== DONE"
