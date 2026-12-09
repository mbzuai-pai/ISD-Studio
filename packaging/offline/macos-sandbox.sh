#!/usr/bin/env bash
# Run a command with outbound networking denied except to loopback, then report every
# denied connection or name lookup by the shell, its service or a Python process
# (harness, frozen helper, provider), as recorded by the sandbox in the unified log.
#
#   bash macos-sandbox.sh expect-none|expect-attempt COMMAND [ARG...]
#
# The profile applies to the command and every process it starts. WebKit's networking
# and content processes are XPC services started by launchd, so they are outside it;
# the shell's content security policy limits the webview to the app's own resources.
# expect-none fails if anything was denied. expect-attempt (the negative control)
# fails unless a denial was recorded, which shows the log check works.
set -euo pipefail

mode=$1
shift
case $mode in expect-none | expect-attempt) ;; *) echo "Unknown mode $mode" >&2; exit 2 ;; esac

profile=$(mktemp -t isd-offline)
cat >"$profile" <<'SB'
(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
SB

start=$(date '+%Y-%m-%d %H:%M:%S')
status=0
sandbox-exec -f "$profile" "$@" || status=$?
sleep 5

# Kernel sandbox reports need an administrator to read on some machines.
show=(log show)
if [[ $EUID -ne 0 ]] && sudo -n true 2>/dev/null; then
  show=(sudo -n log show)
fi
denials=$("${show[@]}" --style compact --start "$start" \
  --predicate 'eventMessage CONTAINS "deny(1) network-outbound"' 2>/dev/null |
  grep -E 'Sandbox: (isd-studio|isd-runtime|[Pp]ython[0-9.]*)\([0-9]+\) deny\(1\) network-outbound' ||
  true)
count=$(printf '%s' "$denials" | grep -c . || true)
echo "Sandbox ($mode): $count denied network attempts since $start"
printf '%s\n' "$denials" | head -50

if [[ $mode == expect-none && $count -ne 0 ]]; then
  echo "FAIL: network attempts while offline" >&2
  exit 1
fi
if [[ $mode == expect-attempt && $count -eq 0 ]]; then
  echo "FAIL: the log recorded no denial for the negative control" >&2
  exit 1
fi
exit "$status"
