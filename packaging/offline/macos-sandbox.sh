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

# Kernel sandbox reports need an administrator to read on some machines, and some
# machines do not keep them in the log store, so they are also streamed live.
as_admin() {
  if [[ $EUID -ne 0 ]] && sudo -n true 2>/dev/null; then sudo -n "$@"; else "$@"; fi
}
predicate='eventMessage CONTAINS "deny(1) network-outbound"'
pattern='Sandbox: (isd-studio|isd-runtime|[Pp]ython[0-9.]*)\([0-9]+\) deny\(1\) network-outbound'
live=$(mktemp -t isd-sandbox-log)
as_admin log stream --style compact --level debug --predicate "$predicate" >"$live" 2>&1 &
streamer=$!
sleep 3

start=$(date '+%Y-%m-%d %H:%M:%S')
status=0
sandbox-exec -f "$profile" "$@" || status=$?
sleep 5
as_admin kill "$streamer" 2>/dev/null || true
wait "$streamer" 2>/dev/null || true

stored=$(as_admin log show --style compact --start "$start" --predicate "$predicate" 2>/dev/null || true)
denials=$(printf '%s\n%s\n' "$(cat "$live")" "$stored" | grep -E "$pattern" |
  sed -E 's/^.*(Sandbox: .*)$/\1/' | sort -u || true)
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
