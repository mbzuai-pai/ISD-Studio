#!/usr/bin/env bash
# The native build and installed-package smoke require only Ubuntu packages.
set -euo pipefail

options=(
  -o Acquire::Retries=2
  -o Acquire::http::Timeout=20
  -o Acquire::https::Timeout=20
  -o DPkg::Lock::Timeout=60
  -o APT::Update::Error-Mode=any
)
if [[ -f /etc/apt/sources.list.d/ubuntu.sources ]]; then
  options+=(
    -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources
    -o Dir::Etc::sourceparts=-
  )
fi

sudo apt-get "${options[@]}" update
sudo apt-get "${options[@]}" install -y "$@"
