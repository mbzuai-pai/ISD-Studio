#!/usr/bin/env bash
# macOS network isolation and observation for the installed-app tests.
#
#   bash macos-sandbox.sh expect-attempt|expect-none COMMAND [ARG...]
#   bash macos-sandbox.sh observe-attempt|observe-none COMMAND [ARG...]
#
# expect-*: run the command in a sandbox that denies every outbound connection and
# name lookup except to loopback. The profile applies to the command and every process
# it starts. WebKit's networking and content processes are XPC services started by
# launchd, so they are outside it; the shell's content security policy limits the
# webview to the app's own resources.
#   expect-attempt  negative control: the command (probe.py denied) must exit 0, which
#                   it does only when the sandbox refused its connection.
#   expect-none     the command must succeed. This shows that it WORKS WITH THE NETWORK
#                   DENIED. It shows that no attempt was made only where the denial log
#                   works (expect-attempt checks this); the hosted CI runners enforce
#                   the profile but keep no denial log.
#
# observe-*: run the command without the sandbox, with the network available, under a
# packet capture that attributes each packet to the process that sent it (pktap, needs
# administrator rights). Loopback is not captured. Name lookups are sent by
# mDNSResponder for the asking process, so they are counted but not attributed.
#   observe-attempt positive control: the command (probe.py connect) must connect,
#                   which shows the network is reachable, and the capture must
#                   attribute its packets to it, which shows the capture works.
#   observe-none    the capture must attribute no packet to the shell, its service, a
#                   Python process or WebKit. Where the capture works, this shows that
#                   no connection was attempted.
# In GitHub Actions the capture must work: observe-attempt fails if it attributes
# nothing, and observe-none fails without a working capture. Elsewhere both say so and
# observe-none skips the run.
#
# What a control found is passed to the following run in files named after
# ISD_SANDBOX_STATE; set it to the same path for a control and the run it checks.
# Without it nothing is carried over. Observers and temporary files are removed on
# every exit, including an interrupt.
set -euo pipefail

mode=$1
shift
case $mode in expect-none | expect-attempt | observe-none | observe-attempt) ;;
*) echo "Unknown mode $mode" >&2; exit 2 ;;
esac

work=$(mktemp -d "${TMPDIR:-/tmp}/isd-sandbox.XXXXXX")
state=${ISD_SANDBOX_STATE:-$work/state}
in_ci=false
[[ ${GITHUB_ACTIONS:-} == true ]] && in_ci=true

as_admin() {
  if [[ $EUID -ne 0 ]] && sudo -n true 2>/dev/null; then sudo -n "$@"; else "$@"; fi
}
have_admin() { [[ $EUID -eq 0 ]] || sudo -n true 2>/dev/null; }

# Background observers (tcpdump, log stream) record their own PID, because signalling
# the wrapping shell or sudo does not reach them: a background job ignores SIGINT, and
# a killed wrapper leaves the observer running.
start_observer() { # NAME COMMAND [ARG...]; output goes to $work/NAME.log
  local name=$1
  shift
  # shellcheck disable=SC2016  # $$, $0 and $@ belong to the inner shell
  as_admin /bin/sh -c 'echo $$ >"$0" && exec "$@"' "$work/$name.pid" "$@" \
    >"$work/$name.log" 2>&1 &
}
stop_observer() { # PIDFILE
  local pid
  pid=$(cat "$1" 2>/dev/null || true)
  rm -f "$1"
  [[ $pid =~ ^[0-9]+$ ]] || return 0
  as_admin kill -TERM "$pid" 2>/dev/null || return 0
  for _ in $(seq 50); do
    as_admin kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.2
  done
  as_admin kill -KILL "$pid" 2>/dev/null || true
}
cleanup() {
  local pidfile
  for pidfile in "$work"/*.pid; do
    if [[ -e $pidfile ]]; then stop_observer "$pidfile"; fi
  done
  rm -rf "$work" 2>/dev/null || as_admin rm -rf "$work" || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ $mode == observe-* ]]; then
  if [[ $mode == observe-none && $(cat "$state-capture" 2>/dev/null) != available ]]; then
    if $in_ci; then
      echo "FAIL: no working packet capture (observe-attempt must pass first with the" \
        "same ISD_SANDBOX_STATE)" >&2
      exit 1
    fi
    echo "NOTE: the packet capture is not known to work here (run observe-attempt first" \
      "with the same ISD_SANDBOX_STATE); the command was not run without the sandbox."
    exit 0
  fi
  capture=$work/capture.pcap
  started=0
  if have_admin; then
    # Without -i, tcpdump captures on the kernel's pktap interface set, which excludes
    # loopback and tunnels and stores the sending process with each packet.
    start_observer capture tcpdump -n -U -w "$capture"
    for _ in $(seq 100); do
      if grep -q "listening on" "$work/capture.log"; then started=1; break; fi
      sleep 0.1
    done
  fi
  status=0
  "$@" || status=$?
  if [[ $started -eq 1 ]]; then sleep 2; fi
  stop_observer "$work/capture.pid"
  attributed=""
  lookups=0
  if [[ $started -eq 1 ]]; then
    packets=$(as_admin tcpdump -n -k NP -r "$capture" 2>/dev/null || true)
    attributed=$(printf '%s\n' "$packets" |
      grep -Ei 'isd-studio|isd-runtime|python|com\.apple\.webki' || true)
    lookups=$(printf '%s\n' "$packets" | grep -Ec '\.53[: ]' || true)
  elif [[ -s $work/capture.log ]]; then
    echo "Packet capture unavailable: $(cat "$work/capture.log")"
  elif have_admin; then
    echo "Packet capture unavailable: tcpdump did not start within 10 s"
  else
    echo "Packet capture unavailable: no administrator rights"
  fi
  count=$(printf '%s' "$attributed" | grep -c . || true)
  echo "Packet capture ($mode): $count packets outside loopback attributed to the" \
    "command's processes; $lookups DNS packets from any process (not attributable)"
  printf '%s\n' "$attributed" | head -50
  if [[ $status -ne 0 ]]; then
    echo "FAIL: the command exited with $status" >&2
    exit 1
  fi
  if [[ $mode == observe-attempt ]]; then
    if [[ $count -eq 0 ]]; then
      echo unavailable >"$state-capture"
      if $in_ci; then
        echo "FAIL (positive control): the network is reachable, but the packet capture" \
          "attributed nothing to the probe" >&2
        exit 1
      fi
      echo "NOTE (positive control): the network is reachable, but the packet capture" \
        "attributed nothing to the probe, so observe-none cannot be used here."
    else
      echo available >"$state-capture"
      echo "RESULT (positive control): the network is reachable and the packet capture" \
        "attributes connections to the process that made them."
    fi
    exit 0
  fi
  if [[ $count -ne 0 ]]; then
    echo "FAIL: network attempts by the shell, its service, Python or WebKit" >&2
    exit 1
  fi
  echo "RESULT: no attempt observed: with the network available, no packet outside" \
    "loopback came from the shell, its service, a Python process or WebKit. DNS" \
    "lookups go through mDNSResponder and are not attributed to the asking process."
  exit 0
fi

profile=$work/offline.sb
cat >"$profile" <<'SB'
(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
SB

# Kernel sandbox reports need an administrator to read on some machines, and some
# machines do not keep them in the log store, so they are also streamed live.
predicate='eventMessage CONTAINS "deny(1) network-outbound"'
pattern='Sandbox: (isd-studio|isd-runtime|[Pp]ython[0-9.]*)\([0-9]+\) deny\(1\) network-outbound'
start_observer stream log stream --style compact --level debug --predicate "$predicate"
sleep 3

start=$(date '+%Y-%m-%d %H:%M:%S')
status=0
sandbox-exec -f "$profile" "$@" || status=$?
sleep 5
stop_observer "$work/stream.pid"

stored=$(as_admin log show --style compact --start "$start" --predicate "$predicate" 2>/dev/null || true)
denials=$(printf '%s\n%s\n' "$(cat "$work/stream.log")" "$stored" | grep -E "$pattern" |
  sed -E 's/^.*(Sandbox: .*)$/\1/' | sort -u || true)
count=$(printf '%s' "$denials" | grep -c . || true)
echo "Sandbox ($mode): $count denied network attempts in the denial log since $start"
printf '%s\n' "$denials" | head -50

if [[ $mode == expect-attempt ]]; then
  if [[ $status -ne 0 ]]; then
    echo "FAIL: the negative control was not refused by the sandbox (exit $status)" >&2
    exit 1
  fi
  if [[ $count -eq 0 ]]; then
    echo unavailable >"$state-log"
    echo "RESULT (negative control): the sandbox refused the connection, but this" \
      "machine keeps no denial log, so expect-none here cannot show that no attempt" \
      "was made."
  else
    echo available >"$state-log"
    echo "RESULT (negative control): the sandbox refused the connection and the denial" \
      "log recorded it."
  fi
  exit 0
fi
if [[ $count -ne 0 ]]; then
  echo "FAIL: network attempts while offline" >&2
  exit 1
fi
if [[ $status -ne 0 ]]; then
  echo "FAIL: the command exited with $status with the network denied" >&2
  exit "$status"
fi
if [[ $(cat "$state-log" 2>/dev/null) == available ]]; then
  echo "RESULT: works with the network denied, and the denial log recorded no attempt" \
    "by the shell, its service or Python. WebKit's processes are outside the sandbox" \
    "(see observe-none)."
else
  echo "RESULT: works with the network denied: the command succeeded with outbound" \
    "connections and name lookups denied to the shell, its service and Python. This" \
    "machine keeps no denial log, so this does not show that no attempt was made." \
    "WebKit's processes are outside the sandbox (see observe-none)."
fi
exit 0
