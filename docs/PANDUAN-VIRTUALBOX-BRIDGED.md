# Panduan Deployment NetMonitor IT di Ubuntu Server (VirtualBox — Opsi A: Bridged LAN)

Panduan ini dibuat khusus untuk menjalankan stack **NetMonitor IT** (PostgreSQL + FreeRADIUS + AdGuard Home + Backend Hono + Frontend Nuxt 3) pada **Ubuntu Server 22.04 / 24.04 LTS** di **VirtualBox** menggunakan **Opsi A (`Bridged Adapter` + Kabel LAN Ethernet)** dan skema IP default proyek.

---

## 1. Topologi Jaringan (Opsi A — Bridged LAN)

```mermaid
flowchart LR
    ISP[ISP / Internet] --> M[MikroTik RB3011UiAS-RM\nVLAN 10: 10.71.32.1/24]
    M -->|ether3: Access VLAN 10\nKabel LAN| NIC[NIC Ethernet PC Windows\nHost VirtualBox]
    NIC -->|VirtualBox Bridged Adapter| VM[Ubuntu Server VM\n10.71.32.10/24]
    subgraph Docker Compose di /opt/netmonitor
        VM --> FR[FreeRADIUS :1812/:1813 UDP]
        VM --> AG[AdGuard Home :53, :8080]
        VM --> PG[(PostgreSQL)]
        VM --> BE[Backend API :4000]
        VM --> FE[Dashboard Web :3000]
    end
```

### Skema IP Default (Hotspot Terpadu + Segmen IP per Role `Framed-Pool`)
| Peran | VLAN / Pool | Subnet / Alamat IP | Keterangan |
|---|---|---|---|
| Gateway MikroTik RB3011 | VLAN 10 Mgmt | `10.71.32.1/24` | NAS RADIUS & CoA (`UDP 3799`) |
| **Ubuntu Server VM (NetMonitor)** | **VLAN 10 Mgmt** | **`10.71.32.10/24`** | FreeRADIUS, AdGuard DNS, Dashboard, API |
| Gerbang Login Hotspot | VLAN 50 (`pool-access`) | `172.16.50.0/24` | DHCP awal sebelum login Hotspot |
| Pool Role MGMT | `pool-vlan10` | `10.71.33.0/24` | `to-address` Role `mgmt` (`vlan-mgmt`) |
| Pool Role BOD | `pool-vlan20` | `10.50.22.0/24` | `to-address` Role `bod` (`vlan-bod`) |
| Pool Role Guest | `pool-vlan99` | `192.168.22.0/24` | `to-address` Role `guest` (`vlan-guest`) |
| Port Darurat MikroTik | Off-Bridge (`ether10`) | `192.168.88.1/24` | Manajemen aman saat apply `.rsc` |

---

## 2. Persiapan PC Host Windows

1. **Hubungkan PC/laptop host dengan kabel LAN (Ethernet)** ke jaringan MikroTik (untuk produksi akhir: port **`ether3`**, access VLAN 10).
   - Gunakan **Ethernet**, hindari Wi-Fi untuk Bridged Adapter karena banyak driver Wi-Fi membatasi MAC spoofing sehingga trafik RADIUS/DNS gagal atau tidak stabil.
2. **Matikan Sleep / Hibernate di Windows** (karena jika host Windows tertidur, VM Ubuntu ikut berhenti dan DNS/RADIUS seluruh kantor terputus):
   - Buka **Settings → System → Power & battery → Screen and sleep** → atur *Put my device to sleep* ke **Never** saat tercolok daya.
3. **Pastikan PC Windows tetap terhubung ke jaringan stabil** (matikan opsi hemat daya *Allow the computer to turn off this device to save power* pada properti NIC Ethernet di *Device Manager* bila perlu).

---

## 3. Konfigurasi VM VirtualBox Langkah demi Langkah

1. Buat VM baru (atau matikan VM yang sudah ada terlebih dahulu):
   - **OS:** Ubuntu (64-bit) — Ubuntu Server 22.04 atau 24.04 LTS.
   - **Memory (RAM):** **4096 MB (4 GB)** *(jika hanya 2 GB, skrip auto-setup akan otomatis membuat swap 2 GB)*.
   - **Processors (CPU):** **2 Core** atau lebih.
   - **Hard Disk:** **30 GB** (VDI, Dynamically Allocated).
2. Buka **Settings → Network → Adapter 1**:
   - Centang **Enable Network Adapter**.
   - **Attached to:** `Bridged Adapter`.
   - **Name:** Pilih kartu jaringan **Ethernet fisik** PC Anda (bukan Wi-Fi atau virtual adapter).
   - Klik **Advanced**:
     - **Adapter Type:** `Intel PRO/1000 MT Desktop` (default).
     - Centang **Cable Connected**.
3. Saat instalasi Ubuntu Server:
   - Centang **Install OpenSSH server** agar Anda bisa login SSH dari PowerShell Windows.
   - Tidak perlu mengaktifkan snap `docker` bawaan installer — skrip auto-setup akan memasang Docker Engine & Compose v2 resmi secara otomatis.
4. Setelah instalasi selesai, login di console VirtualBox dan cek IP sementara serta nama interface:
   ```bash
   ip -br a
   ```
   Lalu login lewat **PowerShell / Windows Terminal** di Windows supaya mudah copy-paste:
   ```powershell
   ssh <username_ubuntu>@<IP_VM_SAAT_INI>
   ```

---

## 4. Memasukkan Proyek ke `/opt/netmonitor`

> **PENTING:** **Jangan** menjalankan Docker Compose dari VirtualBox **Shared Folder** (`/media/sf_*`). Filesystem `vboxsf` sering menyebabkan error permission dan locking pada PostgreSQL maupun AdGuard Home. Selalu simpan di disk Linux asli seperti `/opt/netmonitor`.

Pilih salah satu cara berikut:

### Cara 1 — Clone langsung dari GitHub (di terminal SSH Ubuntu VM)
```bash
sudo mkdir -p /opt/netmonitor
sudo chown $USER:$USER /opt/netmonitor
git clone https://github.com/itstaffbsh/monitoring.git /opt/netmonitor
cd /opt/netmonitor
```

### Cara 2 — Transfer langsung dari `D:\monitoring` Windows (di PowerShell Windows)
Cocok jika repositori bersifat private atau belum setup kredensial Git di VM. Perintah ini otomatis melewati `node_modules`, `.nuxt`, `.output`, dan `.git`:
```powershell
ssh <username_ubuntu>@<IP_VM_SAAT_INI> "sudo mkdir -p /opt/netmonitor && sudo chown `$USER:`$USER /opt/netmonitor"
tar --exclude="node_modules" --exclude=".nuxt" --exclude=".output" --exclude=".git" -czf - -C D:\monitoring . | ssh <username_ubuntu>@<IP_VM_SAAT_INI> "tar -xzf - -C /opt/netmonitor"
```

---

## 5. Menjalankan Auto-Setup (`scripts/setup-ubuntu-vbox.sh`)

Skrip [`scripts/setup-ubuntu-vbox.sh`](../scripts/setup-ubuntu-vbox.sh) akan otomatis melakukan:
- Mengatur zona waktu `Asia/Jakarta`, mengaktifkan NTP, dan membuat swap 2 GB bila RAM < 3.5 GB.
- Memasang paket prasyarat (`curl`, `git`, `ufw`, `openssl`, `python3`), **Docker Engine**, dan **Docker Compose v2**.
- Mematikan stub listener `systemd-resolved` untuk membebaskan **port 53**.
- Membuat `.env` (`DEMO_MODE=false`, `MIKROTIK_COA_ENABLED=true`, permission `600`).
- Memperbarui password & secret secara **idempoten** di:
  - `infra/freeradius/mods-enabled/sql`
  - `infra/freeradius/clients.conf` (khusus blok `client mikrotik-rb3011`)
  - `infra/postgres/init.sql` (tabel `nas`)
- Menghasilkan file siap pakai (tidak ter-commit ke Git):
  - `mikrotik/rb3011-ros7-generated.rsc` (sudah berisi IP & RADIUS secret Anda)
  - `infra/netplan/99-netmonitor-static-generated.yaml`
- Menjalankan `docker compose up -d --build` dan memeriksa `/api/health`.
- Mengaktifkan firewall **UFW** dengan **`OpenSSH` diizinkan terlebih dahulu**.

### Jalankan skrip (di terminal SSH Ubuntu VM):
```bash
cd /opt/netmonitor
sudo bash scripts/setup-ubuntu-vbox.sh
```

> **Tips CRLF:** Jika file skrip pernah diedit di Windows dan muncul error `/usr/bin/env: 'bash\r': No such file or directory`, bersihkan terlebih dahulu dengan:
> ```bash
> sed -i 's/\r$//' scripts/*.sh
> ```

### Pilih Skenario Saat Menjalankan Setup

- **Skenario 1 — VM saat ini masih di jaringan DHCP kantor/rumah (sebelum dicolok ke `ether3` VLAN 10):**
  1. Saat diminta prompt input IP, **tetap tekan Enter** agar memakai default `10.71.32.10/24` & gateway `10.71.32.1` (agar Docker build frontend langsung memakai IP produksi final).
  2. Biarkan skrip mengunduh Docker image dan membangun seluruh container hingga selesai.
  3. Pada prompt terakhir (*"Apakah VM sudah terhubung ke VLAN 10 MikroTik dan ingin menjalankan scripts/apply-static-ip.sh sekarang?"*), pilih **`N`**.
  4. Catat semua kredensial yang tercetak di ringkasan akhir.
  5. Setelah MikroTik siap dan kabel LAN PC host sudah dipindahkan ke port VLAN 10 (`ether3`), jalankan:
     ```bash
     sudo bash /opt/netmonitor/scripts/apply-static-ip.sh
     ```
     *(Skrip akan mem-backup Netplan lama ke `/root/netplan-backup-*`, mematikan overwrite dari `cloud-init`, dan menerapkan IP statis dengan `netplan try` yang otomatis rollback dalam 120 detik jika koneksi bermasalah.)*

- **Skenario 2 — VM sudah langsung berada di VLAN 10 (`10.71.32.0/24`):**
  1. Jalankan `sudo bash scripts/setup-ubuntu-vbox.sh`, tekan Enter untuk memakai seluruh nilai default.
  2. Pada prompt terakhir, Anda boleh memilih **`Y`** untuk menerapkan IP statis `10.71.32.10/24` dengan aman melalui `netplan try`.

> **Catatan Re-Run:** Jika Anda menjalankan ulang skrip dengan password PostgreSQL baru padahal volume database lama sudah pernah dibuat, PostgreSQL tidak menerapkan ulang `init.sql`. Untuk reset total dari awal (data lama akan terhapus!), jalankan:
> ```bash
> cd /opt/netmonitor && docker compose down -v && docker compose up -d --build
> ```

---

## 6. Setup Awal AdGuard Home & Menutup Port Wizard `3001`

1. Buka browser dari PC di VLAN 10 (atau dari IP sementara yang dicetak skrip saat setup):
   ```
   http://10.71.32.10:3001
   ```
2. Pada wizard AdGuard Home:
   - **Admin Web Interface:** All interfaces, port **`80`** *(tetap diakses lewat `:8080` dari luar container)*.
   - **DNS Server:** All interfaces, port **`53`**.
   - Buat akun admin dengan **username & password yang sama persis** seperti yang tampil di ringkasan `setup-ubuntu-vbox.sh`.
3. Login ke Web UI AdGuard Home di `http://10.71.32.10:8080`:
   - Buka **Settings → DNS settings** → pastikan **Anonymize client IP** dalam keadaan **NONAKTIF (`false`)**.
   - Buka **Settings → General settings** → pastikan **Enable query log** aktif (retensi minimal `7 days` / `168h`).
4. **Tutup port wizard `3001`** di firewall UFW agar tidak bisa diakses lagi:
   ```bash
   sudo ufw delete allow from 10.71.32.0/24 to any port 3001 proto tcp
   ```
   *(Jika skrip sebelumnya menambahkan rule sementara untuk IP SSH di luar `10.71.32.0/24`, hapus juga sesuai perintah yang tercetak di akhir skrip.)*

---

## 7. Menerapkan Konfigurasi MikroTik RB3011

Skrip auto-setup telah membuat file [`mikrotik/rb3011-ros7-generated.rsc`](../mikrotik/rb3011-ros7-generated.rsc) yang sudah otomatis terisi IP server `10.71.32.10`, IP router `10.71.32.1`, dan RADIUS secret Anda.

1. Ambil file tersebut ke PC Windows lewat PowerShell:
   ```powershell
   scp <username_ubuntu>@10.71.32.10:/opt/netmonitor/mikrotik/rb3011-ros7-generated.rsc D:\monitoring\mikrotik\
   ```
2. Colokkan kabel laptop admin ke port darurat off-bridge **`ether10`** (`192.168.88.1/24`), lalu backup konfigurasi router saat ini:
   ```routeros
   /system/backup/save name=sebelum-netmonitor
   /export file=sebelum-netmonitor
   ```
3. Periksa kembali interface WAN (default `ether1`) di dalam file `.rsc`, lalu terapkan per blok melalui **New Terminal** WinBox sesuai [PANDUAN-IMPLEMENTASI-MIKROTIK-RB3011.md](PANDUAN-IMPLEMENTASI-MIKROTIK-RB3011.md#4-konfigurasi-mikrotik-rb3011uias-rm-routeros-v7).
4. **Terakhir**, baru aktifkan `vlan-filtering=yes` setelah memastikan akses via `ether10` tetap berjalan.

---

## 8. Verifikasi End-to-End

1. **Cek kesehatan API Backend:**
   ```bash
   curl http://10.71.32.10:4000/api/health
   ```
   Harus mengembalikan JSON `{"status":"ok","dbDriver":"postgres","demoMode":false,...}`.
2. **Cek status semua container:**
   ```bash
   cd /opt/netmonitor && docker compose ps
   ```
   Pastikan `postgres` berstatus `healthy`, dan `freeradius`, `adguard`, `backend`, `frontend` berstatus `Up`.
3. **Buka Dashboard NetMonitor:** `http://10.71.32.10:3000`
   - Login dengan email & password admin dari ringkasan skrip.
   - Buka menu **Pengaturan**:
     - Klik **Test Koneksi AdGuard** (URL `http://adguard:80`) → harus hijau **Terhubung**.
     - Klik **Test Paket CoA** → balasan **Disconnect-NAK diterima** menandakan komunikasi UDP `3799` & secret dengan RB3011 sudah cocok.
4. **Cek querylog AdGuard:**
   - Dari client Hotspot (`10.71.33.x` / `10.50.22.x` / `192.168.22.x`), akses sebuah website, lalu pastikan domain muncul di `http://10.71.32.10:8080` dengan **IP `to-address` asli client** (bukan `10.71.32.1`) dan tersinkronisasi ke dashboard NetMonitor.
5. **Uji autentikasi FreeRADIUS:**
   - Buat 1 user uji di menu **Manajemen User**, lalu uji dari terminal Ubuntu VM:
     ```bash
     docker exec -it netmonitor-freeradius radtest user.uji@company.local 'PasswordUser' 127.0.0.1 0 testing123
     ```
   - Harus menampilkan `Received Access-Accept` beserta `Framed-Pool`, `Mikrotik-Address-List`, `Mikrotik-Rate-Limit`, dan `Acct-Interim-Interval`.

---

## 9. Operasional & Tips Produksi VirtualBox

1. **Ambil Snapshot setelah stabil:**
   - Matikan VM secara normal (`sudo poweroff`), lalu di VirtualBox klik **Snapshots → Take** (mis. nama: `NetMonitor-Produksi-Baseline`).
2. **Jalankan tanpa jendela GUI (Headless Mode):**
   - Semua container memakai `restart: unless-stopped`, sehingga otomatis aktif saat VM boot.
   - Mulai VM dari PowerShell Windows tanpa membuka jendela konsol:
     ```powershell
     & "C:\Program Files\Oracle\VirtualBox\VBoxManage.exe" startvm "<Nama_VM>" --type headless
     ```
3. **Auto-Start VM saat Windows Boot (Task Scheduler):**
   - Buka **Task Scheduler → Create Task**:
     - **General:** Centang *Run whether user is logged on or not* & *Run with highest privileges*.
     - **Triggers:** *At startup* (tambahkan delay `30 seconds` agar driver jaringan Ethernet siap).
     - **Actions:** Program `C:\Program Files\Oracle\VirtualBox\VBoxManage.exe`, Arguments `startvm "<Nama_VM>" --type headless`.
4. **Hindari *Save the machine state* terlalu lama:**
   - Menyimpan state VM sering menyebabkan jam sistem (*clock drift*) melenceng, yang bisa mengganggu timestamp log DNS, accounting `radacct`, dan masa berlaku token JWT. Gunakan shutdown bersih (`sudo poweroff`).
5. **Backup database berkala:**
   ```bash
   docker exec netmonitor-postgres pg_dump -U radius radius > /opt/backup-radius-$(date +%F).sql
   ```

---

## 10. Troubleshooting Khusus VirtualBox Bridged

| Gejala | Penyebab Umum | Solusi |
|---|---|---|
| VM tidak dapat IP / tidak bisa `ping 10.71.32.1` | Adapter salah pilih (Wi-Fi/virtual), kabel tidak di port VLAN 10 (`ether3`), atau *Cable Connected* mati | Pastikan **Adapter 1 = Bridged Adapter** ke NIC **Ethernet fisik**, *Cable Connected* dicentang, dan kabel LAN terhubung ke port untagged VLAN 10. |
| Build frontend Nuxt gagal / container `Killed` (exit `137`) | Kehabisan RAM (OOM) saat `npm run generate` | Naikkan RAM VM ke **4 GB** atau pastikan swap 2 GB aktif (`free -h`). |
| Build Docker gagal saat `npm ci` (`ECONNRESET` / `exit code: 152`) | Koneksi ke `registry.npmjs.org` terputus/reset saat mengunduh paket npm (pesan `npm warn deprecated` bisa diabaikan) | Dockerfile kini otomatis retry 5x dengan cache npm persisten, IPv4-first, dan koneksi dibatasi (`maxsockets=4`). Jika ISP masih sering memutus koneksi ke registry resmi, jalankan dengan mirror: `NPM_REGISTRY=https://registry.npmmirror.com docker compose up -d --build`. |
| Container `adguard` gagal start (`address already in use` port 53) | `systemd-resolved` masih aktif atau service DNS lain memakai port 53 | Cek `sudo ss -tulpn \| grep :53`, pastikan `DNSStubListener=no` di `/etc/systemd/resolved.conf`, lalu `sudo systemctl restart systemd-resolved`. |
| Error `/usr/bin/env: 'bash\r': No such file or directory` | File `.sh` tersimpan dengan line ending Windows (CRLF) | Jalankan `sed -i 's/\r$//' scripts/*.sh`, lalu ulangi `sudo bash scripts/setup-ubuntu-vbox.sh`. |
| DNS & login jaringan kantor tiba-tiba putus | PC host Windows masuk mode Sleep / Hibernate | Nonaktifkan Sleep/Hibernate di Windows Power Settings dan nyalakan ulang VM. |
| Dashboard web bisa dibuka, tetapi login API gagal / CORS error | IP VM berubah setelah build (`NUXT_PUBLIC_API_BASE` masih IP lama) | Update `CORS_ORIGIN` & `NUXT_PUBLIC_API_BASE` di `.env`, lalu jalankan `docker compose up -d --build frontend backend`. |
| Password DB tidak cocok saat re-run skrip | Volume PostgreSQL lama sudah terinisialisasi | Hanya jika memang ingin reset dari nol (menghapus data): `docker compose down -v && docker compose up -d --build`. |
| Error permission / locking pada PostgreSQL atau AdGuard | Proyek dijalankan dari VirtualBox Shared Folder (`/media/sf_*`) | Pindahkan proyek ke disk Linux asli seperti `/opt/netmonitor`. |
