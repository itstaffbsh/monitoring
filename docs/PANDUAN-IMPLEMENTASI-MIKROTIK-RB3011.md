# Panduan Lengkap Implementasi NetMonitor
## FreeRADIUS + AdGuard Home API + MikroTik RB3011UiAS-RM (RouterOS v7)

Panduan ini membahas langkah implementasi lengkap dari nol hingga produksi untuk aplikasi **NetMonitor IT**, yang menggabungkan:
- **FreeRADIUS 3.x + PostgreSQL** sebagai pusat autentikasi (email & password), otorisasi **Dynamic VLAN per Role**, limit bandwidth (`Mikrotik-Rate-Limit`), pencatatan upload/download (`radacct`), serta pemutusan sesi paksa (**RADIUS CoA UDP 3799**).
- **AdGuard Home API** sebagai DNS Resolver & Filter kantor sekaligus sumber log domain/website yang diakses setiap user.
- **Backend Hono + TypeScript** yang sangat ringan untuk API dashboard, sinkronisasi & korelasi IP AdGuard → sesi user FreeRADIUS, sampling kecepatan bandwidth, reset password tunggal/massal, dan pengiriman CoA Disconnect.
- **Frontend Nuxt 3 (SPA)** sebagai Web Dashboard IT.

---

## 1. Arsitektur Sistem & Alur Kerja

```mermaid
flowchart LR
    C[Client PC / Laptop / HP] -->|802.1X / Hotspot Auth + Trafik| M[MikroTik RB3011UiAS-RM RouterOS v7]
    M -->|Auth UDP 1812 / Acct UDP 1813| FR[FreeRADIUS 3.x]
    FR -->|SQL Read/Write| PG[(PostgreSQL: radius + nm_*)]
    M -->|DNS Port 53 Forced Redirect| AG[AdGuard Home]
    BE[NetMonitor Backend Hono] -->|Query/Kelola User, VLAN, radacct| PG
    BE -->|REST API Poll /control/querylog| AG
    BE -->|CoA Disconnect UDP 3799| M
    IT[Browser Tim IT] -->|HTTP :3000| FE[Nuxt 3 Dashboard]
    FE -->|REST API :4000| BE
```

### Bagaimana Dashboard Mengetahui Siapa Mengakses Apa?
1. User login menggunakan **email & password** melalui MikroTik RB3011 (802.1X atau Hotspot).
2. FreeRADIUS memverifikasi ke tabel `radcheck`, lalu mengembalikan atribut `radgroupreply` sesuai Role user:
   - `Tunnel-Type := VLAN`
   - `Tunnel-Medium-Type := IEEE-802`
   - `Tunnel-Private-Group-Id := <VLAN ID>` (mis. `10`, `20`, `99`)
   - `Mikrotik-Rate-Limit := <UP>/<DOWN>`
   - `Acct-Interim-Interval := 60` (update byte upload/download setiap 60 detik!)
3. MikroTik mengirim **RADIUS Accounting (`Acct-Input-Octets`, `Acct-Output-Octets`, `Framed-IP-Address`)** ke tabel `radacct`.
4. Semua query DNS client diarahkan ke **AdGuard Home (`10.71.32.10:53`)** *tanpa* NAT masquerade antar-VLAN.
5. Backend NetMonitor mengambil `/control/querylog` dari AdGuard API setiap 30 detik dan **mengkorelasikan `client_ip` + waktu query ke sesi historis `radacct`** → sehingga setiap domain yang diakses atau diblokir langsung menempel ke profil user dan VLAN yang tepat.

---

## 2. Rencana Alamat IP & Topologi Port MikroTik RB3011UiAS-RM

### Skema VLAN Default
| Role | Slug Group | VLAN ID | Subnet | Gateway RB3011 | Limit Up / Down |
|---|---|---|---|---|---|
| Management / IT | `mgmt` | `10` | `10.71.32.0/24` | `10.71.32.1` | `100M / 200M` |
| BOD | `bod` | `20` | `10.50.22.0/24` | `10.50.22.1` | `100M / 200M` |
| Guest / Tamu | `guest` | `99` | `192.168.22.0/24` | `192.168.22.1` | `5M / 15M` |

**IP Server Monitoring (Ubuntu Docker Host):** `10.71.32.10/24` (statik di VLAN 10 Mgmt, terhubung ke `ether3`).

### Catatan Khusus Hardware RB3011UiAS-RM
- RB3011 memiliki **2 switch chip QCA8337** terpisah (`ether1-ether5` dan `ether6-ether10`).
- Jangan pernah memasukkan `ether10` ke bridge selama konfigurasi awal: gunakan `ether10` (`192.168.88.1/24`) sebagai **port darurat off-bridge** agar tidak terkunci saat `vlan-filtering=yes` diaktifkan.
- Jika memakai Managed Switch / Access Point Enterprise (UniFi, Ruijie, Aruba, MikroTik cAP), hubungkan ke `ether2` sebagai **trunk** dengan tag VLAN `10,20,99`.
- **FastTrack**: Karena trafik membutuhkan accounting FreeRADIUS & Queue per user/VLAN, jangan aktifkan FastTrack untuk trafik client VLAN ke WAN (biarkan rule default di skrip `.rsc`).

---

## 3. Instalasi Server Monitoring (Ubuntu Server 22.04/24.04 LTS + Docker)

### 3.1. Persiapan Server
Pasang Docker & Docker Compose v2 di server Ubuntu (`10.71.32.10`):
```bash
sudo apt update && sudo apt install -y ca-certificates curl git ufw
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
newgrp docker
```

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
NUXT_PUBLIC_API_BASE=http://10.71.32.10:4000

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
```

Sesuaikan password/secret pada 3 file konfigurasi berikut agar cocok dengan `.env`:
1. `infra/freeradius/clients.conf` → ubah `secret = SecretRadiusSamaDenganMikroTik`
2. `infra/freeradius/mods-enabled/sql` → ubah `password = "GantiPasswordPostgresKuat123!"`
3. `infra/postgres/init.sql` (tabel `nas`, baris paling bawah) → ubah `ChangeMeRadiusSecret` jika pakai dynamic NAS table.

### 3.3. Sertifikat TLS untuk 802.1X (EAP-PEAP/TTLS)
Container `freeradius/freeradius-server:latest-alpine` membawa sertifikat snakeoil bawaan di dalam container untuk pengujian cepat. Untuk produksi, buat sertifikat internal atau CA perusahaan Anda di `infra/freeradius/certs/`, lalu aktifkan baris mount volume di `docker-compose.yml`:
```yaml
- ./infra/freeradius/certs:/etc/raddb/certs:ro
```

### 3.4. Jalankan Stack Docker Compose
```bash
docker compose up -d --build
docker compose ps
```

Cek log startup FreeRADIUS & backend:
```bash
docker compose logs -f freeradius backend
```

### 3.5. Setup Awal AdGuard Home (PENTING!)
1. Buka wizard setup awal di browser: `http://10.71.32.10:3001`
2. Pilih interface listening **All interfaces**, DNS port `53`, dan Admin Web UI port `80` (di dalam container sudah di-mapping ke `8080` host).
3. Buat akun admin AdGuard (samakan dengan `ADGUARD_USERNAME` & `ADGUARD_PASSWORD` di `.env`).
4. Login ke AdGuard Home (`http://10.71.32.10:8080`), masuk ke **Settings → DNS settings**:
   - Pastikan **Anonymize client IP** dalam kondisi **NONAKTIF (`false`)**.
   - Jika memakai template `infra/adguard/AdGuardHome.yaml.example`, nilai tersebut sudah otomatis `false`.
5. Masuk ke **Settings → General settings**: pastikan **Log configuration → Enable query log** aktif dengan retensi minimal `7 days` (`168h`).

### 3.6. Firewall Server Ubuntu (UFW)
```bash
sudo ufw allow from 10.71.32.1 to any port 1812 proto udp      # RADIUS Auth dari RB3011
sudo ufw allow from 10.71.32.1 to any port 1813 proto udp      # RADIUS Acct dari RB3011
sudo ufw allow from 10.71.32.0/24 to any port 53               # DNS dari VLAN 10 Mgmt
sudo ufw allow from 10.50.22.0/24 to any port 53               # DNS dari VLAN 20 BOD
sudo ufw allow from 192.168.22.0/24 to any port 53             # DNS dari VLAN 99 Guest
sudo ufw allow from 10.71.32.0/24 to any port 3000 proto tcp   # Dashboard Web (hanya VLAN Mgmt)
sudo ufw allow from 10.71.32.0/24 to any port 4000 proto tcp   # API Backend (hanya VLAN Mgmt)
sudo ufw allow from 10.71.32.0/24 to any port 8080 proto tcp   # AdGuard Web UI (hanya VLAN Mgmt)
sudo ufw enable
```

---

## 4. Konfigurasi MikroTik RB3011UiAS-RM (RouterOS v7)

Skrip siap pakai tersedia di [`mikrotik/rb3011-ros7-setup.rsc`](../mikrotik/rb3011-ros7-setup.rsc).

### Langkah Penerapan Aman
1. Colokkan kabel laptop admin ke **`ether10`** (off-bridge).
2. Buka WinBox → sambungkan via MAC Address atau IP default.
3. Backup konfigurasi saat ini:
   ```routeros
   /system/backup/save name=sebelum-netmonitor
   /export file=sebelum-netmonitor
   ```
4. Buka file `mikrotik/rb3011-ros7-setup.rsc` dengan Notepad/VS Code, lalu ganti:
   - `10.71.32.10` → IP server monitoring Anda
   - `ChangeMeRadiusSecret` → sama dengan `.env` dan `clients.conf`
   - `ether1` → interface WAN ISP Anda
5. Upload file `.rsc` ke MikroTik atau jalankan per blok via **New Terminal** WinBox.
6. Verifikasi port darurat `192.168.88.1` aktif **sebelum** menjalankan blok terakhir:
   ```routeros
   /interface/bridge set bridge-lan vlan-filtering=yes
   ```

### Memilih Mode Login User: 802.1X Dynamic VLAN vs Hotspot
- **Opsi A — IEEE 802.1X (Direkomendasikan untuk kantor & WiFi Enterprise):**
  - Pada Access Point Enterprise (UniFi, Ruijie, Aruba, cAP), buat 1 SSID Kantor dengan security **WPA2/WPA3-Enterprise**, arahkan RADIUS ke `10.71.32.10:1812` & `1813`, aktifkan **Dynamic VLAN / RADIUS Assigned VLAN**.
  - Pada port kabel RB3011 (`ether4`, `ether5`, dst.), `/interface/dot1x/server` sudah otomatis diaktifkan oleh skrip.
  - Begitu user login pakai **email + password**, RB3011/AP langsung memasukkan perangkat tersebut ke VLAN sesuai Role!
- **Opsi B — Hotspot Captive Portal (jika perangkat tidak mendukung 802.1X):**
  - Uncomment blok bagian `# 7. OPSI B` di `rb3011-ros7-setup.rsc`.
  - User akan diarahkan ke halaman login browser, lalu memasukkan email & password FreeRADIUS.

---

## 5. Menghubungkan Dashboard NetMonitor dengan AdGuard & MikroTik

1. Buka dashboard IT: `http://10.71.32.10:3000`
2. Login dengan email & password admin dari `.env`.
3. Buka menu **Pengaturan**:
   - Pada bagian **AdGuard Home API**, pastikan URL `http://adguard:80` (jika Docker) atau `http://10.71.32.10:8080`, masukkan username & password AdGuard, klik **Test Koneksi AdGuard**. Harus muncul status hijau `Terhubung ke AdGuard Home`.
   - Pada bagian **MikroTik RB3011UiAS-RM — RADIUS CoA**, centang **Aktifkan pengiriman CoA Disconnect ke MikroTik**, isi IP `10.71.32.1`, Port `3799`, Secret sama dengan MikroTik, klik **Simpan Pengaturan**.
   - Klik **Test Paket CoA**. Jika muncul pesan **Disconnect-NAK diterima**, itu artinya paket UDP 3799 & secret **SUDAH COCOK** (karena user dummy memang tidak ada di router)!
4. Segera ubah password admin awal melalui panel **Keamanan Akun Admin Dashboard** di bagian bawah halaman Pengaturan.

---

## 6. Panduan Operasional Harian untuk Tim IT

1. **Mengatur Role & VLAN (`/roles`)**
   - Tambah/ubah Role (mis. `Engineering`, `VLAN 40`, limit `25M/50M`).
   - Backend otomatis memperbarui tabel FreeRADIUS `radgroupreply`.
2. **Menambahkan User (`/users`)**
   - Klik **Tambah User**, masukkan Nama, Email (sebagai username login), pilih Role/VLAN, dan pilih **Auto-generate password** atau ketik manual.
   - Akun langsung aktif di tabel `radcheck` dan `radusergroup`.
3. **Reset Password Satu Per Satu (`/users`)**
   - Klik ikon kunci pada baris user → pilih Auto-generate atau Input Manual → centang **Putuskan sesi aktif di MikroTik (CoA)** → salin password baru.
4. **Reset Password Massal / Sekaligus (`/users`)**
   - Klik **Reset Massal Semua** (atau centang beberapa user terlebih dahulu).
   - Pilih cakupan: **Semua User Aktif**, **Berdasarkan Role/VLAN**, atau **User Terpilih**.
   - Pilih mode: **Acak Unik per User** (paling aman) atau **Satu Password Sama** (misalnya untuk WiFi tamu/event).
   - Setelah dijalankan, langsung klik **Download CSV** atau **Copy Semua** untuk mendistribusikan kredensial baru.
   - Semua tindakan tercatat di menu **Log Auth & Audit** tanpa menyimpan password plaintext.
5. **Monitoring Upload, Download, Bandwidth & Log Akses Website per User (`/users/[id]`)**
   - Klik nama user dari halaman **Overview** atau **Manajemen User**.
   - Halaman detail menampilkan Total Download/Upload, Speed live (Mbps), grafik bandwidth historis, **Top Domain Diakses**, **Top Domain Diblokir AdGuard**, tabel **Log Akses DNS** (bisa diekspor CSV), dan **Riwayat Sesi `radacct`**.

---

## 7. Pengujian & Troubleshooting

### A. Tes Autentikasi FreeRADIUS dengan `radtest`
Jalankan dari dalam container FreeRADIUS:
```bash
docker exec -it netmonitor-freeradius radtest budi.santoso@company.local 'PasswordUser' 127.0.0.1 0 testing123
```
Hasil yang benar menampilkan **`Received Access-Accept`** beserta atribut:
- `Tunnel-Type = VLAN`
- `Tunnel-Medium-Type = IEEE-802`
- `Tunnel-Private-Group-Id = "10"`
- `Mikrotik-Rate-Limit = "100M/200M"`

### B. Debug FreeRADIUS Secara Langsung
```bash
docker stop netmonitor-freeradius
docker run --rm -it --network netmonitor_netmonitor \
  -v $(pwd)/infra/freeradius/clients.conf:/etc/raddb/clients.conf:ro \
  -v $(pwd)/infra/freeradius/mods-enabled/sql:/etc/raddb/mods-enabled/sql:ro \
  -v $(pwd)/infra/freeradius/mods-enabled/eap:/etc/raddb/mods-enabled/eap:ro \
  -v $(pwd)/infra/freeradius/sites-enabled/default:/etc/raddb/sites-enabled/default:ro \
  -v $(pwd)/infra/freeradius/sites-enabled/inner-tunnel:/etc/raddb/sites-enabled/inner-tunnel:ro \
  freeradius/freeradius-server:latest-alpine -X
```

### C. Periksa Tabel `radacct` di PostgreSQL
```bash
docker exec -it netmonitor-postgres psql -U radius -d radius -c \
  "SELECT username, framedipaddress, acctinputoctets, acctoutputoctets, acctstarttime, acctstoptime FROM radacct ORDER BY acctstarttime DESC LIMIT 10;"
```

### D. Masalah Umum & Solusinya
| Gejala | Penyebab Umum | Solusi |
|---|---|---|
| User bisa login 802.1X tapi **tidak pindah VLAN** | Atribut VLAN terjebak di `inner-tunnel` | Pastikan `use_tunneled_reply = yes` ada di `infra/freeradius/mods-enabled/eap` dan blok `update outer.session-state` ada di `sites-enabled/inner-tunnel`. |
| Semua log AdGuard tertulis **IP router (`10.71.32.1`)**, bukan IP user | Ada rule `srcnat masquerade` yang ikut mengenai trafik antar-VLAN | Batasi `masquerade` hanya untuk `out-interface-list=WAN` (`ether1`). |
| Log DNS user **kosong** di dashboard | `anonymize_client_ip` aktif di AdGuard, atau client memakai Private DNS (DoT/DoH) | Nonaktifkan `anonymize_client_ip`, aktifkan querylog, dan pastikan firewall RB3011 memblokir TCP 853 serta men-`dst-nat` port 53 ke `10.71.32.10`. |
| Reset password berhasil tetapi user **tidak otomatis logout** | Port CoA UDP `3799` diblokir atau secret beda | Cek `/radius/incoming/print`, rule firewall input UDP `3799` di RB3011, dan uji dari menu **Pengaturan → Test Paket CoA**. |
| Upload/Download terlihat `0 B` | `Acct-Interim-Interval` tidak dikirim / Accounting port `1813` tidak masuk | Pastikan port `1813/udp` terbuka di UFW & Docker, dan `/radius/monitor 0 once` di MikroTik menampilkan `accounting-requests > 0`. |

---

## 8. Checklist Keamanan Produksi
- [ ] `DEMO_MODE=false` pada `.env` produksi.
- [ ] Password PostgreSQL, `JWT_SECRET`, RADIUS Secret, Admin AdGuard, dan Admin Dashboard sudah diganti semua.
- [ ] Akses Web Dashboard (`:3000`), Backend API (`:4000`), dan AdGuard UI (`:8080`) dibatasi hanya dari VLAN 10 Mgmt / VPN Admin (atau taruh di belakang Nginx/Caddy HTTPS).
- [ ] Gunakan sertifikat TLS valid pada FreeRADIUS EAP untuk 802.1X kantor.
- [ ] Jadwalkan backup harian database PostgreSQL (`pg_dump -U radius radius > backup.sql`).
