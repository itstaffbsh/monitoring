# NetMonitor IT — FreeRADIUS + AdGuard Home API Dashboard (MikroTik RB3011 RouterOS v7)

Aplikasi monitoring jaringan dan manajemen user ringan berbasis **Nuxt 3** (frontend) + **Hono TypeScript** (backend) yang terintegrasi dengan **FreeRADIUS**, **AdGuard Home API**, dan **MikroTik RB3011UiAS-RM (RouterOS v7)**.

## Fitur Utama
- **Manajemen User & Role**: Tambah/edit/suspend user dengan email & password, lalu otomatis terpetakan ke Role → `Framed-Pool` (segmen IP berbeda per Role), `Mikrotik-Address-List`, limit bandwidth (`Mikrotik-Rate-Limit`), dan `Session-Timeout` di tabel FreeRADIUS (`radcheck`, `radreply`, `radusergroup`, `radgroupreply`) tanpa perlu menambah rule firewall baru di MikroTik.
- **Reset Password Tunggal & Massal**: Reset password satu per satu atau **semua sekaligus / per Role / user terpilih** dengan opsi password acak unik per user atau satu password bersama, ekspor **CSV kredensial baru**, audit log tanpa menyimpan password plaintext, dan opsi **RADIUS CoA Disconnect (UDP 3799)** + batch REST API disconnect.
- **Monitoring Upload, Download & Bandwidth**: Grafik real-time & historis upload/download seluruh jaringan, distribusi trafik per Role/segmen, top user, serta monitoring sesi aktif `radacct`.
- **Log Akses Website / DNS (AdGuard Home)**: Sinkronisasi `/control/querylog` AdGuard API yang otomatis **dikorelasikan dengan sesi user FreeRADIUS** (`client_ip` per Role `10.71.33.x` / `10.50.22.x` / `192.168.22.x` + waktu), lengkap dengan filter user/Role/domain/status (`allowed`/`blocked`), Top Domains, dan ekspor CSV.
- **Audit & Pembersihan RB3011**: Deteksi otomatis IP/Pool yatim, rule firewall redundan, address-list statis tak terpakai, interface list, dan config 802.1X lama di MikroTik RB3011UiAS-RM, lengkap dengan tombol pembersihan aman dari halaman Pengaturan.

## Struktur Proyek
```
d:\monitoring
├── backend/                  # API ringan Hono + TypeScript (PostgreSQL & node:sqlite)
├── frontend/                 # Web Dashboard Nuxt 3 (SPA) + Tailwind CSS + Chart.js
├── infra/
│   ├── postgres/init.sql     # Schema standar FreeRADIUS + tabel ekstensi NetMonitor
│   ├── freeradius/           # Konfigurasi SQL, EAP PEAP/TTLS, inner-tunnel Dynamic VLAN
│   └── adguard/              # Template AdGuardHome.yaml (anonymize_client_ip: false)
├── mikrotik/
│   ├── rb3011-ros7-setup.rsc         # Skrip bersih RB3011UiAS-RM Single-Subnet Hotspot (RouterOS v7)
│   └── rb3011-opsi3-hotspot-patch.rsc # Skrip cleanup & optimasi idempoten untuk RB3011 yang sudah aktif
├── scripts/
│   ├── setup-ubuntu-vbox.sh  # Auto-setup Ubuntu Server (VirtualBox Bridged Opsi A)
│   └── apply-static-ip.sh    # Helper penerapan IP statis Netplan yang aman
├── docs/
│   ├── PANDUAN-IMPLEMENTASI-MIKROTIK-RB3011.md  # Panduan implementasi lengkap
│   └── PANDUAN-VIRTUALBOX-BRIDGED.md            # Panduan VirtualBox Opsi A (Bridged LAN)
├── docker-compose.yml
└── .env.example
```

## Quick Start 1 — Mode Uji Coba Lokal (Tanpa Docker / SQLite + Data Demo)
Backend memakai `node:sqlite` bawaan **Node.js 24**, sehingga dapat langsung dijalankan untuk mencoba seluruh fitur dashboard dengan data simulasi (`DEMO_MODE=true`).

1. **Jalankan Backend**
   ```powershell
   cd d:\monitoring\backend
   npm install
   $env:DEMO_MODE="true"
   npm run dev
   ```
   API berjalan di `http://localhost:4000`.

2. **Jalankan Frontend Nuxt 3**
   ```powershell
   cd d:\monitoring\frontend
   npm install
   npm run dev
   ```
   Dashboard berjalan di `http://localhost:3000`.

3. **Login Awal Dashboard**
   - Email: `admin@company.local`
   - Password: `Admin@NetMonitor2026!`

## Quick Start 2 — Mode Produksi (Docker Compose + PostgreSQL + FreeRADIUS + AdGuard Home)
```bash
cp .env.example .env
# Edit .env (set DEMO_MODE=false, secret & password kuat)
# Sesuaikan infra/freeradius/clients.conf & infra/freeradius/mods-enabled/sql
docker compose up -d --build
```

Untuk panduan lengkap konfigurasi server Ubuntu, AdGuard Home, **MikroTik RB3011UiAS-RM RouterOS v7** (Hotspot Terpadu + segmen IP per Role `Framed-Pool` dengan firewall ringkas), dan troubleshooting, baca:
- [docs/PANDUAN-VIRTUALBOX-BRIDGED.md](docs/PANDUAN-VIRTUALBOX-BRIDGED.md) *(deployment Ubuntu Server di VirtualBox — Opsi A Bridged LAN)*
- [docs/PANDUAN-IMPLEMENTASI-MIKROTIK-RB3011.md](docs/PANDUAN-IMPLEMENTASI-MIKROTIK-RB3011.md)
- [mikrotik/rb3011-ros7-setup.rsc](mikrotik/rb3011-ros7-setup.rsc)
