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
#
# expect-attempt runs the negative control, which must exit 0 only if its connection
# failed. If the log also recorded the denial, recording works on this machine and a
# later expect-none run fails on any recorded attempt. Some machines, such as the
# hosted CI runners, enforce the profile but keep no sandbox reports. The control then
# still proves isolation, and expect-none reports that attempts cannot be recorded
# there instead of claiming that none occurred. The state is kept in ISD_SANDBOX_STATE.
set -euo pipefail
state=${ISD_SANDBOX_STATE:-${TMPDIR:-/tmp}/isd-sandbox-recording}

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

if [[ $mode == expect-attempt ]]; then
  if [[ $status -ne 0 ]]; then
    echo "FAIL: the negative control was not blocked (exit $status)" >&2
    exit 1
  fi
  if [[ $count -eq 0 ]]; then
    echo unavailable >"$state"
    echo "Isolation enforced (the control's connection failed), but this machine keeps no" \
      "sandbox reports: later runs here cannot show that no attempt was made."
  else
    echo available >"$state"
    echo "Isolation enforced and recorded."
  fi
  exit 0
fi
if [[ $count -ne 0 ]]; then
  echo "FAIL: network attempts while offline" >&2
  exit 1
fi
if [[ $(cat "$state" 2>/dev/null) != available ]]; then
  echo "NOTE: attempts are not recorded on this machine; this run shows the command works" \
    "with outbound networking denied, not that it made no attempt."
fi
exit "$status"
