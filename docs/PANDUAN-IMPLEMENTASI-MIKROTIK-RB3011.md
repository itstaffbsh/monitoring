# Panduan Lengkap Implementasi NetMonitor
## FreeRADIUS + AdGuard Home API + MikroTik RB3011UiAS-RM (RouterOS v7)

Panduan ini membahas langkah implementasi lengkap dari nol hingga produksi untuk aplikasi **NetMonitor IT**, yang menggabungkan:
- **FreeRADIUS 3.x + PostgreSQL** sebagai pusat autentikasi (email & password), otorisasi **Dynamic VLAN per Role**, limit bandwidth (`Mikrotik-Rate-Limit`), pencatatan upload/download (`radacct`), serta pemutusan sesi paksa (**RADIUS CoA UDP 3799**).
- **AdGuard Home API** sebagai DNS Resolver & Filter kantor sekaligus sumber log domain/website yang diakses setiap user.
- **Backend Hono + TypeScript** yang sangat ringan untuk API dashboard, sinkronisasi & korelasi IP AdGuard → sesi user FreeRADIUS, sampling kecepatan bandwidth, reset password tunggal/massal, dan pengiriman CoA Disconnect.
- **Frontend Nuxt 3 (SPA)** sebagai Web Dashboard IT.

---

## 1. Arsitektur Sistem & Alur Kerja (1 Gerbang Hotspot + Dynamic Pool/Role)

```mermaid
flowchart LR
    C[Client PC / Laptop / HP] -->|LAN ether4-9 / 1 SSID Wi-Fi VLAN 50| M[MikroTik RB3011UiAS-RM RouterOS v7\nHotspot Terpadu: vlan50-access]
    M -->|Auth UDP 1812 / Acct UDP 1813| FR[FreeRADIUS 3.x]
    FR -->|SQL Read/Write| PG[(PostgreSQL: radius + nm_*)]
    M -->|DNS Port 53 Forced Redirect| AG[AdGuard Home 10.71.32.10]
    BE[NetMonitor Backend Hono] -->|Query/Kelola User, Role/Pool, radacct| PG
    BE -->|REST API Poll /control/querylog| AG
    BE -->|CoA Disconnect UDP 3799| M
    IT[Browser Tim IT] -->|HTTP :3000| FE[Nuxt 3 Dashboard]
    FE -->|REST API :4000| BE
```

### Bagaimana Dashboard Menentukan Segmen/Pool & Melacak Aktivitas User?
1. Semua perangkat user (kabel LAN `ether4`–`ether9` maupun **1 SSID Wi-Fi** di AP Enterprise) masuk ke **1 gerbang akses terisolasi `vlan50-access` (`172.16.50.0/24`)** tanpa akses internet sebelum login. **User tidak memilih VLAN sendiri.**
2. User membuka browser → muncul halaman login Hotspot → memasukkan **email & password** yang didaftarkan di dashboard NetMonitor.
3. FreeRADIUS memverifikasi ke tabel `radcheck`, lalu otomatis mengembalikan atribut `radgroupreply` sesuai Role user di dashboard:
   - `Framed-Pool := <Nama IP Pool>` (mis. `pool-vlan10`, `pool-vlan20`, `pool-vlan99`) → MikroTik memberi IP 1:1 (`to-address`) sesuai segmen Role
   - `Mikrotik-Address-List := <address-list>` (mis. `vlan-mgmt`, `vlan-bod`, `vlan-guest`) → firewall RB3011 menerapkan hak akses Role
   - `Mikrotik-Rate-Limit := <UP>/<DOWN>`
   - `Acct-Interim-Interval := 60` (update byte upload/download setiap 60 detik!)
   - `Session-Timeout := <detik>` (opsional, mis. `14400` untuk Guest 4 jam)
   - `Tunnel-Type`, `Tunnel-Medium-Type`, `Tunnel-Private-Group-Id` (tetap dikirim untuk kompatibilitas bila suatu saat memakai 802.1X)
4. MikroTik mengirim **RADIUS Accounting (`Acct-Input-Octets`, `Acct-Output-Octets`, `Framed-IP-Address` = `to-address`)** ke tabel `radacct`.
5. Semua query DNS client yang sudah login (`hotspot=auth`) diarahkan ke **AdGuard Home (`10.71.32.10:53`)** *tanpa* NAT masquerade antar-jaringan internal.
6. Backend NetMonitor mengambil `/control/querylog` dari AdGuard API setiap 30 detik dan **mengkorelasikan `client_ip` (`to-address`) + waktu query ke sesi historis `radacct`** → sehingga setiap domain yang diakses atau diblokir langsung menempel ke profil user dan Role/VLAN yang tepat.

---

## 2. Rencana Alamat IP, Pool & Topologi Port MikroTik RB3011UiAS-RM

### Skema Jaringan Infrastruktur & Gerbang Hotspot
| Interface / Peran | VLAN ID | Subnet | Gateway RB3011 | Keterangan |
|---|---|---|---|---|
| `vlan10-mgmt` (Infra) | `10` | `10.71.32.0/24` | `10.71.32.1` | Server NetMonitor (`10.71.32.10` statik), AP Enterprise & Switch (`pool-infra`: `.50-.99`) |
| `vlan50-access` (Hotspot) | `50` | `172.16.50.0/24` | `172.16.50.1` | Gerbang login tunggal semua client LAN (`ether4-9`) & Wi-Fi (`pool-access`: `.10-.250`) |
| `ether10` (Darurat) | Off-Bridge | `192.168.88.0/24` | `192.168.88.1` | Port manajemen darurat saat setup `.rsc` |

### Skema Role, Dynamic IP Pool (`Framed-Pool`) & Firewall Default
| Role | Slug Group | VLAN Ref | Nama `Framed-Pool` | Range Pool (`to-address`) | Address-List | Limit Up / Down |
|---|---|---|---|---|---|---|
| Management / IT | `mgmt` | `10` | `pool-vlan10` | `10.71.33.10-10.71.33.240` (`10.71.33.0/24`) | `vlan-mgmt` | `100M / 200M` |
| BOD | `bod` | `20` | `pool-vlan20` | `10.50.22.10-10.50.22.240` (`10.50.22.0/24`) | `vlan-bod` | `100M / 200M` |
| Guest / Tamu | `guest` | `99` | `pool-vlan99` | `192.168.22.10-192.168.22.240` (`192.168.22.0/24`) | `vlan-guest` | `5M / 15M` |

> **Mengapa `pool-vlan10` memakai `10.71.33.0/24`, bukan `10.71.32.0/24`?**
> Agar IP dinamis user `Management / IT` yang login lewat Hotspot (`to-address`) tidak bentrok ARP dengan IP statik Server NetMonitor (`10.71.32.10`), Gateway (`10.71.32.1`), maupun AP Enterprise di `vlan10-mgmt`. Firewall RB3011 dan UFW Ubuntu secara khusus memberi akses penuh dari `10.71.33.0/24` ke `10.71.32.0/24`.

**IP Server Monitoring (Ubuntu Docker Host):** `10.71.32.10/24` (statik di VLAN 10 Infra, terhubung ke `ether3`).

### Catatan Khusus Hardware RB3011UiAS-RM
- RB3011 memiliki **2 switch chip QCA8337** terpisah (`ether1-ether5` dan `ether6-ether10`).
- Jangan pernah memasukkan `ether10` ke bridge selama konfigurasi awal: gunakan `ether10` (`192.168.88.1/24`) sebagai **port darurat off-bridge** agar tidak terkunci saat `vlan-filtering=yes` diaktifkan.
- `horizon=1` diaktifkan pada `ether2` dan `ether4`–`ether9` untuk mencegah komunikasi Layer-2 langsung antar client sebelum/sesudah login.
- **FastTrack**: Wajib dimatikan untuk memastikan Simple Queue (`Mikrotik-Rate-Limit`), accounting FreeRADIUS, dan firewall Hotspot berjalan akurat:
  ```routeros
  /ip/firewall/filter/disable [find action=fasttrack-connection]
  ```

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
sudo ufw allow from 10.71.32.0/24 to any port 53               # DNS dari VLAN 10 Infra
sudo ufw allow from 10.71.33.0/24 to any port 53               # DNS dari Pool Role MGMT (pool-vlan10)
sudo ufw allow from 10.50.22.0/24 to any port 53               # DNS dari Pool Role BOD (pool-vlan20)
sudo ufw allow from 192.168.22.0/24 to any port 53             # DNS dari Pool Role Guest (pool-vlan99)
sudo ufw allow from 10.71.32.0/24 to any port 3000 proto tcp   # Dashboard Web (VLAN 10 Infra)
sudo ufw allow from 10.71.33.0/24 to any port 3000 proto tcp   # Dashboard Web (Pool Role MGMT)
sudo ufw allow from 10.71.32.0/24 to any port 4000 proto tcp   # API Backend (VLAN 10 Infra)
sudo ufw allow from 10.71.33.0/24 to any port 4000 proto tcp   # API Backend (Pool Role MGMT)
sudo ufw allow from 10.71.32.0/24 to any port 8080 proto tcp   # AdGuard Web UI (VLAN 10 Infra)
sudo ufw allow from 10.71.33.0/24 to any port 8080 proto tcp   # AdGuard Web UI (Pool Role MGMT)
sudo ufw enable
```

---

## 4. Konfigurasi MikroTik RB3011UiAS-RM (RouterOS v7)

Skrip siap pakai tersedia di [`mikrotik/rb3011-ros7-setup.rsc`](../mikrotik/rb3011-ros7-setup.rsc).

### Langkah Penerapan Aman
1. Colokkan kabel laptop admin ke **`ether10`** (off-bridge).
2. Buka WinBox → sambungkan via MAC Address atau IP default.
3. Backup konfigurasi saat ini & matikan FastTrack bawaan pabrik (jika ada):
   ```routeros
   /system/backup/save name=sebelum-netmonitor
   /export file=sebelum-netmonitor
   /ip/firewall/filter/disable [find action=fasttrack-connection]
   ```
4. Buka file `mikrotik/rb3011-ros7-setup.rsc` (atau `mikrotik/rb3011-ros7-generated.rsc` hasil `setup-ubuntu-vbox.sh`), lalu pastikan nilai berikut sudah sesuai:
   - `10.71.32.10` → IP server monitoring Anda
   - `10.71.32.1` → IP gateway VLAN 10 Infra / NAS MikroTik
   - `ChangeMeRadiusSecret` → sama dengan `.env` dan `clients.conf`
   - `ether1` → interface WAN ISP Anda
5. Paste per blok melalui **New Terminal** WinBox (urutan 1 → 6), atau upload ke menu **Files** lalu jalankan `/import file-name=rb3011-ros7-generated.rsc verbose=yes`.
6. Pastikan akses WinBox ke **`192.168.88.1`** (via `ether10`) sudah aktif **sebelum** menjalankan blok terakhir:
   ```routeros
   /interface/bridge set bridge-lan vlan-filtering=yes
   ```

### Konfigurasi Wi-Fi Access Point Enterprise (UniFi / Ruijie / Aruba / MikroTik cAP) di `ether2`
Karena semua user masuk lewat **1 gerbang Hotspot (`vlan50-access`)** dan **data dashboard yang menentukan Role/Pool**, konfigurasi AP menjadi sangat sederhana dan tidak memerlukan 802.1X di HP/laptop user:
1. Hubungkan port uplink AP (atau Managed Switch PoE) ke **`ether2`** RB3011.
2. **IP Manajemen AP:** default di `.rsc` menggunakan **VLAN 10 untagged (`PVID 10`, DHCP `10.71.32.50-10.71.32.99`)**.
   - Jika controller/AP Anda mewajibkan IP manajemen di **VLAN 10 tagged**, ubah `ether2` di `.rsc` menjadi `pvid=1` dan pada `vlan-ids=10` ubah menjadi `tagged=bridge-lan,ether2 untagged=ether3`.
3. **Buat 1 SSID Wi-Fi saja** (mis. `Kantor-Net` — Open atau WPA2-PSK standar jika ingin enkripsi udara, **bukan** WPA-Enterprise):
   - Arahkan SSID ke **VLAN ID `50` (tagged)**.
   - **WAJIB aktifkan Client Isolation / L2 Isolation** agar antar perangkat HP/laptop tidak saling berkomunikasi di Layer-2.
   - **Nonaktifkan DHCP server & NAT lokal di AP** (AP wajib mode Bridge/L2 saja agar IP dan login dikendalikan RB3011).
4. **Jangan** membuat SSID lain yang mengarah ke VLAN 10/20/99 agar tidak ada celah bypass Hotspot.

### Menambah Role / Dynamic Pool Baru di Masa Depan
1. Di dashboard **Role & VLAN (`/roles`)**, tambah Role baru (mis. `Staff`, `VLAN 40`, `Subnet 10.50.40.0/24`, `MikroTik IP Pool = pool-vlan40`, `MikroTik Address-List = vlan-staff`, limit `20M/50M`).
2. Di Terminal MikroTik RB3011, tambahkan pool & aturan firewall yang sesuai (template sudah ada di bagian 6 file `.rsc`):
   ```routeros
   /ip/pool add name=pool-vlan40 ranges=10.50.40.10-10.50.40.240
   /ip/firewall/address-list add list=INTERNAL-NETS address=10.50.40.0/24 comment="Pool Role Staff"
   /ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-staff dst-address-list=INTERNAL-NETS action=drop place-before=[find comment="BLOCK All Other Hotspot Traffic"]
   /ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-staff out-interface-list=WAN action=accept place-before=[find comment="BLOCK All Other Hotspot Traffic"]
   ```
   *(User dengan Role `Staff` langsung otomatis mendapat IP dari `pool-vlan40` tanpa perlu mengubah port LAN atau SSID Wi-Fi.)*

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

1. **Mengatur Role, Dynamic Pool & VLAN (`/roles`)**
   - Tambah/ubah Role (mis. `Staff`, `VLAN 40`, `MikroTik IP Pool = pool-vlan40`, `MikroTik Address-List = vlan-staff`, limit `20M/50M`).
   - Backend otomatis memperbarui tabel FreeRADIUS `radgroupreply` (`Framed-Pool`, `Mikrotik-Address-List`, `Mikrotik-Rate-Limit`, `Acct-Interim-Interval`, `Tunnel-*`).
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
- `Mikrotik-Address-List = "vlan-mgmt"`
- `Framed-Pool = "pool-vlan10"`

### A2. Verifikasi Hotspot, Dynamic `to-address` & Address-List di MikroTik
Setelah user login lewat browser di `vlan50-access`, jalankan di Terminal RouterOS v7:
```routeros
/ip/hotspot/active/print
/ip/hotspot/host/print
/ip/firewall/address-list/print where dynamic=yes
/radius/monitor 0 once
```
Pastikan pada `/ip/hotspot/host/print`:
- kolom `address` menunjukkan IP DHCP sementara (`172.16.50.x`),
- kolom `to-address` berubah otomatis ke IP pool sesuai Role di dashboard (`10.71.33.x` untuk `mgmt`, `10.50.22.x` untuk `bod`, `192.168.22.x` untuk `guest`).
Dan pada `/ip/firewall/address-list/print where dynamic=yes`, IP user masuk ke `vlan-mgmt`, `vlan-bod`, atau `vlan-guest` sesuai Role-nya.

### B. Debug FreeRADIUS Secara Langsung
Gunakan `docker compose` agar memakai image hasil build yang sudah menyertakan `libpq`:
```bash
cd /opt/netmonitor
docker compose stop freeradius
docker compose run --rm freeradius -X
```
Setelah selesai debugging, tekan `Ctrl+C` lalu nyalakan kembali service normal:
```bash
docker compose start freeradius
```

### C. Periksa Tabel `radacct` di PostgreSQL
```bash
docker exec -it netmonitor-postgres psql -U radius -d radius -c \
  "SELECT username, framedipaddress, acctinputoctets, acctoutputoctets, acctstarttime, acctstoptime FROM radacct ORDER BY acctstarttime DESC LIMIT 10;"
```

### D. Masalah Umum & Solusinya
| Gejala | Penyebab Umum | Solusi |
|---|---|---|
| User berhasil login Hotspot tetapi **`to-address` masih `172.16.50.x`** (tidak sesuai pool Role) | `address-pool` pada `/ip/hotspot` atau `/ip/hotspot/user/profile` belum `none`, atau `Framed-Pool` belum diisi di dashboard | Set `address-pool=none` pada Hotspot server & user profile `default`, lalu pastikan nama `MikroTik IP Pool` di menu **Role & VLAN** sama persis dengan `/ip/pool` di RB3011. |
| User berhasil login Hotspot tapi **tidak dapat internet** | `Mikrotik-Address-List` kosong / beda nama dengan rule firewall `forward`, atau rule `BLOCK All Other Hotspot Traffic` berada di atas rule `accept` | Cek `/ip/firewall/address-list/print where dynamic=yes` dan pastikan urutan rule `accept` tiap Role berada **di atas** rule `BLOCK All Other Hotspot Traffic`. |
| Admin Role `MGMT` (`10.71.33.x`) tidak bisa membuka dashboard `:3000` / `:4000` / `:8080` | UFW di Ubuntu belum mengizinkan subnet `10.71.33.0/24` | Jalankan `sudo ufw allow from 10.71.33.0/24 to any port 3000,4000,8080 proto tcp` dan `sudo ufw allow from 10.71.33.0/24 to any port 53`. |
| User bisa login 802.1X tapi **tidak pindah VLAN** | Atribut VLAN terjebak di `inner-tunnel` atau duplikat di `Access-Accept` | Pastikan `use_tunneled_reply = no` di `infra/freeradius/mods-enabled/eap` dan blok `update outer.session-state` lengkap ada di `sites-enabled/inner-tunnel` (agar atribut disalin sekali tanpa duplikasi). |
| Semua log AdGuard tertulis **IP router (`10.71.32.1`)**, bukan IP user | Ada rule `srcnat masquerade` pada trafik antar-VLAN, atau pada Hotspot redirect DNS masih di `chain=dstnat` sehingga DNS proxy port `64872` membajak query user | Batasi `masquerade` hanya ke `out-interface-list=WAN`, dan pindahkan rule redirect DNS user login (`hotspot=auth`) ke **`chain=pre-hotspot`**. |
| Log DNS user **LAN 802.1X tidak kelihatan / belum terpetakan** | `radacct` 802.1X bekerja di Layer-2 sehingga tidak mengirim `Framed-IP-Address`, atau browser memakai Secure DNS (DoH) | Aktifkan **MikroTik RouterOS v7 REST API** di menu **Pengaturan** atau pasang DHCP `lease-script` webhook ke `/api/integrations/mikrotik/dhcp-lease`, lalu matikan DoH/Secure DNS di browser/OS client dan blokir TCP/UDP `853`. |
| Log DNS user **kosong** di dashboard | `anonymize_client_ip` aktif di AdGuard, atau client memakai Private DNS (DoT/DoH) | Nonaktifkan `anonymize_client_ip`, aktifkan querylog, dan pastikan firewall RB3011 memblokir TCP/UDP 853 serta men-`dst-nat` port 53 ke `10.71.32.10`. |
| Klik **Putus** berhasil tetapi user **LAN 802.1X masih mendapat internet** | (1) `reject-vlan-id=200` aktif di `/interface/dot1x/server` sehingga user jatuh ke VLAN Guest yang punya internet; (2) akun tidak di-suspend sehingga Windows auto-reconnect dalam ~1 detik; (3) CoA/REST API belum aktif atau port LAN (`ether6`–`ether9`) belum memakai `dot1x` | Hapus `reject-vlan-id=200` pada `/interface/dot1x/server`, gunakan opsi **Putus & Suspend** di modal Putus Sesi, aktifkan **RADIUS CoA + MikroTik REST API** di menu **Pengaturan** (untuk flush `dot1x/active` & `firewall/connection`), dan pastikan semua port LAN client mengaktifkan `dot1x`. |
| Reset password berhasil tetapi user **tidak otomatis logout** | Port CoA UDP `3799` diblokir, `Message-Authenticator` gagal, atau secret beda | Cek `/radius/incoming/print`, rule firewall input UDP `3799` di RB3011, aktifkan MikroTik REST API sebagai fallback, dan uji dari menu **Pengaturan → Test Paket CoA**. |
| Upload/Download terlihat `0 B` | `Acct-Interim-Interval` tidak dikirim / Accounting port `1813` tidak masuk | Pastikan port `1813/udp` terbuka di UFW & Docker, dan `/radius/monitor 0 once` di MikroTik menampilkan `accounting-requests > 0`. |
| Buka dashboard dari perangkat lain lalu reload gagal karena **`:3000` hilang** | Build frontend lama memakai prerender subdirektori + Nginx port `80`, sehingga redirect direktori menghilangkan `:3000` (dan bisa ter-cache `301` di browser) | Pastikan Nginx listen langsung di port `3000`, memakai `try_files $uri /index.html;`, proxy `/api/` ke `backend:4000`, volume `./frontend/nginx.conf` ter-mount di `docker-compose.yml`, rebuild container (`docker compose up -d --build frontend backend`), lalu lakukan hard-refresh (`Ctrl+Shift+R`) / coba mode Incognito. |
| Login **LAN 802.1X (`dot1x`)** sukses (`Access-Accept` di log dashboard) tetapi client **tidak dapat IP DHCP (`169.254.x.x`)** | (1) Atribut `Tunnel-*` duplikat karena `use_tunneled_reply = yes` dan `outer.session-state` aktif bersamaan; (2) Port `dot1x` (`ether4`/`ether5`) masih ada di `untagged` statis `/interface/bridge/vlan`; (3) Delay RSTP karena `edge=yes` belum aktif; atau (4) `VLAN ID` Role di dashboard (mis. default `10`/`20`/`99`) tidak cocok dengan VLAN + DHCP Server RB3011 (`1`/`500`/`200`) | Set `use_tunneled_reply = no` di `infra/freeradius/mods-enabled/eap` dan restart FreeRADIUS; hapus port `dot1x` dari `untagged` statis di `/interface/bridge/vlan` dan set `pvid=1 edge=yes hw=no frame-types=admit-all`; samakan `VLAN ID` Role di menu **Role & VLAN** dengan DHCP VLAN RB3011; lalu jalankan **Diagnosa RB3011 (Hotspot / 802.1X)** & **Resync Role → RADIUS** di menu **Pengaturan**. |
| Mode **Hotspot 2 VLAN** (`vlan10-mgmt` & `vlan50-access`, Opsi 3) tetapi klien LAN tetap dapat **`169.254.x.x`** setelah login | `/interface/dot1x/server` masih aktif sehingga bentrok dengan Hotspot dan mencoba memindahkan port ke VLAN `20`/`99` yang tidak ada di `bridge-lan` | Terapkan patch [`mikrotik/rb3011-opsi3-hotspot-patch.rsc`](../mikrotik/rb3011-opsi3-hotspot-patch.rsc) (menonaktifkan `dot1x`, mengembalikan `ether4`–`ether9` ke `pvid=50 edge=yes`, memastikan `address-pool=none` dan pool `pool-vlan10/20/99` ada), lalu klik **Resync Role → RADIUS** dan **Diagnosa RB3011 (Hotspot / 802.1X)** di menu **Pengaturan**. |
| User Hotspot sudah login (`Hotspot → Active`, `Access-Accept`), upload (`Rx`) naik tetapi **download (`Tx`) = `0 bps` (`↓ 0 B`)**, browser terus loading login & tidak ada internet | (1) IP gateway sekunder untuk subnet `Framed-Pool` (mis. `10.71.33.1/24` / `10.61.33.1/24`, `10.50.22.1/24` / `10.50.66.1/24`, `192.168.22.1/24` / `192.168.66.1/24`) belum ada di `vlan50-access` sehingga trafik balik ke `to-address` terlempar kembali ke WAN (`0.0.0.0/0`); (2) Server Ubuntu tidak memiliki `default via <GATEWAY_IP>` pada `ip route` sehingga balasan DNS AdGuard Home gagal kembali ke subnet pool | (1) Tambahkan IP `.1/24` tiap subnet `Framed-Pool` pada `interface=vlan50-access` (lihat [`mikrotik/rb3011-opsi3-hotspot-patch.rsc`](../mikrotik/rb3011-opsi3-hotspot-patch.rsc)); (2) Pastikan server Ubuntu memiliki default route ke RB3011 (`sudo ip route replace default via <IP_GW_VLAN10> dev <NIC>` dan simpan permanen di Netplan). |

---

## 8. Checklist Keamanan Produksi
- [ ] `DEMO_MODE=false` pada `.env` produksi.
- [ ] Password PostgreSQL, `JWT_SECRET`, RADIUS Secret, Admin AdGuard, dan Admin Dashboard sudah diganti semua.
- [ ] Akses Web Dashboard (`:3000`), Backend API (`:4000`), dan AdGuard UI (`:8080`) dibatasi hanya dari VLAN 10 Mgmt / VPN Admin (atau taruh di belakang Nginx/Caddy HTTPS).
- [ ] Gunakan sertifikat TLS valid pada FreeRADIUS EAP untuk 802.1X kantor.
- [ ] Jadwalkan backup harian database PostgreSQL (`pg_dump -U radius radius > backup.sql`).
