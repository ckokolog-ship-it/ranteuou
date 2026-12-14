#!/bin/bash
# deploy.sh -- on the server of k3s (k3s1; appdr for the DR site), as root (sudo): rv-api of the appointments
# expenses in the cluster (rv-api.yaml), its image localhost/rv/rv-api:<tag> (k3s/ship.sh took it to every node). The
# first time: the password of the user RV of the database asked (the Secret rv-db, never in a file of the repo).
# docs/ODIGIES.md §10.
#
#   sudo ./deploy.sh <tag>                   apply, and wait for the rollout
#   sudo ./deploy.sh <tag> --password        the password of RV asked again too
#   sudo ./deploy.sh <tag> --remind          the passwords of the reminders asked (the Secret rv-remind: of the SMS
#                                            gateway of the phone, of the email; Enter: as it is)
#   sudo ./deploy.sh --status                the pods (on which node), the service
#   sudo ./deploy.sh --undo                  back to the version before
#   sudo ./deploy.sh --delete                rv-api out of the cluster (the namespace; the database stays)
#
# The database: RV_DB_URL; by default the service rv_rw of Data Guard (RVPDB of the CDB BANK) on db1, db2, db3, dbdr.
# The reminders sent by the lab only (every 5 minutes); on appdr not (0), unless the DR site is the one in use (the
# lab lost): RV_REMIND_MINUTES=5 ./deploy.sh <tag> there, as root.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
MEMBERS='(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.178.221)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.178.222)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.178.223)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.182.221)(PORT=1521))'
# the DR site (appdr): dbdr first, the one beside it (the lab may be lost: its three addresses would each wait first)
if [ "$(hostname -s)" = appdr ]; then
  MEMBERS='(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.182.221)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.178.221)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.178.222)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=192.168.178.223)(PORT=1521))'
fi
DG_URL="jdbc:oracle:thin:@(DESCRIPTION=(CONNECT_TIMEOUT=5)(TRANSPORT_CONNECT_TIMEOUT=3)(RETRY_COUNT=20)(RETRY_DELAY=3)(ADDRESS_LIST=(LOAD_BALANCE=off)(FAILOVER=on)$MEMBERS)(CONNECT_DATA=(SERVICE_NAME=rv_rw)))"

DB_URL=${RV_DB_URL:-$DG_URL}
K="/usr/local/bin/k3s kubectl"
[ -x /usr/local/bin/k3s ] || K=kubectl
N=rv
die() { echo "== $*" >&2; exit 1; }
REMIND_MINUTES=5
[ "$(hostname -s)" = appdr ] && REMIND_MINUTES=0
REMIND_MINUTES=${RV_REMIND_MINUTES:-$REMIND_MINUTES}
[[ $REMIND_MINUTES =~ ^[0-9]{1,4}$ ]] || die "RV_REMIND_MINUTES: minutes (0: none)"
status() {
  $K -n $N get pods -o wide
  $K -n $N get svc rv-api
  echo "== the appointments: http://<any node>:8700/"
}
case ${1:-} in
  --status) status; exit 0 ;;
  --undo) $K -n $N rollout undo deploy/rv-api; $K -n $N rollout status deploy/rv-api --timeout=300s; status; exit 0 ;;
  --delete)
    read -rp "Το rv-api έξω από το cluster (namespace $N); (ναι/όχι) " ok
    [ "$ok" = ναι ] || [ "$ok" = nai ] || exit 1
    $K delete namespace $N; exit 0 ;;
  ''|-h|--help) sed -n '2,18p' "$0"; exit 0 ;;
esac
TAG=$1
[[ $TAG =~ ^[0-9a-f]{4,40}$ ]] || die "the tag: the commit that ship.sh wrote (e.g. 1a2b3c4)"
[ "$(id -u)" = 0 ] || [ -r /etc/rancher/k3s/k3s.yaml ] || die "as root: sudo $0 $*"
$K create namespace $N --dry-run=client -o yaml | $K apply -f - >/dev/null

if [ "${2:-}" = --password ] || ! $K -n $N get secret rv-db >/dev/null 2>&1; then
  read -rsp "Ο κωδικός του χρήστη RV της βάσης (RVPDB): " P1; echo
  read -rsp "Ξανά: " P2; echo
  [ -n "$P1" ] && [ "$P1" = "$P2" ] || die "empty, or not the same"
  # (from stdin: not in the arguments of a process, not in a file)
  printf '%s' "$P1" | $K -n $N create secret generic rv-db --from-file=password=/dev/stdin \
    --dry-run=client -o yaml | $K apply -f - >/dev/null
  unset P1 P2
  echo "== the Secret rv-db"
  $K -n $N rollout restart deploy/rv-api >/dev/null 2>&1 || true
fi

# the passwords of the reminders: in the Secret rv-remind (sms, smtp), never in the database or a file; asked with
# --remind (Enter: the one it has). Built here as YAML with base64, to kubectl on stdin: not in an argument
if [ "${2:-}" = --remind ]; then
  old() { $K -n $N get secret rv-remind -o "jsonpath={.data.$1}" 2>/dev/null || true; }
  read -rsp "Ο κωδικός του SMS Gateway (του κινητού· Enter: όπως είναι): " P1; echo
  read -rsp "Ο κωδικός του email (SMTP· Enter: όπως είναι): " P2; echo
  B1=$(old sms); B2=$(old smtp)
  [ -z "$P1" ] || B1=$(printf '%s' "$P1" | base64 -w0)
  [ -z "$P2" ] || B2=$(printf '%s' "$P2" | base64 -w0)
  unset P1 P2
  printf 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: rv-remind\n  namespace: %s\ntype: Opaque\ndata:\n  sms: "%s"\n  smtp: "%s"\n' \
    "$N" "$B1" "$B2" | $K apply -f - >/dev/null
  unset B1 B2
  echo "== the Secret rv-remind"
  $K -n $N rollout restart deploy/rv-api >/dev/null 2>&1 || true
fi

sed -e "s#@TAG@#$TAG#g" -e "s#@DB_URL@#$DB_URL#g" -e "s#@REMIND_MINUTES@#$REMIND_MINUTES#g" "$HERE/rv-api.yaml" | $K apply -f -
$K -n $N rollout status deploy/rv-api --timeout=300s
status
