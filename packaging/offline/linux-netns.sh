#!/usr/bin/env bash
# Run a command as the invoking user in a new network namespace and capture every packet.
#
#   sudo bash linux-netns.sh expect-none|expect-attempt CAPTURE.pcap COMMAND [ARG...]
#
# The namespace has loopback and one dummy interface holding the default route, which
# drops everything sent to it, so an outbound attempt becomes a recorded packet instead
# of an immediate routing error. Name lookups use the resolver in /etc/resolv.conf
# rather than systemd-resolved's socket outside the namespace, so they are packets too.
# expect-none fails if any packet left loopback or any DNS query was made, so a pass
# shows that NO ATTEMPT was made. expect-attempt (the negative control, probe.py
# blocked) fails unless an outbound attempt was recorded. Both fail if the capture does
# not start. The capture process and scratch files are removed on every exit, including
# an interrupt; the namespace and its mounts end with the last process in them.
set -euo pipefail

mode=$1
capture=$2
shift 2
case $mode in expect-none | expect-attempt) ;; *) echo "Unknown mode $mode" >&2; exit 2 ;; esac

if [[ -z ${ISD_NETNS:-} ]]; then
  if [[ $EUID -ne 0 || -z ${SUDO_UID:-} ]]; then
    echo "Run with sudo from the account that should run the command" >&2
    exit 2
  fi
  ISD_NETNS=1 exec unshare --net --mount --propagation private -- bash "$0" "$mode" "$capture" "$@"
fi

ip link set lo up
ip link add isd0 type dummy
sysctl -qw net.ipv6.conf.isd0.disable_ipv6=1
ip addr add 192.0.2.1/24 dev isd0
ip link set isd0 up
ip route add default dev isd0

scratch=$(mktemp -d)
dump=""
stop_capture() {
  if [[ -n $dump ]] && kill -0 "$dump" 2>/dev/null; then
    kill -TERM "$dump" 2>/dev/null || true
    for _ in $(seq 50); do
      kill -0 "$dump" 2>/dev/null || break
      sleep 0.2
    done
    kill -KILL "$dump" 2>/dev/null || true
    wait "$dump" 2>/dev/null || true
  fi
  dump=""
}
cleanup() {
  stop_capture
  umount /etc/nsswitch.conf 2>/dev/null || true
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf 'passwd: files\ngroup: files\nshadow: files\nhosts: files dns\n' >"$scratch/nsswitch.conf"
mount --bind "$scratch/nsswitch.conf" /etc/nsswitch.conf

tcpdump -i any -n -U -Z root -w "$capture" 2>"$scratch/tcpdump.log" &
dump=$!
listening=0
for _ in $(seq 100); do
  if grep -q "listening on" "$scratch/tcpdump.log"; then listening=1; break; fi
  kill -0 "$dump" 2>/dev/null || break
  sleep 0.1
done
if [[ $listening -ne 1 ]] || ! kill -0 "$dump" 2>/dev/null; then
  echo "FAIL: the packet capture did not start: $(cat "$scratch/tcpdump.log")" >&2
  exit 1
fi

status=0
setpriv --reuid="$SUDO_UID" --regid="$SUDO_GID" --init-groups -- "$@" || status=$?
sleep 1
stop_capture

loopback='(ip and src net 127.0.0.0/8 and dst net 127.0.0.0/8) or (ip6 and src host ::1 and dst host ::1)'
count() { tcpdump -n -r "$capture" "$1" 2>/dev/null | wc -l; }
inside=$(count "($loopback) and not port 53")
outside=$(count "not ($loopback)")
lookups=$(count "port 53")
echo "Network capture ($mode): $inside loopback packets, $outside left loopback, $lookups DNS"

if [[ $mode == expect-none && $((outside + lookups)) -ne 0 ]]; then
  echo "FAIL: network activity outside loopback while offline:" >&2
  tcpdump -n -r "$capture" "not ($loopback) or port 53" 2>/dev/null | head -50 >&2
  exit 1
fi
if [[ $mode == expect-attempt && $outside -eq 0 ]]; then
  echo "FAIL: the capture recorded no attempt from the negative control" >&2
  exit 1
fi
if [[ $status -ne 0 ]]; then
  echo "FAIL: the command exited with $status" >&2
  exit "$status"
fi
if [[ $mode == expect-attempt ]]; then
  echo "RESULT (negative control): the capture recorded the control's attempt."
else
  echo "RESULT: no attempt: every process the command started had only this namespace," \
    "and the capture recorded no packet outside loopback and no DNS query."
fi
