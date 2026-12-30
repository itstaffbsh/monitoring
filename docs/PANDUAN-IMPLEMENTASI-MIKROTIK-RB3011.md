# Panduan Lengkap Implementasi NetMonitor
## FreeRADIUS + AdGuard Home API + MikroTik RB3011UiAS-RM (RouterOS v7 — Single-Subnet Hotspot Terpadu)

Panduan ini membahas langkah implementasi lengkap dan optimasi produksi untuk aplikasi **NetMonitor IT**, yang menggabungkan:
- **FreeRADIUS 3.x + PostgreSQL** sebagai pusat autentikasi (email & password), otorisasi **Address-List per Role**, limit bandwidth (`Mikrotik-Rate-Limit`), pencatatan upload/download (`radacct`), serta pemutusan sesi paksa (**RADIUS CoA UDP 3799**).
- **AdGuard Home API** sebagai DNS Resolver & Filter kantor sekaligus sumber log domain/website yang diakses setiap user.
- **Backend Hono + TypeScript** yang ringan (query batched tanpa N+1, keep-alive REST API, cache korelasi DNS) untuk API dashboard, sinkronisasi log DNS AdGuard → sesi user FreeRADIUS, sampling kecepatan bandwidth, audit/pembersihan IP & firewall RB3011, reset password tunggal/massal, dan CoA Disconnect.
- **Frontend Nuxt 3 (SPA)** sebagai Web Dashboard IT.

---

## 1. Arsitektur Sistem & Alur Kerja (1 Gerbang Hotspot Single-Subnet)

```mermaid
flowchart LR
    C[Client PC / Laptop / HP] -->|LAN ether4-9 / 1 SSID Wi-Fi VLAN 50| M[MikroTik RB3011UiAS-RM RouterOS v7\nHotspot Terpadu: 172.16.50.0/24]
    M -->|Auth UDP 1812 / Acct UDP 1813| FR[FreeRADIUS 3.x]
    FR -->|SQL Read/Write| PG[(PostgreSQL: radius + nm_*)]
    M -->|DNS Port 53 pre-hotspot| AG[AdGuard Home 10.71.32.10]
    BE[NetMonitor Backend Hono] -->|Query/Kelola User, Role, radacct| PG
    BE -->|REST API Poll /control/querylog| AG
    BE -->|CoA Disconnect UDP 3799 + REST Cleanup| M
    IT[Browser Tim IT] -->|HTTP :3000| FE[Nuxt 3 Dashboard]
    FE -->|REST API :4000| BE
```

### Mengapa Single-Subnet Tanpa `Framed-Pool` 1:1 NAT?
Sebelumnya setiap Role memakai `Framed-Pool` terpisah (`pool-vlan10`, `pool-vlan20`, `pool-vlan99`) sehingga RB3011 membutuhkan 3 IP gateway sekunder, 3 IP pool tambahan, address-list `INTERNAL-NETS`, dan 2 rule firewall per Role. Kini arsitektur dirampingkan menjadi:
1. **3 IP Address total** (bukan 6) dan **2 IP Pool total** (bukan 5).
2. **0 address-list statis** dan **0 rule firewall tambahan** saat Role baru dibuat.
3. **3 rule NAT** + **17 rule Filter** minimal (lebih ringan untuk CPU RB3011).
4. Client tetap memakai **IP DHCP asli (`172.16.50.x`)** tanpa 1:1 NAT sehingga `Framed-IP-Address` di `radacct` langsung cocok 1:1 dengan IP client di log AdGuard Home.

### Alur Login & Pelacakan User
1. Semua perangkat user (kabel LAN `ether4`–`ether9` maupun **1 SSID Wi-Fi** di AP Enterprise) masuk ke **1 gerbang akses terisolasi `vlan50-access` (`172.16.50.0/24`)** tanpa akses internet sebelum login.
2. User membuka browser → muncul halaman login Hotspot → memasukkan **email & password** dari dashboard NetMonitor.
3. FreeRADIUS memverifikasi ke tabel `radcheck`, lalu mengembalikan atribut `radgroupreply` sesuai Role user:
   - `Mikrotik-Address-List := <address-list>` (mis. `vlan-mgmt`, `vlan-bod`, `vlan-guest`) → hanya `vlan-mgmt` yang diizinkan mengakses `vlan10-mgmt`, role lain otomatis terisolasi ke Internet saja
   - `Mikrotik-Rate-Limit := <UP>/<DOWN>`
   - `Acct-Interim-Interval := 60` (update byte upload/download setiap 60 detik)
   - `Session-Timeout := <detik>` (opsional, mis. `14400` untuk Guest 4 jam)
4. MikroTik mengirim **RADIUS Accounting (`Acct-Input-Octets`, `Acct-Output-Octets`, `Framed-IP-Address` = `172.16.50.x`)** ke tabel `radacct`.
5. Semua query DNS client yang sudah login (`hotspot=auth`) diarahkan lewat `chain=pre-hotspot` ke **AdGuard Home (`10.71.32.10:53`)** *tanpa* masquerade internal.
6. Backend NetMonitor mengambil `/control/querylog` dari AdGuard API secara berkala dan **mengkorelasikan `client_ip` + waktu query ke sesi `radacct`**.

---

## 2. Rencana Alamat IP, Pool & Topologi Port MikroTik RB3011UiAS-RM

### Skema Jaringan (3 IP, 2 Pool, 2 DHCP Server)
| Interface / Peran | VLAN ID | Subnet | Gateway RB3011 | Pool DHCP | Keterangan |
|---|---|---|---|---|---|
| `vlan10-mgmt` (Infra) | `10` | `10.71.32.0/24` | `10.71.32.1` | `pool-infra` (`.50-.99`) | Server NetMonitor (`10.71.32.10` statik), AP Enterprise & Switch |
| `vlan50-access` (Hotspot) | `50` | `172.16.50.0/24` | `172.16.50.1` | `pool-access` (`.10-.250`) | Gerbang tunggal seluruh client LAN (`ether4-9`) & Wi-Fi |
| `ether10` (Darurat) | Off-Bridge | `192.168.88.0/24` | `192.168.88.1` | — | Port manajemen darurat saat setup/cleanup `.rsc` |

### Skema Role Default (Tanpa `Framed-Pool` / Tanpa `Tunnel-*`)
| Role | Slug Group | Subnet | `Mikrotik-Address-List` | Akses Firewall | Limit Up / Down | Timeout |
|---|---|---|---|---|---|---|
| Management / IT | `mgmt` | `172.16.50.0/24` | `vlan-mgmt` | VLAN 10 Infra + Internet | `100M / 200M` | Tanpa batas |
| BOD | `bod` | `172.16.50.0/24` | `vlan-bod` | Internet saja (terisolasi dari Infra) | `100M / 200M` | Tanpa batas |
| Guest / Tamu | `guest` | `172.16.50.0/24` | `vlan-guest` | Internet saja (terisolasi dari Infra) | `5M / 15M` | `14400s` (4 jam) |

**IP Server Monitoring (Ubuntu Docker Host):** `10.71.32.10/24` (statik di VLAN 10 Infra, terhubung ke `ether3`).

### Catatan Khusus Hardware RB3011UiAS-RM
- RB3011 memiliki **2 switch chip QCA8337** terpisah (`ether1-ether5` dan `ether6-ether10`).
- Jangan pernah memasukkan `ether10` ke bridge selama konfigurasi awal: gunakan `ether10` (`192.168.88.1/24`) sebagai **port darurat off-bridge**.
- `horizon=1` diaktifkan pada `ether2` dan `ether4`–`ether9` untuk mencegah komunikasi Layer-2 langsung antar client.
- `edge=yes`, `frame-types=admit-only-untagged-and-priority-tagged`, dan `ingress-filtering=yes` diterapkan pada port access (`ether3`–`ether9`).
- **FastTrack**: Dihapus agar Simple Queue (`Mikrotik-Rate-Limit`), accounting FreeRADIUS, dan firewall Hotspot tetap akurat.

---

## 3. Instalasi Server Monitoring (Ubuntu Server 22.04/24.04 LTS + Docker)

### 3.1. Persiapan Server
Pasang Docker & Docker Compose v2 di server Ubuntu (`10.71.32.10`), atau gunakan skrip otomatis [`scripts/setup-ubuntu-vbox.sh`](../scripts/setup-ubuntu-vbox.sh).

Nonaktifkan `systemd-resolved` stub listener pada port 53 agar AdGuard Home bisa memakai port `53/udp` dan `53/tcp`:
```bash
sudo sed -i 's/^#DNSStubListener=yes/DNSStubListener=no/' /etc/systemd/resolved.conf
sudo sed -i 's/^DNSStubListener=yes/DNSStubListener=no/' /etc/systemd/resolved.conf
sudo systemctl restart systemd-resolved
sudo ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf
```

### 3.2. Konfigurasi Proyek & Secrets
```bash
git clone <url-repo-anda> /opt/netmonitor
cd /opt/netmonitor
cp .env.example .env
```

Edit `.env` untuk mode produksi:
```env
DB_DRIVER=postgres
POSTGRES_DB=radius
POSTGRES_USER=radius
POSTGRES_PASSWORD=GantiPasswordPostgresKuat123!
DATABASE_URL=postgres://radius:GantiPasswordPostgresKuat123!@postgres:5432/radius

JWT_SECRET=ganti-dengan-string-acak-minimal-32-karakter
CORS_ORIGIN=http://10.71.32.10:3000

DEFAULT_ADMIN_EMAIL=admin@perusahaan.co.id
DEFAULT_ADMIN_PASSWORD=PasswordAdminKuat#2026
DEMO_MODE=false

ADGUARD_URL=http://adguard:80
ADGUARD_USERNAME=admin
ADGUARD_PASSWORD=PasswordAdGuardAnda
ADGUARD_SYNC_INTERVAL_SEC=30

MIKROTIK_COA_ENABLED=true
MIKROTIK_NAS_IP=10.71.32.1
MIKROTIK_RADIUS_SECRET=SecretRadiusSamaDenganMikroTik
MIKROTIK_COA_PORT=3799

MIKROTIK_API_ENABLED=true
MIKROTIK_API_URL=http://10.71.32.1
MIKROTIK_API_USERNAME=netmonitor
MIKROTIK_API_PASSWORD=PasswordApiMikroTik
MIKROTIK_API_INSECURE_TLS=true
```

Sesuaikan password/secret pada 3 file berikut agar cocok dengan `.env`:
1. `infra/freeradius/clients.conf` → `secret = SecretRadiusSamaDenganMikroTik`
2. `infra/freeradius/mods-enabled/sql` → `password = "GantiPasswordPostgresKuat123!"`
3. `infra/postgres/init.sql` (tabel `nas`) → `ChangeMeRadiusSecret` jika memakai dynamic NAS table.

### 3.3. Jalankan Stack Docker Compose
```bash
docker compose up -d --build
docker compose ps
```

### 3.4. Setup Awal AdGuard Home
1. Buka wizard setup awal di browser: `http://10.71.32.10:3001`
2. Pilih listening **All interfaces**, DNS port `53`, dan Admin Web UI port `80` (di-mapping ke `8080` host).
3. Login ke AdGuard Home (`http://10.71.32.10:8080`), masuk ke **Settings → DNS settings**, pastikan **Anonymize client IP** dalam kondisi **NONAKTIF (`false`)**.
4. Masuk ke **Settings → General settings**, pastikan **Enable query log** aktif (`168h` / 7 hari).

### 3.5. Firewall Server Ubuntu (UFW)
Instalasi baru (cukup 2 subnet: VLAN 10 Infra & VLAN 50 Hotspot):
```bash
sudo ufw allow OpenSSH
sudo ufw allow from 10.71.32.1 to any port 1812 proto udp      # RADIUS Auth dari RB3011
sudo ufw allow from 10.71.32.1 to any port 1813 proto udp      # RADIUS Acct dari RB3011
sudo ufw allow from 10.71.32.0/24 to any port 53               # DNS dari VLAN 10 Infra
sudo ufw allow from 172.16.50.0/24 to any port 53              # DNS dari VLAN 50 Hotspot
sudo ufw allow from 10.71.32.0/24 to any port 3000 proto tcp   # Dashboard Web (Infra)
sudo ufw allow from 172.16.50.0/24 to any port 3000 proto tcp  # Dashboard Web (Hotspot, difilter RB3011)
sudo ufw allow from 10.71.32.0/24 to any port 4000 proto tcp   # API Backend (Infra)
sudo ufw allow from 172.16.50.0/24 to any port 4000 proto tcp  # API Backend (Hotspot, difilter RB3011)
sudo ufw allow from 10.71.32.0/24 to any port 8080 proto tcp   # AdGuard Web UI (Infra)
sudo ufw allow from 172.16.50.0/24 to any port 8080 proto tcp  # AdGuard Web UI (Hotspot, difilter RB3011)
sudo ufw enable
```

#### Migrasi UFW dari Skema 3 Pool Lama (`10.71.33.0/24`, `10.50.22.0/24`, `192.168.22.0/24`)
```bash
# 1. Tambahkan subnet Hotspot tunggal terlebih dahulu
sudo ufw allow from 172.16.50.0/24 to any port 53
sudo ufw allow from 172.16.50.0/24 to any port 3000 proto tcp
sudo ufw allow from 172.16.50.0/24 to any port 4000 proto tcp
sudo ufw allow from 172.16.50.0/24 to any port 8080 proto tcp

# 2. Hapus rule pool lama yang sudah tidak digunakan
sudo ufw delete allow from 10.71.33.0/24 to any port 53
sudo ufw delete allow from 10.50.22.0/24 to any port 53
sudo ufw delete allow from 192.168.22.0/24 to any port 53
sudo ufw delete allow from 10.71.33.0/24 to any port 3000 proto tcp
sudo ufw delete allow from 10.71.33.0/24 to any port 4000 proto tcp
sudo ufw delete allow from 10.71.33.0/24 to any port 8080 proto tcp
```

---

## 4. Konfigurasi & Cleanup MikroTik RB3011UiAS-RM (RouterOS v7)

### Opsi A — Pemasangan Baru (Clean Install)
Gunakan [`mikrotik/rb3011-ros7-setup.rsc`](../mikrotik/rb3011-ros7-setup.rsc) (atau file `mikrotik/rb3011-ros7-generated.rsc` hasil `setup-ubuntu-vbox.sh`):
1. Colokkan kabel laptop admin ke **`ether10`** (off-bridge, `192.168.88.1/24`).
2. Backup router terlebih dahulu:
   ```routeros
   /system/backup/save name=sebelum-netmonitor
   /export file=sebelum-netmonitor
   /ip/firewall/filter/remove [find action=fasttrack-connection]
   ```
3. Pastikan `10.71.32.10`, `10.71.32.1`, `ChangeMeRadiusSecret`, dan interface WAN (`ether1`) sudah sesuai.
4. Paste per blok melalui **New Terminal** WinBox (urutan 1 → 6), lalu aktifkan `/interface/bridge set bridge-lan vlan-filtering=yes` setelah akses via `ether10` dipastikan berjalan.

### Opsi B — Cleanup & Optimasi RB3011 yang Sudah Aktif
Jika RB3011 sudah berjalan dengan skema lama (IP gateway sekunder, `pool-vlan10/20/99`, rule firewall per-Role, `INTERNAL-NETS`, atau sisa `dot1x`):
1. Backup konfigurasi:
   ```routeros
   /system/backup/save name=sebelum-cleanup-netmonitor
   /export file=sebelum-cleanup-netmonitor
   ```
2. Di **Dashboard NetMonitor → Pengaturan**:
   - Klik **Diagnosa & Audit RB3011**.
   - Jika muncul Role yang masih memakai `Framed-Pool` lama, klik **Hapus Framed-Pool Lama & Resync Role → RADIUS**.
   - Anda dapat membersihkan item tak terpakai langsung lewat tombol **Bersihkan Semua Item Tak Terpakai di RB3011**, *atau* menjalankan skrip idempoten [`mikrotik/rb3011-opsi3-hotspot-patch.rsc`](../mikrotik/rb3011-opsi3-hotspot-patch.rsc) di Terminal WinBox.
3. Perbarui rule UFW server Ubuntu sesuai bagian 3.5 di atas.

### Konfigurasi Wi-Fi Access Point Enterprise di `ether2`
1. Hubungkan port uplink AP (atau Managed Switch PoE) ke **`ether2`** RB3011.
2. **IP Manajemen AP:** default VLAN 10 untagged (`PVID 10`, DHCP `10.71.32.50-10.71.32.99`).
3. **Buat 1 SSID Wi-Fi saja** (Open atau WPA2-PSK):
   - Arahkan SSID ke **VLAN ID `50` (tagged)**.
   - **WAJIB aktifkan Client Isolation / L2 Isolation**.
   - **Nonaktifkan DHCP server & NAT lokal di AP**.

### Menambah Role Baru di Masa Depan (Zero MikroTik Config!)
Cukup buka **Dashboard → Role & VLAN (`/roles`)**, tambah Role baru (mis. `Staff`, `MikroTik Address-List = vlan-staff`, limit `20M / 50M`, **biarkan IP Pool kosong**).
- User dengan Role baru langsung mendapat IP dari `pool-access` (`172.16.50.x`), rate limit `20M/50M`, dan akses Internet terisolasi dari VLAN 10 Infra **tanpa perlu menambah IP, Pool, atau Rule Firewall apa pun di RB3011**.

---

## 5. Menghubungkan Dashboard NetMonitor dengan AdGuard & MikroTik

1. Buka dashboard IT: `http://10.71.32.10:3000`
2. Login dengan email & password admin dari `.env`.
3. Buka menu **Pengaturan**:
   - **AdGuard Home API**: klik **Test Koneksi AdGuard** → harus hijau `Terhubung`.
   - **MikroTik CoA (UDP 3799)**: centang aktif, isi IP `10.71.32.1`, Port `3799`, Secret sama dengan MikroTik, lalu **Test Paket CoA** (`Disconnect-NAK diterima` berarti koneksi & secret sudah cocok).
   - **MikroTik RouterOS v7 REST API**: aktifkan dan isi kredensial user `netmonitor` (lihat snippet di halaman Pengaturan), lalu klik **Test Koneksi API** dan **Diagnosa & Audit RB3011**.
4. Segera ubah password admin awal melalui panel **Keamanan Akun Admin Dashboard**.

---

## 6. Pengujian & Troubleshooting

### A. Tes Autentikasi FreeRADIUS dengan `radtest`
```bash
docker exec -it netmonitor-freeradius radtest budi.santoso@company.local 'PasswordUser' 127.0.0.1 0 testing123
```
Hasil yang benar menampilkan **`Received Access-Accept`** beserta atribut ringkas:
- `Acct-Interim-Interval = 60`
- `Mikrotik-Rate-Limit = "100M/200M"`
- `Mikrotik-Address-List = "vlan-mgmt"`
- *(dan `Session-Timeout` bila disetel; tanpa `Tunnel-*` maupun `Framed-Pool`)*

### B. Verifikasi di Terminal MikroTik RB3011
```routeros
/ip/address/print
/ip/pool/print
/ip/firewall/filter/print stats
/ip/firewall/nat/print stats
/ip/hotspot/active/print
/ip/hotspot/host/print
/ip/firewall/address-list/print where dynamic=yes
/radius/monitor 0 once
```
Pastikan:
- Hanya ada 3 `/ip/address` statis (`10.71.32.1/24`, `172.16.50.1/24`, `192.168.88.1/24`) dan 2 `/ip/pool` (`pool-infra`, `pool-access`).
- Pada `/ip/hotspot/host/print`, kolom `address` dan `to-address` sama-sama `172.16.50.x` (tanpa 1:1 NAT).
- Pada `/ip/firewall/address-list/print where dynamic=yes`, IP user masuk ke `vlan-mgmt`, `vlan-bod`, atau `vlan-guest` sesuai Role-nya.

### C. Masalah Umum & Solusinya
| Gejala | Penyebab Umum | Solusi |
|---|---|---|
| User sukses login Hotspot tetapi **tidak dapat internet** | Rule `Hotspot Auth -> Internet` belum ada atau berada di bawah `BLOCK All Other Hotspot Traffic` | Jalankan `mikrotik/rb3011-opsi3-hotspot-patch.rsc` atau cek **Diagnosa & Audit RB3011**. |
| User masih gagal login karena pool tidak ditemukan | Role di DB/RADIUS masih mengirim `Framed-Pool` lama padahal `pool-vlan10/20/99` sudah dihapus | Di **Pengaturan**, klik **Hapus Framed-Pool Lama & Resync Role → RADIUS**. |
| Admin Role `MGMT` (`172.16.50.x`) tidak bisa membuka `:3000` / `:4000` / `:8080` | UFW Ubuntu belum mengizinkan subnet `172.16.50.0/24` | Jalankan perintah `sudo ufw allow from 172.16.50.0/24 ...` pada bagian 3.5. |
| Semua log AdGuard tertulis **IP router (`10.71.32.1`)**, bukan IP user | Ada rule `srcnat masquerade` antar jaringan internal, atau redirect DNS masih di `chain=dstnat` | Batasi `masquerade` hanya ke `out-interface-list=WAN`, dan pastikan redirect DNS ada di `chain=pre-hotspot`. |
| Log DNS user **kosong** di dashboard | `anonymize_client_ip` aktif di AdGuard, atau client memakai DoT/DoH | Nonaktifkan `anonymize_client_ip`, aktifkan querylog, dan pastikan firewall RB3011 memblokir TCP/UDP `853`. |
| Klien LAN mendapat IP **`169.254.x.x`** setelah login | Sisa konfigurasi `/interface/dot1x/server` masih aktif di RB3011 | Hapus melalui **Diagnosa & Audit RB3011 → Bersihkan**, atau jalankan `/interface/dot1x/server remove [find]`. |
| Klik **Putus** berhasil tetapi user **langsung online lagi** | Akun belum di-suspend sehingga user login ulang | Aktifkan opsi **Sekaligus Suspend Akun** di modal Putus Sesi, dan pastikan **RADIUS CoA + REST API** aktif. |
| Upload/Download terlihat `0 B` | `Acct-Interim-Interval` tidak masuk / port `1813/udp` terblokir | Pastikan port `1813/udp` terbuka di UFW & Docker, dan `/radius/monitor 0 once` mencatat `accounting-requests > 0`. |

---

## 7. Checklist Keamanan Produksi
- [ ] `DEMO_MODE=false` pada `.env` produksi.
- [ ] Password PostgreSQL, `JWT_SECRET`, RADIUS Secret, Admin AdGuard, User REST API MikroTik, dan Admin Dashboard sudah diganti semua.
- [ ] Port wizard AdGuard (`3001`) sudah ditutup di UFW setelah setup selesai.
- [ ] Rule `Drop All Other Input` dan `Drop Unsolicited WAN Forward` aktif di RB3011.
- [ ] Jadwalkan backup harian database PostgreSQL (`pg_dump -U radius radius > backup.sql`).
