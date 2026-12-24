#!/usr/bin/env bash
# ==============================================================================
# NetMonitor IT — Auto-Setup Ubuntu Server (VirtualBox Opsi A: Bridged LAN)
# ==============================================================================
# Menyiapkan server Ubuntu 22.04/24.04 LTS secara otomatis & idempoten:
#   1. Zona waktu Asia/Jakarta + NTP + swap 2 GB (jika RAM < 3.5 GB)
#   2. Paket prasyarat + Docker Engine & Docker Compose v2
#   3. Membebaskan port 53 dari systemd-resolved stub listener
#   4. Menulis .env, update konfigurasi FreeRADIUS/PostgreSQL, dan generate
#      file MikroTik .rsc + template Netplan IP statis (tanpa memutus jaringan)
#   5. Build & jalankan stack Docker Compose + cek /api/health
#   6. Mengatur firewall UFW dengan aman (OpenSSH diizinkan terlebih dahulu)
#
# Jalankan:
#   sudo bash scripts/setup-ubuntu-vbox.sh
# ==============================================================================
set -euo pipefail

# Warna output terminal
if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_BLUE=$'\033[1;34m'
  C_GREEN=$'\033[1;32m'
  C_YELLOW=$'\033[1;33m'
  C_RED=$'\033[1;31m'
  C_BOLD=$'\033[1m'
else
  C_RESET=''
  C_BLUE=''
  C_GREEN=''
  C_YELLOW=''
  C_RED=''
  C_BOLD=''
fi

info()    { printf '%s[INFO]%s %s\n' "$C_BLUE" "$C_RESET" "$*"; }
ok()      { printf '%s[OK]%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn()    { printf '%s[PERINGATAN]%s %s\n' "$C_YELLOW" "$C_RESET" "$*"; }
err()     { printf '%s[ERROR]%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; }
section() { printf '\n%s=== %s ===%s\n' "$C_BOLD" "$*" "$C_RESET"; }

# ------------------------------------------------------------------------------
# Validasi awal
# ------------------------------------------------------------------------------
if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  err "Skrip ini harus dijalankan dengan sudo/root."
  printf 'Jalankan: sudo bash %s\n' "$0" >&2
  exit 1
fi

if [ "$(uname -s)" != "Linux" ]; then
  err "Skrip ini hanya untuk Ubuntu Server (Linux)."
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_USER="${SUDO_USER:-$USER}"

if [ ! -f "$REPO_DIR/docker-compose.yml" ] || [ ! -f "$REPO_DIR/.env.example" ]; then
  err "File docker-compose.yml atau .env.example tidak ditemukan di $REPO_DIR"
  err "Pastikan Anda menjalankan skrip dari dalam repositori NetMonitor."
  exit 1
fi

case "$REPO_DIR" in
  /media/sf_*|/mnt/hgfs/*)
    err "Repositori berada di Shared Folder ($REPO_DIR)."
    err "Database PostgreSQL & AdGuard sering mengalami error permission/locking di vboxsf."
    err "Salin proyek terlebih dahulu ke disk Linux asli, misalnya /opt/netmonitor:"
    printf '  sudo mkdir -p /opt/netmonitor && sudo cp -a "%s/." /opt/netmonitor/\n' "$REPO_DIR" >&2
    printf '  sudo chown -R "%s:%s" /opt/netmonitor\n' "$TARGET_USER" "$TARGET_USER" >&2
    exit 1
    ;;
esac

if command -v findmnt >/dev/null 2>&1; then
  FS_TYPE="$(findmnt -n -o FSTYPE --target "$REPO_DIR" 2>/dev/null || true)"
  if [ "$FS_TYPE" = "vboxsf" ]; then
    err "Filesystem di $REPO_DIR bertipe vboxsf (VirtualBox Shared Folder)."
    err "Pindahkan proyek ke disk Linux asli seperti /opt/netmonitor sebelum melanjutkan."
    exit 1
  fi
fi

# ------------------------------------------------------------------------------
# Helper generator & validator
# ------------------------------------------------------------------------------
gen_alnum() {
  local len="${1:-24}"
  local out=""
  while [ "${#out}" -lt "$len" ]; do
    out="${out}$(head -c 128 /dev/urandom | tr -dc 'A-Za-z0-9' || true)"
  done
  printf '%s' "${out:0:$len}"
}

gen_hex() {
  local bytes="${1:-24}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    od -An -N"$bytes" -tx1 /dev/urandom | tr -d ' \n'
  fi
}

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
  [ "$prefix" -ge 0 ] && [ "$prefix" -le 32 ]
}

is_safe_strict_secret() {
  local val="$1"
  [ -n "$val" ] || return 1
  # Tolak spasi/whitespace serta karakter khusus URI/SQL/conf/.env/rsc
  if [[ "$val" =~ [[:space:]\$\'\"\\@/:?#] ]]; then
    return 1
  fi
  return 0
}

is_safe_env_password() {
  local val="$1"
  [ -n "$val" ] || return 1
  # Tolak $ dan CR/LF agar tidak diekspansi oleh Docker Compose .env
  if [[ "$val" == *'$'* || "$val" == *$'\n'* || "$val" == *$'\r'* ]]; then
    return 1
  fi
  return 0
}

prompt_with_default() {
  local var_name="$1"
  local label="$2"
  local default_val="$3"
  local validator="${4:-}"
  local err_msg="${5:-Nilai tidak valid.}"
  local input=""

  while true; do
    read -r -p "${label} [${default_val}]: " input
    input="${input:-$default_val}"
    if [ -z "$validator" ] || "$validator" "$input"; then
      printf -v "$var_name" '%s' "$input"
      return 0
    fi
    warn "$err_msg"
  done
}

prompt_secret() {
  local var_name="$1"
  local label="$2"
  local validator="$3"
  local err_msg="$4"
  local auto_len="${5:-24}"
  local input=""

  while true; do
    read -r -p "${label} [Enter = auto-generate ${auto_len} karakter]: " input
    if [ -z "$input" ]; then
      input="$(gen_alnum "$auto_len")"
      printf -v "$var_name" '%s' "$input"
      return 0
    fi
    if "$validator" "$input"; then
      printf -v "$var_name" '%s' "$input"
      return 0
    fi
    warn "$err_msg"
  done
}

prompt_yes_no() {
  local label="$1"
  local default_yn="$2"
  local reply=""
  local hint="[y/N]"
  if [ "$default_yn" = "Y" ]; then
    hint="[Y/n]"
  fi
  read -r -p "${label} ${hint}: " reply
  reply="${reply:-$default_yn}"
  case "$reply" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

detect_primary_iface() {
  local iface name first_any=""
  for iface in /sys/class/net/*; do
    [ -e "$iface" ] || continue
    name="$(basename "$iface")"
    case "$name" in
      lo|docker*|br-*|veth*|virbr*|tun*|tap*) continue ;;
    esac
    case "$name" in
      wl*)
        if [ -z "$first_any" ]; then
          first_any="$name"
        fi
        ;;
      *)
        printf '%s' "$name"
        return 0
        ;;
    esac
  done
  if [ -n "$first_any" ]; then
    printf '%s' "$first_any"
  else
    printf 'enp0s3'
  fi
}

is_valid_prefix() {
  local p="$1"
  [[ "$p" =~ ^[0-9]{1,2}$ ]] && [ "$p" -ge 8 ] && [ "$p" -le 30 ]
}

is_valid_nonempty_simple() {
  local val="$1"
  [ -n "$val" ] && ! [[ "$val" =~ [[:space:]\$] ]]
}

# ------------------------------------------------------------------------------
# Banner & Input Interaktif
# ------------------------------------------------------------------------------
section "NetMonitor IT — Auto-Setup Ubuntu Server (VirtualBox Opsi A)"
info "Direktori proyek : $REPO_DIR"
info "User pemilik     : $TARGET_USER"
info "Tekan Enter untuk memakai nilai default (direkomendasikan)."
echo

DEFAULT_IFACE="$(detect_primary_iface)"
CURRENT_IPS="$(ip -4 -br addr show 2>/dev/null | awk '$1 !~ /^(lo|docker|br-|veth)/ {print $1 ": " $3}' | paste -sd ', ' - || true)"
if [ -n "$CURRENT_IPS" ]; then
  info "IP VM saat ini   : $CURRENT_IPS"
fi
echo

prompt_with_default SERVER_IP     "IP Statis VM Ubuntu (VLAN 10 Mgmt)" "10.71.32.10" is_valid_ipv4 "Masukkan alamat IPv4 yang valid (contoh: 10.71.32.10)."
prompt_with_default SERVER_PREFIX "Prefix Subnet Server (CIDR)"        "24"          is_valid_prefix "Masukkan angka prefix antara 8 sampai 30."
prompt_with_default GATEWAY_IP    "Gateway Jaringan (IP VLAN 10)"      "10.71.32.1"  is_valid_ipv4 "Masukkan alamat IPv4 gateway yang valid."
prompt_with_default MIKROTIK_IP   "IP MikroTik RB3011 (NAS RADIUS)"    "$GATEWAY_IP" is_valid_ipv4 "Masukkan alamat IPv4 MikroTik yang valid."

prompt_with_default MGMT_SUBNET      "Subnet VLAN 10 Management / IT (Infra)"       "10.71.32.0/24"   is_valid_cidr "Masukkan format CIDR yang valid (contoh: 10.71.32.0/24)."
prompt_with_default MGMT_POOL_SUBNET "Subnet Pool Hotspot Role MGMT (pool-vlan10)"  "10.71.33.0/24"   is_valid_cidr "Masukkan format CIDR yang valid (contoh: 10.71.33.0/24)."
prompt_with_default BOD_SUBNET       "Subnet Pool Role BOD (pool-vlan20)"           "10.50.22.0/24"   is_valid_cidr "Masukkan format CIDR yang valid (contoh: 10.50.22.0/24)."
prompt_with_default GUEST_SUBNET     "Subnet Pool Role Guest (pool-vlan99)"         "192.168.22.0/24" is_valid_cidr "Masukkan format CIDR yang valid (contoh: 192.168.22.0/24)."

echo
prompt_with_default DEFAULT_ADMIN_EMAIL "Email Admin Dashboard Awal" "admin@company.local" is_valid_nonempty_simple "Email tidak boleh kosong atau mengandung spasi / karakter $."
prompt_secret DEFAULT_ADMIN_PASSWORD "Password Admin Dashboard Awal" is_safe_env_password "Password tidak boleh kosong atau mengandung karakter $." 16

echo
prompt_with_default ADGUARD_USERNAME "Username AdGuard Home" "admin" is_valid_nonempty_simple "Username tidak boleh kosong atau mengandung spasi / karakter $."
prompt_secret ADGUARD_PASSWORD "Password AdGuard Home" is_safe_env_password "Password tidak boleh kosong atau mengandung karakter $." 16

echo
prompt_secret POSTGRES_PASSWORD "Password PostgreSQL (user: radius)" is_safe_strict_secret \
  "Tidak boleh kosong atau mengandung spasi dan karakter: \$ ' \" \\ @ / : ? #" 24
prompt_secret MIKROTIK_RADIUS_SECRET "RADIUS Shared Secret (MikroTik)" is_safe_strict_secret \
  "Tidak boleh kosong atau mengandung spasi dan karakter: \$ ' \" \\ @ / : ? #" 24

JWT_SECRET="$(gen_hex 24)"

SETUP_UFW="N"
if prompt_yes_no "Aktifkan & konfigurasi firewall UFW sekarang (OpenSSH diizinkan dulu)?" "Y"; then
  SETUP_UFW="Y"
fi

# ------------------------------------------------------------------------------
# Tahap 1 — Timezone, NTP & Swap VM
# ------------------------------------------------------------------------------
section "Tahap 1/6 — Timezone, NTP & Pemeriksaan RAM/Swap"
if command -v timedatectl >/dev/null 2>&1; then
  timedatectl set-timezone Asia/Jakarta || warn "Gagal mengatur timezone ke Asia/Jakarta."
  timedatectl set-ntp true || warn "Gagal mengaktifkan NTP."
  ok "Timezone disetel ke Asia/Jakarta & NTP diaktifkan."
else
  warn "timedatectl tidak ditemukan, melewati pengaturan timezone/NTP."
fi

MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
SWAP_TOTAL_KB="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
MEM_TOTAL_MB="$((MEM_TOTAL_KB / 1024))"
SWAP_TOTAL_MB="$((SWAP_TOTAL_KB / 1024))"
info "RAM terdeteksi: ${MEM_TOTAL_MB} MB | Swap saat ini: ${SWAP_TOTAL_MB} MB"

if [ "$MEM_TOTAL_MB" -lt 3500 ] && [ "$SWAP_TOTAL_MB" -lt 1024 ]; then
  if [ ! -f /swapfile ]; then
    info "RAM < 3.5 GB — membuat /swapfile 2 GB agar build Nuxt 3 di Docker tidak OOM..."
    if ! fallocate -l 2G /swapfile 2>/dev/null; then
      dd if=/dev/zero of=/swapfile bs=1M count=2048 status=progress
    fi
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    if ! grep -q '^/swapfile[[:space:]]' /etc/fstab 2>/dev/null; then
      printf '/swapfile none swap sw 0 0\n' >> /etc/fstab
    fi
    ok "Swap 2 GB berhasil dibuat dan diaktifkan."
  else
    warn "/swapfile sudah ada tetapi belum aktif; mencoba swapon /swapfile..."
    swapon /swapfile || warn "Gagal mengaktifkan /swapfile yang sudah ada."
  fi
else
  ok "RAM/Swap mencukupi untuk proses build Docker."
fi

# ------------------------------------------------------------------------------
# Tahap 2 — Paket Prasyarat & Docker Engine
# ------------------------------------------------------------------------------
section "Tahap 2/6 — Paket Prasyarat & Docker Compose"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl git ufw openssl python3

if ! command -v docker >/dev/null 2>&1; then
  info "Docker belum terpasang. Mengunduh & memasang Docker Engine..."
  curl -fsSL https://get.docker.com | sh
  ok "Docker Engine berhasil dipasang."
else
  ok "Docker sudah terpasang: $(docker --version)"
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl enable --now docker || warn "Gagal menjalankan systemctl enable --now docker."
fi

if ! docker compose version >/dev/null 2>&1; then
  info "Plugin docker compose belum tersedia. Memasang docker-compose-plugin..."
  apt-get install -y docker-compose-plugin
fi
ok "Docker Compose siap: $(docker compose version)"

if [ -n "$TARGET_USER" ] && id "$TARGET_USER" >/dev/null 2>&1 && [ "$TARGET_USER" != "root" ]; then
  usermod -aG docker "$TARGET_USER" || true
  ok "User '$TARGET_USER' ditambahkan ke grup docker (berlaku penuh setelah login ulang)."
fi

# ------------------------------------------------------------------------------
# Tahap 3 — Bebaskan Port 53 dari systemd-resolved
# ------------------------------------------------------------------------------
section "Tahap 3/6 — Membebaskan Port 53 untuk AdGuard Home"
if [ -f /etc/systemd/resolved.conf ]; then
  if grep -Eq '^[#]?[[:space:]]*DNSStubListener=' /etc/systemd/resolved.conf; then
    sed -i -E 's/^[#]?[[:space:]]*DNSStubListener=.*/DNSStubListener=no/' /etc/systemd/resolved.conf
  elif grep -q '^\[Resolve\]' /etc/systemd/resolved.conf; then
    sed -i '/^\[Resolve\]/a DNSStubListener=no' /etc/systemd/resolved.conf
  else
    printf '\n[Resolve]\nDNSStubListener=no\n' >> /etc/systemd/resolved.conf
  fi
  if command -v systemctl >/dev/null 2>&1; then
    systemctl restart systemd-resolved || warn "Gagal me-restart systemd-resolved."
  fi
  if [ -f /run/systemd/resolve/resolv.conf ]; then
    ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf
  fi
  ok "systemd-resolved DNSStubListener dinonaktifkan."
else
  info "/etc/systemd/resolved.conf tidak ditemukan, melewati penonaktifan DNSStubListener."
fi

PORT53_CHECK="$(ss -tulpn 2>/dev/null | grep -E ':53\b' || true)"
if [ -n "$PORT53_CHECK" ]; then
  if echo "$PORT53_CHECK" | grep -qv 'docker-proxy'; then
    warn "Port 53 masih digunakan oleh proses lain:"
    printf '%s\n' "$PORT53_CHECK"
    warn "Container AdGuard Home mungkin gagal start jika proses di atas bukan AdGuard."
  else
    info "Port 53 sudah digunakan oleh docker-proxy (kemungkinan AdGuard sudah berjalan)."
  fi
else
  ok "Port 53 bebas dan siap dipakai AdGuard Home."
fi

# ------------------------------------------------------------------------------
# Tahap 4 — Tulis .env & Perbarui File Konfigurasi secara Idempoten
# ------------------------------------------------------------------------------
section "Tahap 4/6 — Menulis .env, Konfigurasi FreeRADIUS, PostgreSQL, MikroTik & Netplan"

ADGUARD_DIR_CREATED="0"
if [ ! -d "$REPO_DIR/infra/adguard/work" ] || [ ! -d "$REPO_DIR/infra/adguard/conf" ]; then
  ADGUARD_DIR_CREATED="1"
fi
mkdir -p "$REPO_DIR/infra/adguard/work" "$REPO_DIR/infra/adguard/conf" "$REPO_DIR/infra/netplan"

cat > "$REPO_DIR/.env" <<EOF
# ==============================================================================
# NetMonitor IT — Konfigurasi Produksi Ubuntu VirtualBox (Opsi A: Bridged LAN)
# Dibuat otomatis oleh scripts/setup-ubuntu-vbox.sh
# ==============================================================================

# --- Database Driver ---
DB_DRIVER=postgres
SQLITE_PATH=./data/netmonitor.sqlite
DATABASE_URL=postgres://radius:${POSTGRES_PASSWORD}@postgres:5432/radius

# --- Postgres (dipakai oleh docker-compose.yml) ---
POSTGRES_DB=radius
POSTGRES_USER=radius
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}

# --- Backend Server ---
PORT=4000
JWT_SECRET=${JWT_SECRET}
CORS_ORIGIN=http://${SERVER_IP}:3000

# --- Akun Admin IT Awal (seed otomatis jika belum ada) ---
DEFAULT_ADMIN_EMAIL=${DEFAULT_ADMIN_EMAIL}
DEFAULT_ADMIN_PASSWORD=${DEFAULT_ADMIN_PASSWORD}

# --- Demo Mode (false untuk produksi) ---
DEMO_MODE=false

# --- AdGuard Home API ---
ADGUARD_URL=http://adguard:80
ADGUARD_USERNAME=${ADGUARD_USERNAME}
ADGUARD_PASSWORD=${ADGUARD_PASSWORD}
ADGUARD_SYNC_INTERVAL_SEC=30

# --- MikroTik RB3011UiAS-RM CoA (RFC 5176 Disconnect) ---
MIKROTIK_COA_ENABLED=true
MIKROTIK_NAS_IP=${MIKROTIK_IP}
MIKROTIK_RADIUS_SECRET=${MIKROTIK_RADIUS_SECRET}
MIKROTIK_COA_PORT=3799

# --- Frontend (Nuxt 3) ---
NUXT_PUBLIC_API_BASE=http://${SERVER_IP}:4000
EOF
chmod 600 "$REPO_DIR/.env"
ok "File .env berhasil ditulis (permission 600)."

NM_REPO_DIR="$REPO_DIR" \
NM_SERVER_IP="$SERVER_IP" \
NM_SERVER_PREFIX="$SERVER_PREFIX" \
NM_GATEWAY_IP="$GATEWAY_IP" \
NM_MIKROTIK_IP="$MIKROTIK_IP" \
NM_POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
NM_RADIUS_SECRET="$MIKROTIK_RADIUS_SECRET" \
NM_IFACE="$DEFAULT_IFACE" \
python3 - <<'PYEOF'
import os
import re
from pathlib import Path

repo_dir = Path(os.environ["NM_REPO_DIR"])
server_ip = os.environ["NM_SERVER_IP"]
server_prefix = os.environ["NM_SERVER_PREFIX"]
gateway_ip = os.environ["NM_GATEWAY_IP"]
mikrotik_ip = os.environ["NM_MIKROTIK_IP"]
pg_password = os.environ["NM_POSTGRES_PASSWORD"]
radius_secret = os.environ["NM_RADIUS_SECRET"]
iface = os.environ["NM_IFACE"]

def write_lf(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)

# 1. infra/freeradius/mods-enabled/sql
sql_path = repo_dir / "infra" / "freeradius" / "mods-enabled" / "sql"
sql_text = sql_path.read_text(encoding="utf-8")
sql_new, count = re.subn(
    r'^([ \t]*password[ \t]*=[ \t]*)"[^"]*"',
    lambda m: f'{m.group(1)}"{pg_password}"',
    sql_text,
    flags=re.MULTILINE,
)
if count != 1:
    raise RuntimeError(f"Gagal memperbarui password pada {sql_path} (ditemukan {count} baris).")
write_lf(sql_path, sql_new)

# 2. infra/freeradius/clients.conf (hanya blok client mikrotik-rb3011)
clients_path = repo_dir / "infra" / "freeradius" / "clients.conf"
clients_text = clients_path.read_text(encoding="utf-8")

def update_rb3011_block(match: re.Match) -> str:
    head, body, tail = match.group(1), match.group(2), match.group(3)
    body, c_ip = re.subn(
        r'^([ \t]*ipaddr[ \t]*=[ \t]*)\S+',
        lambda m: f'{m.group(1)}{mikrotik_ip}',
        body,
        flags=re.MULTILINE,
    )
    body, c_sec = re.subn(
        r'^([ \t]*secret[ \t]*=[ \t]*)\S+',
        lambda m: f'{m.group(1)}{radius_secret}',
        body,
        flags=re.MULTILINE,
    )
    if c_ip != 1 or c_sec != 1:
        raise RuntimeError(
            f"Struktur blok client mikrotik-rb3011 tidak sesuai (ipaddr={c_ip}, secret={c_sec})."
        )
    return head + body + tail

clients_new, c_blk = re.subn(
    r'^(client[ \t]+mikrotik-rb3011[ \t]*\{)(.*?)(^\})',
    update_rb3011_block,
    clients_text,
    flags=re.MULTILINE | re.DOTALL,
)
if c_blk != 1:
    raise RuntimeError(f"Blok client mikrotik-rb3011 tidak ditemukan di {clients_path} (ditemukan {c_blk}).")
write_lf(clients_path, clients_new)

# 3. infra/postgres/init.sql (baris INSERT INTO nas untuk rb3011-main)
init_path = repo_dir / "infra" / "postgres" / "init.sql"
init_text = init_path.read_text(encoding="utf-8")
init_new, c_nas = re.subn(
    r"(VALUES\s*\(\s*')[^']*(',\s*'rb3011-main',\s*'other',\s*')[^']*(',\s*'MikroTik RB3011UiAS-RM RouterOS v7'\s*\))",
    lambda m: f"{m.group(1)}{mikrotik_ip}{m.group(2)}{radius_secret}{m.group(3)}",
    init_text,
)
if c_nas != 1:
    raise RuntimeError(f"Baris INSERT INTO nas rb3011-main tidak ditemukan di {init_path} (ditemukan {c_nas}).")
write_lf(init_path, init_new)

# 4. Generate mikrotik/rb3011-ros7-generated.rsc (single-pass replace)
rsc_src_path = repo_dir / "mikrotik" / "rb3011-ros7-setup.rsc"
rsc_out_path = repo_dir / "mikrotik" / "rb3011-ros7-generated.rsc"
rsc_text = rsc_src_path.read_text(encoding="utf-8")
replacements = {
    "10.71.32.10": server_ip,
    "10.71.32.1": mikrotik_ip,
    "ChangeMeRadiusSecret": radius_secret,
}
pattern = re.compile(
    r"(?<![0-9.])10\.71\.32\.10(?![0-9.])|(?<![0-9.])10\.71\.32\.1(?![0-9.])|ChangeMeRadiusSecret"
)
rsc_new = pattern.sub(lambda m: replacements[m.group(0)], rsc_text)
write_lf(rsc_out_path, rsc_new)
os.chmod(rsc_out_path, 0o600)

# 5. Generate template Netplan infra/netplan/99-netmonitor-static-generated.yaml
netplan_path = repo_dir / "infra" / "netplan" / "99-netmonitor-static-generated.yaml"
netplan_text = f"""# Template Netplan IP Statis — NetMonitor IT (VirtualBox Opsi A)
# Terapkan dengan: sudo bash scripts/apply-static-ip.sh
network:
  version: 2
  ethernets:
    {iface}:
      dhcp4: false
      addresses:
        - {server_ip}/{server_prefix}
      routes:
        - to: default
          via: {gateway_ip}
      nameservers:
        addresses:
          - 1.1.1.1
          - 8.8.8.8
"""
write_lf(netplan_path, netplan_text)
PYEOF

ok "infra/freeradius/mods-enabled/sql diperbarui."
ok "infra/freeradius/clients.conf (mikrotik-rb3011) diperbarui."
ok "infra/postgres/init.sql (tabel nas) diperbarui."
ok "mikrotik/rb3011-ros7-generated.rsc berhasil dibuat (permission 600)."
ok "infra/netplan/99-netmonitor-static-generated.yaml berhasil dibuat (NIC: $DEFAULT_IFACE)."

if [ -n "$TARGET_USER" ] && id "$TARGET_USER" >/dev/null 2>&1; then
  chown "$TARGET_USER:$TARGET_USER" \
    "$REPO_DIR/.env" \
    "$REPO_DIR/infra/freeradius/mods-enabled/sql" \
    "$REPO_DIR/infra/freeradius/clients.conf" \
    "$REPO_DIR/infra/postgres/init.sql" \
    "$REPO_DIR/mikrotik/rb3011-ros7-generated.rsc"
  chown -R "$TARGET_USER:$TARGET_USER" "$REPO_DIR/infra/netplan"
  if [ "$ADGUARD_DIR_CREATED" = "1" ]; then
    chown -R "$TARGET_USER:$TARGET_USER" "$REPO_DIR/infra/adguard"
  fi
fi

# ------------------------------------------------------------------------------
# Tahap 5 — Build & Jalankan Stack Docker Compose
# ------------------------------------------------------------------------------
section "Tahap 5/6 — Build & Menjalankan Stack Docker Compose"

EXISTING_PG_VOL="$(docker volume ls -q --filter name=postgres_data 2>/dev/null || true)"
if [ -n "$EXISTING_PG_VOL" ]; then
  warn "Volume PostgreSQL lama terdeteksi ($EXISTING_PG_VOL)."
  warn "File infra/postgres/init.sql & POSTGRES_PASSWORD HANYA otomatis diterapkan saat volume baru kosong."
  warn "Jika Anda mengganti password DB atau ingin menginisialisasi ulang dari nol, jalankan:"
  printf '  cd "%s" && docker compose down -v && docker compose up -d --build\n' "$REPO_DIR"
fi

info "Menjalankan docker compose up -d --build (build awal bisa memakan waktu 2-5 menit)..."
(cd "$REPO_DIR" && docker compose up -d --build)

info "Menunggu API backend sehat di http://127.0.0.1:4000/api/health (maksimal 60 detik)..."
HEALTH_OK="0"
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:4000/api/health >/dev/null 2>&1; then
    HEALTH_OK="1"
    break
  fi
  sleep 3
done

if [ "$HEALTH_OK" = "1" ]; then
  HEALTH_BODY="$(curl -fsS http://127.0.0.1:4000/api/health || true)"
  ok "Backend API sehat: $HEALTH_BODY"
else
  warn "Backend API belum merespons dalam 60 detik."
  warn "Periksa log dengan: docker compose logs -f backend postgres freeradius"
fi

echo
(cd "$REPO_DIR" && docker compose ps)

# ------------------------------------------------------------------------------
# Tahap 6 — Firewall UFW Aman
# ------------------------------------------------------------------------------
section "Tahap 6/6 — Konfigurasi Firewall UFW"
TEMP_SSH_CLIENT_IP=""
if [ "$SETUP_UFW" = "Y" ]; then
  # WAJIB izinkan SSH terlebih dahulu sebelum ufw enable agar tidak terkunci!
  ufw allow OpenSSH
  ufw allow from "$MIKROTIK_IP" to any port 1812 proto udp comment "RADIUS Auth RB3011"
  ufw allow from "$MIKROTIK_IP" to any port 1813 proto udp comment "RADIUS Acct RB3011"
  ufw allow from "$MGMT_SUBNET" to any port 53 comment "AdGuard DNS VLAN 10 Infra"
  ufw allow from "$MGMT_POOL_SUBNET" to any port 53 comment "AdGuard DNS Pool Role MGMT"
  ufw allow from "$BOD_SUBNET" to any port 53 comment "AdGuard DNS Pool Role BOD"
  ufw allow from "$GUEST_SUBNET" to any port 53 comment "AdGuard DNS Pool Role Guest"
  ufw allow from "$MGMT_SUBNET" to any port 3000 proto tcp comment "NetMonitor Web UI (Infra)"
  ufw allow from "$MGMT_POOL_SUBNET" to any port 3000 proto tcp comment "NetMonitor Web UI (Pool MGMT)"
  ufw allow from "$MGMT_SUBNET" to any port 4000 proto tcp comment "NetMonitor Backend API (Infra)"
  ufw allow from "$MGMT_POOL_SUBNET" to any port 4000 proto tcp comment "NetMonitor Backend API (Pool MGMT)"
  ufw allow from "$MGMT_SUBNET" to any port 8080 proto tcp comment "AdGuard Home Web UI (Infra)"
  ufw allow from "$MGMT_POOL_SUBNET" to any port 8080 proto tcp comment "AdGuard Home Web UI (Pool MGMT)"
  ufw allow from "$MGMT_SUBNET" to any port 3001 proto tcp comment "AdGuard Setup Wizard (hapus setelah selesai)"

  if [ -n "${SSH_CLIENT:-}" ]; then
    CLIENT_IP="${SSH_CLIENT%% *}"
    if is_valid_ipv4 "$CLIENT_IP"; then
      IS_OUTSIDE="$(NM_IP="$CLIENT_IP" NM_NET="$MGMT_SUBNET" python3 - <<'PYEOF'
import ipaddress, os
ip = ipaddress.ip_address(os.environ["NM_IP"])
net = ipaddress.ip_network(os.environ["NM_NET"], strict=False)
print("yes" if ip not in net else "no")
PYEOF
)"
      if [ "$IS_OUTSIDE" = "yes" ]; then
        TEMP_SSH_CLIENT_IP="$CLIENT_IP"
        ufw allow from "$TEMP_SSH_CLIENT_IP" to any port 3000 proto tcp comment "Akses sementara setup"
        ufw allow from "$TEMP_SSH_CLIENT_IP" to any port 4000 proto tcp comment "Akses sementara setup"
        ufw allow from "$TEMP_SSH_CLIENT_IP" to any port 3001 proto tcp comment "Akses sementara setup"
        ufw allow from "$TEMP_SSH_CLIENT_IP" to any port 8080 proto tcp comment "Akses sementara setup"
        warn "IP SSH Anda ($TEMP_SSH_CLIENT_IP) berada di luar $MGMT_SUBNET."
        warn "Akses sementara ke port 3000,4000,3001,8080/tcp dibuka untuk $TEMP_SSH_CLIENT_IP."
      fi
    fi
  fi

  ufw --force enable
  ok "UFW aktif dengan OpenSSH diizinkan."
else
  info "Konfigurasi UFW dilewati sesuai pilihan Anda."
fi

# ------------------------------------------------------------------------------
# Ringkasan Akhir
# ------------------------------------------------------------------------------
section "SELESAI — Ringkasan Deployment NetMonitor IT"
cat <<EOF
${C_BOLD}Akses Layanan (setelah VM memakai IP ${SERVER_IP}):${C_RESET}
  Dashboard NetMonitor  : http://${SERVER_IP}:3000
  Health Check API      : http://${SERVER_IP}:4000/api/health
  Wizard AdGuard Awal   : http://${SERVER_IP}:3001
  Web UI AdGuard Home   : http://${SERVER_IP}:8080

${C_BOLD}Kredensial (SIMPAN DI TEMPAT AMAN!):${C_RESET}
  Dashboard Admin Email : ${DEFAULT_ADMIN_EMAIL}
  Dashboard Admin Pass  : ${DEFAULT_ADMIN_PASSWORD}
  AdGuard Home Username : ${ADGUARD_USERNAME}
  AdGuard Home Password : ${ADGUARD_PASSWORD}
  PostgreSQL User / DB  : radius / radius
  PostgreSQL Password   : ${POSTGRES_PASSWORD}
  MikroTik RADIUS Secret: ${MIKROTIK_RADIUS_SECRET}

${C_BOLD}File Konfigurasi yang Dihasilkan:${C_RESET}
  Environment Docker    : ${REPO_DIR}/.env
  Skrip MikroTik RB3011 : ${REPO_DIR}/mikrotik/rb3011-ros7-generated.rsc
  Template Netplan      : ${REPO_DIR}/infra/netplan/99-netmonitor-static-generated.yaml

${C_BOLD}Langkah Berikutnya:${C_RESET}
  1. Jika VM masih di subnet DHCP sementara, pindahkan kabel LAN ke port VLAN 10
     (ether3 MikroTik), lalu terapkan IP statis ${SERVER_IP}/${SERVER_PREFIX} dengan:
       sudo bash scripts/apply-static-ip.sh
  2. Buka http://${SERVER_IP}:3001 untuk menyelesaikan wizard AdGuard Home:
       - Listening interface: All interfaces | DNS port: 53 | Web UI port: 80
       - Gunakan username/password AdGuard di atas
       - Setelah selesai, Settings -> DNS settings -> MATIKAN "Anonymize client IP"
       - Settings -> General settings -> PASTIKAN "Enable query log" aktif
  3. Tutup port wizard AdGuard (3001) setelah setup selesai:
       sudo ufw delete allow from ${MGMT_SUBNET} to any port 3001 proto tcp
EOF

if [ -n "$TEMP_SSH_CLIENT_IP" ]; then
  cat <<EOF
     (Hapus juga rule sementara untuk ${TEMP_SSH_CLIENT_IP} setelah pindah ke VLAN 10:)
       sudo ufw delete allow from ${TEMP_SSH_CLIENT_IP} to any port 3000 proto tcp
       sudo ufw delete allow from ${TEMP_SSH_CLIENT_IP} to any port 4000 proto tcp
       sudo ufw delete allow from ${TEMP_SSH_CLIENT_IP} to any port 3001 proto tcp
       sudo ufw delete allow from ${TEMP_SSH_CLIENT_IP} to any port 8080 proto tcp
EOF
fi

cat <<EOF
  4. Terapkan file ${REPO_DIR}/mikrotik/rb3011-ros7-generated.rsc ke MikroTik
     RB3011 melalui port darurat off-bridge (ether10).
  5. Login ke http://${SERVER_IP}:3000 -> Pengaturan -> Test Koneksi AdGuard & Test Paket CoA.
EOF

echo
warn "JANGAN jalankan penerapan IP statis sekarang jika VM masih berada di jaringan DHCP sementara (koneksi SSH akan terputus)."
if prompt_yes_no "Apakah VM sudah terhubung ke VLAN 10 MikroTik dan ingin menjalankan scripts/apply-static-ip.sh sekarang?" "N"; then
  bash "$SCRIPT_DIR/apply-static-ip.sh"
fi
