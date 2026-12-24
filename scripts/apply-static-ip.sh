#!/usr/bin/env bash
# ==============================================================================
# NetMonitor IT — Penerapan IP Statis Ubuntu Server (Netplan)
# ==============================================================================
# Mengatur IP statis dengan aman:
#   - Memindahkan backup YAML Netplan lama ke /root/netplan-backup-<timestamp>
#     (DI LUAR /etc/netplan agar tidak dibaca ganda)
#   - Menonaktifkan network-config cloud-init agar tidak menimpa IP saat reboot
#   - Menggunakan `netplan try` (auto-rollback 120 detik) kecuali memakai --yes
#
# Contoh penggunaan:
#   sudo bash scripts/apply-static-ip.sh
#   sudo bash scripts/apply-static-ip.sh --iface enp0s3 --ip 10.71.32.10/24 --gateway 10.71.32.1
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
GENERATED_YAML="$REPO_DIR/infra/netplan/99-netmonitor-static-generated.yaml"

usage() {
  cat <<'EOF'
Penggunaan: sudo bash scripts/apply-static-ip.sh [opsi]

Opsi:
  --iface <nama>      Nama interface Ethernet (contoh: enp0s3)
  --ip <ip/prefix>    Alamat IP statis CIDR (contoh: 10.71.32.10/24)
  --gateway <ip>      Alamat gateway default (contoh: 10.71.32.1)
  --yes               Terapkan langsung dengan `netplan apply` (tanpa konfirmasi/try)
  -h, --help          Tampilkan bantuan ini
EOF
}

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  printf '[ERROR] Skrip ini harus dijalankan dengan sudo/root.\n' >&2
  printf 'Jalankan: sudo bash %s\n' "$0" >&2
  exit 1
fi

is_valid_ipv4() {
  local ip="$1"
  local IFS='.'
  local -a parts
  [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  read -r -a parts <<< "$ip"
  local p
  for p in "${parts[@]}"; do
    [ "$p" -ge 0 ] 2>/dev/null && [ "$p" -le 255 ] 2>/dev/null || return 1
  done
  return 0
}

is_valid_cidr() {
  local cidr="$1"
  local ip="${cidr%/*}"
  local prefix="${cidr#*/}"
  [ "$ip" != "$cidr" ] || return 1
  is_valid_ipv4 "$ip" || return 1
  [[ "$prefix" =~ ^[0-9]{1,2}$ ]] || return 1
  [ "$prefix" -ge 8 ] && [ "$prefix" -le 30 ]
}

# Deteksi interface fisik (abaikan lo, docker, bridge, veth, virbr, tun, tap)
IFACES=()
DEFAULT_IFACE=""
for path in /sys/class/net/*; do
  [ -e "$path" ] || continue
  name="$(basename "$path")"
  case "$name" in
    lo|docker*|br-*|veth*|virbr*|tun*|tap*) continue ;;
  esac
  IFACES+=("$name")
  if [ -z "$DEFAULT_IFACE" ]; then
    case "$name" in
      wl*) ;;
      *) DEFAULT_IFACE="$name" ;;
    esac
  fi
done
if [ -z "$DEFAULT_IFACE" ]; then
  if [ "${#IFACES[@]}" -gt 0 ]; then
    DEFAULT_IFACE="${IFACES[0]}"
  else
    DEFAULT_IFACE="enp0s3"
  fi
fi

# Baca default dari file hasil generate jika tersedia
DEFAULT_IP="10.71.32.10/24"
DEFAULT_GW="10.71.32.1"
if [ -f "$GENERATED_YAML" ]; then
  PARSED_IFACE="$(awk '/^    [a-zA-Z0-9_.-]+:/ {gsub(/^[ ]+|:$/, ""); print; exit}' "$GENERATED_YAML" || true)"
  PARSED_IP="$(awk '/^        - [0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+/ {print $2; exit}' "$GENERATED_YAML" || true)"
  PARSED_GW="$(awk '/^          via: [0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ {print $2; exit}' "$GENERATED_YAML" || true)"
  if [ -n "$PARSED_IFACE" ] && [ -d "/sys/class/net/$PARSED_IFACE" ]; then
    DEFAULT_IFACE="$PARSED_IFACE"
  fi
  [ -n "$PARSED_IP" ] && DEFAULT_IP="$PARSED_IP"
  [ -n "$PARSED_GW" ] && DEFAULT_GW="$PARSED_GW"
fi

IFACE_ARG=""
IP_ARG=""
GW_ARG=""
NON_INTERACTIVE="0"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --iface)
      [ "$#" -ge 2 ] || { printf '[ERROR] --iface membutuhkan nilai.\n' >&2; exit 1; }
      IFACE_ARG="$2"; shift 2 ;;
    --ip)
      [ "$#" -ge 2 ] || { printf '[ERROR] --ip membutuhkan nilai.\n' >&2; exit 1; }
      IP_ARG="$2"; shift 2 ;;
    --gateway)
      [ "$#" -ge 2 ] || { printf '[ERROR] --gateway membutuhkan nilai.\n' >&2; exit 1; }
      GW_ARG="$2"; shift 2 ;;
    --yes)
      NON_INTERACTIVE="1"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      printf '[ERROR] Opsi tidak dikenal: %s\n' "$1" >&2
      usage >&2
      exit 1 ;;
  esac
done

IFACE="${IFACE_ARG:-$DEFAULT_IFACE}"
STATIC_CIDR="${IP_ARG:-$DEFAULT_IP}"
GATEWAY_IP="${GW_ARG:-$DEFAULT_GW}"

if [ "$NON_INTERACTIVE" = "0" ]; then
  printf '=== Penerapan IP Statis Ubuntu Server (Netplan) ===\n'
  if [ "${#IFACES[@]}" -gt 0 ]; then
    printf 'Interface terdeteksi: %s\n' "${IFACES[*]}"
  fi
  if [ -z "$IFACE_ARG" ]; then
    read -r -p "Nama interface Ethernet [${IFACE}]: " input_iface
    IFACE="${input_iface:-$IFACE}"
  fi
  if [ -z "$IP_ARG" ]; then
    read -r -p "Alamat IP Statis CIDR [${STATIC_CIDR}]: " input_ip
    STATIC_CIDR="${input_ip:-$STATIC_CIDR}"
  fi
  if [ -z "$GW_ARG" ]; then
    read -r -p "Gateway Default [${GATEWAY_IP}]: " input_gw
    GATEWAY_IP="${input_gw:-$GATEWAY_IP}"
  fi
fi

if [ ! -d "/sys/class/net/$IFACE" ]; then
  printf '[ERROR] Interface "%s" tidak ditemukan di /sys/class/net/.\n' "$IFACE" >&2
  exit 1
fi
if ! is_valid_cidr "$STATIC_CIDR"; then
  printf '[ERROR] Format IP/prefix tidak valid: %s (contoh: 10.71.32.10/24)\n' "$STATIC_CIDR" >&2
  exit 1
fi
if ! is_valid_ipv4 "$GATEWAY_IP"; then
  printf '[ERROR] Format gateway tidak valid: %s (contoh: 10.71.32.1)\n' "$GATEWAY_IP" >&2
  exit 1
fi

printf '\nRingkasan yang akan diterapkan:\n'
printf '  Interface : %s\n' "$IFACE"
printf '  IP Statis : %s\n' "$STATIC_CIDR"
printf '  Gateway   : %s\n' "$GATEWAY_IP"
printf '  DNS       : 1.1.1.1, 8.8.8.8\n\n'

if [ "$NON_INTERACTIVE" = "0" ]; then
  read -r -p "Lanjutkan membuat backup dan menerapkan konfigurasi Netplan ini? [y/N]: " confirm
  case "$confirm" in
    y|Y|yes|YES) ;;
    *) printf '[INFO] Dibatalkan.\n'; exit 0 ;;
  esac
fi

# Backup di luar /etc/netplan agar tidak ikut dibaca ganda oleh Netplan
BACKUP_DIR="/root/netplan-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
shopt -s nullglob
OLD_FILES=(/etc/netplan/*.yaml /etc/netplan/*.yml)
shopt -u nullglob
if [ "${#OLD_FILES[@]}" -gt 0 ]; then
  mv "${OLD_FILES[@]}" "$BACKUP_DIR/"
  printf '[OK] %d file Netplan lama dipindahkan ke %s\n' "${#OLD_FILES[@]}" "$BACKUP_DIR"
else
  printf '[INFO] Tidak ada file Netplan lama di /etc/netplan/ (folder backup: %s)\n' "$BACKUP_DIR"
fi

# Nonaktifkan konfigurasi jaringan cloud-init agar IP statis tidak tertimpa saat reboot
if [ -d /etc/cloud ]; then
  mkdir -p /etc/cloud/cloud.cfg.d
  printf 'network: {config: disabled}\n' > /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg
  printf '[OK] Konfigurasi jaringan cloud-init dinonaktifkan (/etc/cloud/cloud.cfg.d/99-disable-network-config.cfg).\n'
fi

cat > /etc/netplan/99-netmonitor-static.yaml <<EOF
network:
  version: 2
  ethernets:
    ${IFACE}:
      dhcp4: false
      addresses:
        - ${STATIC_CIDR}
      routes:
        - to: default
          via: ${GATEWAY_IP}
      nameservers:
        addresses:
          - 1.1.1.1
          - 8.8.8.8
EOF
chmod 600 /etc/netplan/99-netmonitor-static.yaml
printf '[OK] Ditulis /etc/netplan/99-netmonitor-static.yaml (permission 600).\n'

if [ "$NON_INTERACTIVE" = "1" ]; then
  netplan apply
else
  printf '[INFO] Menjalankan `netplan try` (otomatis rollback dalam 120 detik jika tidak dikonfirmasi).\n'
  printf '[INFO] Jika koneksi aman, tekan Enter untuk menyimpan konfigurasi.\n'
  netplan try
fi

printf '\n=== Status Interface & Tes Gateway ===\n'
ip -br a
echo
ping -c 2 -W 2 "$GATEWAY_IP" || printf '[PERINGATAN] Ping ke gateway %s belum berhasil — periksa koneksi kabel LAN / port VLAN 10.\n' "$GATEWAY_IP"
