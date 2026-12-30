# Panduan Lengkap Implementasi NetMonitor
## FreeRADIUS + AdGuard Home API + MikroTik RB3011UiAS-RM (RouterOS v7 — Hotspot Terpadu + Segmen IP per Role)

Panduan ini membahas langkah implementasi lengkap dan optimasi produksi untuk aplikasi **NetMonitor IT**, yang menggabungkan:
- **FreeRADIUS 3.x + PostgreSQL** sebagai pusat autentikasi (email & password), otorisasi **Dynamic IP Pool per Role (`Framed-Pool`)** dan **Address-List (`Mikrotik-Address-List`)**, limit bandwidth (`Mikrotik-Rate-Limit`), pencatatan upload/download (`radacct`), serta pemutusan sesi paksa (**RADIUS CoA UDP 3799**).
- **AdGuard Home API** sebagai DNS Resolver & Filter kantor sekaligus sumber log domain/website yang diakses setiap user.
- **Backend Hono + TypeScript** yang ringan (query batched tanpa N+1, keep-alive REST API, cache korelasi DNS) untuk API dashboard, sinkronisasi log DNS AdGuard → sesi user FreeRADIUS, sampling kecepatan bandwidth, audit/pembersihan IP & firewall RB3011, reset password tunggal/massal, dan CoA Disconnect.
- **Frontend Nuxt 3 (SPA)** sebagai Web Dashboard IT.

---

## 1. Arsitektur Sistem & Alur Kerja (1 Gerbang Hotspot + Segmen IP per Role + Firewall Ringkas)

```mermaid
flowchart LR
    C[Client PC / Laptop / HP] -->|LAN ether4-9 / 1 SSID Wi-Fi VLAN 50| M[MikroTik RB3011UiAS-RM RouterOS v7\nHotspot Terpadu: vlan50-access]
    M -->|Auth UDP 1812 / Acct UDP 1813| FR[FreeRADIUS 3.x]
    FR -->|SQL Read/Write| PG[(PostgreSQL: radius + nm_*)]
    M -->|DNS Port 53 pre-hotspot| AG[AdGuard Home 10.71.32.10]
    BE[NetMonitor Backend Hono] -->|Query/Kelola User, Role/Pool, radacct| PG
    BE -->|REST API Poll /control/querylog| AG
    BE -->|CoA Disconnect UDP 3799 + REST Cleanup| M
    IT[Browser Tim IT] -->|HTTP :3000| FE[Nuxt 3 Dashboard]
    FE -->|REST API :4000| BE
```

### Karakteristik Efisiensi MikroTik RB3011
- **Segmen IP tetap berbeda per Role** melalui `Framed-Pool` (`pool-vlan10` → `10.71.33.x`, `pool-vlan20` → `10.50.22.x`, `pool-vlan99` → `192.168.22.x`) sehingga di WinBox dan log mentah AdGuard langsung terlihat segmen tiap Role.
- **Firewall tetap minimal & konstan**: cukup **3 rule NAT** + **17 rule Filter** (tanpa `INTERNAL-NETS`, tanpa `LAN-ACCESS`, tanpa `dot1x`, dan tanpa perlu menambah rule firewall setiap kali membuat Role baru).
- **Menambah Role baru cukup 2 baris di MikroTik** (`/ip/pool` + IP gateway `.1/24` di `vlan50-access`).

### Alur Login & Pelacakan User
1. Semua perangkat user (kabel LAN maupun **1 SSID Wi-Fi** di AP Enterprise) masuk ke **1 gerbang akses terisolasi `vlan50-access` (`172.16.50.0/24`)** tanpa akses internet sebelum login.
2. User membuka browser → muncul halaman login Hotspot → memasukkan **email & password** dari dashboard NetMonitor.
3. FreeRADIUS memverifikasi ke tabel `radcheck`, lalu mengembalikan atribut `radgroupreply` sesuai Role user:
   - `Framed-Pool := <pool>` (mis. `pool-vlan10`, `pool-vlan20`, `pool-vlan99`) → MikroTik memberi IP 1:1 (`to-address`) sesuai segmen Role
   - `Mikrotik-Address-List := <address-list>` (mis. `vlan-mgmt`, `vlan-bod`, `vlan-guest`) → hanya `vlan-mgmt` yang diizinkan mengakses `vlan10-mgmt`, role lain otomatis terisolasi ke Internet saja
   - `Mikrotik-Rate-Limit := <UP>/<DOWN>`
   - `Acct-Interim-Interval := 60` (update byte upload/download setiap 60 detik)
   - `Session-Timeout := <detik>` (opsional, mis. `14400` untuk Guest 4 jam)
4. MikroTik mengirim **RADIUS Accounting (`Acct-Input-Octets`, `Acct-Output-Octets`, `Framed-IP-Address` = `to-address`)** ke tabel `radacct`.
5. Semua query DNS client yang sudah login (`hotspot=auth`) diarahkan lewat `chain=pre-hotspot` ke **AdGuard Home (`10.71.32.10:53`)** *tanpa* masquerade internal.
6. Backend NetMonitor mengambil `/control/querylog` dari AdGuard API secara berkala dan **mengkorelasikan `client_ip` (`to-address`) + waktu query ke sesi `radacct`**.

---

## 2. Rencana Alamat IP, Pool & Topologi Port MikroTik RB3011UiAS-RM

### Skema Jaringan & Gateway
| Interface / Peran | VLAN ID | Subnet | Gateway RB3011 | Pool | Keterangan |
|---|---|---|---|---|---|
| `vlan10-mgmt` (Infra) | `10` | `10.71.32.0/24` | `10.71.32.1` | `pool-infra` (`.50-.99`) | Server NetMonitor (`10.71.32.10` statik), AP Enterprise & Switch |
| `vlan50-access` (Hotspot) | `50` | `172.16.50.0/24` | `172.16.50.1` | `pool-access` (`.10-.250`) | DHCP awal sebelum user login Hotspot |
| `ether10` (Darurat) | Off-Bridge | `192.168.88.0/24` | `192.168.88.1` | — | Port manajemen darurat saat setup/cleanup `.rsc` |

### Skema Role Default (Tanpa `Tunnel-*`)
| Role | Slug | `Framed-Pool` | Range (`to-address`) | Gateway Sekunder di `vlan50-access` | `Mikrotik-Address-List` | Limit Up / Down | Timeout |
|---|---|---|---|---|---|---|---|
| Management / IT | `mgmt` | `pool-vlan10` | `10.71.33.10-240` | `10.71.33.1/24` | `vlan-mgmt` | `100M / 200M` | Tanpa batas |
| BOD | `bod` | `pool-vlan20` | `10.50.22.10-240` | `10.50.22.1/24` | `vlan-bod` | `100M / 200M` | Tanpa batas |
| Guest / Tamu | `guest` | `pool-vlan99` | `192.168.22.10-240` | `192.168.22.1/24` | `vlan-guest` | `5M / 15M` | `14400s` (4 jam) |

> **Penting:** Gateway sekunder `.1/24` di `vlan50-access` **wajib ada** untuk setiap subnet `Framed-Pool` agar paket balasan internet & AdGuard Home ke `to-address` tidak looping keluar WAN (`Tx = 0 bps`).

---

## 3. Firewall Server Ubuntu (UFW)
```bash
sudo ufw allow OpenSSH
sudo ufw allow from 10.71.32.1 to any port 1812 proto udp      # RADIUS Auth dari RB3011
sudo ufw allow from 10.71.32.1 to any port 1813 proto udp      # RADIUS Acct dari RB3011
sudo ufw allow from 10.71.32.0/24 to any port 53               # DNS dari VLAN 10 Infra
sudo ufw allow from 10.71.33.0/24 to any port 53               # DNS dari Pool Role MGMT
sudo ufw allow from 10.50.22.0/24 to any port 53               # DNS dari Pool Role BOD
sudo ufw allow from 192.168.22.0/24 to any port 53             # DNS dari Pool Role Guest
sudo ufw allow from 10.71.32.0/24 to any port 3000 proto tcp   # Dashboard Web (Infra)
sudo ufw allow from 10.71.33.0/24 to any port 3000 proto tcp   # Dashboard Web (Pool MGMT)
sudo ufw allow from 10.71.32.0/24 to any port 4000 proto tcp   # API Backend (Infra)
sudo ufw allow from 10.71.33.0/24 to any port 4000 proto tcp   # API Backend (Pool MGMT)
sudo ufw allow from 10.71.32.0/24 to any port 8080 proto tcp   # AdGuard Web UI (Infra)
sudo ufw allow from 10.71.33.0/24 to any port 8080 proto tcp   # AdGuard Web UI (Pool MGMT)
sudo ufw enable
```

---

## 4. Konfigurasi & Optimasi MikroTik RB3011UiAS-RM (RouterOS v7)

### Opsi A — Pemasangan Baru (Clean Install)
Gunakan [`mikrotik/rb3011-ros7-setup.rsc`](../mikrotik/rb3011-ros7-setup.rsc) (sesuaikan port AP/server fisik Anda dan placeholder `10.71.32.10`, `10.71.32.1`, `ChangeMeRadiusSecret`, `ether1`).

### Opsi B — Cleanup & Optimasi RB3011 yang Sudah Aktif
Gunakan [`mikrotik/rb3011-opsi3-hotspot-patch.rsc`](../mikrotik/rb3011-opsi3-hotspot-patch.rsc):
- Dibungkus dalam 1 blok `{ ... }` agar seluruh variabel `:local` aman saat di-`/import` maupun di-paste di Terminal WinBox.
- **Tidak menimpa** pemetaan port fisik / AP trunk (`pvid`, `frame-types`, `tagged`, `untagged`).
- Otomatis memulihkan IP utama `vlan50-access`, `pool-vlan10/20/99`, dan gateway sekunder `.1/24` untuk tiap pool bila sempat terhapus.
- Menghapus `dot1x`, `netmonitor-dhcp-sync`, logging debug, VLAN/DHCP/Pool legacy (`vlan500-bod`, `vlan200-guest`), FastTrack, rule firewall/NAT redundan/disabled/invalid, `INTERNAL-NETS`/`INTERNAL-VLANS`, dan `LAN-ACCESS`/`LAN-CLIENTS`.

### Menambah Role Baru di Masa Depan
1. Di **Dashboard → Role & VLAN (`/roles`)**, tambah Role baru (mis. `Staff`, `Subnet = 10.50.40.0/24`, `MikroTik IP Pool = pool-vlan40`, `MikroTik Address-List = vlan-staff`, limit `20M / 50M`).
2. Di Terminal RB3011, cukup tambahkan 2 baris berikut (**tanpa ubah firewall maupun address-list!**):
   ```routeros
   /ip/pool add name=pool-vlan40 ranges=10.50.40.10-10.50.40.240
   /ip/address add address=10.50.40.1/24 interface=vlan50-access comment="GW Pool Role Staff (pool-vlan40)"
   ```
3. Izinkan DNS di UFW Ubuntu: `sudo ufw allow from 10.50.40.0/24 to any port 53`.

---

## 5. Pengujian & Troubleshooting

### A. Tes Autentikasi FreeRADIUS dengan `radtest`
```bash
docker exec -it netmonitor-freeradius radtest budi.santoso@company.local 'PasswordUser' 127.0.0.1 0 testing123
```
Hasil yang benar menampilkan **`Received Access-Accept`** beserta atribut:
- `Acct-Interim-Interval = 60`
- `Mikrotik-Rate-Limit = "100M/200M"`
- `Mikrotik-Address-List = "vlan-mgmt"`
- `Framed-Pool = "pool-vlan10"`
- *(tanpa atribut legacy `Tunnel-*`)*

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
Pastikan pada `/ip/hotspot/host/print`: `address` = `172.16.50.x` dan `to-address` = IP pool Role (`10.71.33.x` / `10.50.22.x` / `192.168.22.x`).

### C. Masalah Umum & Solusinya
| Gejala | Penyebab Umum | Solusi |
|---|---|---|
| Muncul `Configuration error (address pool <pool-vlanXX> not found)` saat login | Pool belum dibuat di RB3011 (atau terhapus) | Jalankan [`mikrotik/rb3011-opsi3-hotspot-patch.rsc`](../mikrotik/rb3011-opsi3-hotspot-patch.rsc) atau buat `/ip/pool` + GW `.1/24` di `vlan50-access`. |
| Login sukses tetapi **`Tx Rate = 0 bps` / tidak ada internet** | IP gateway sekunder `.1/24` untuk subnet `Framed-Pool` belum ada di `vlan50-access` | Jalankan patch atau cek **Diagnosa & Audit RB3011** di menu Pengaturan untuk melihat perintah `/ip/address add ...`. |
| Connect SSID Wi-Fi tetapi **tidak mendapat IP** | Port AP belum di `tagged=` VLAN 50 atau `frame-types` memblokir frame tagged | Pastikan port AP memakai `frame-types=admit-all` dan ada di `tagged=` `vlan-ids=50` (bukan di `untagged=`). |
| Log AdGuard tertulis **IP router**, bukan IP client Role | Ada `srcnat masquerade` internal atau redirect DNS masih di `dstnat` | Batasi `masquerade` ke `out-interface-list=WAN` dan gunakan `chain=pre-hotspot` untuk DNS port 53. |
| Role `MGMT` (`10.71.33.x`) tidak bisa membuka dashboard `:3000` / `:4000` / `:8080` | UFW Ubuntu belum mengizinkan `10.71.33.0/24` | Jalankan rule UFW pada bagian 3 di atas. |
| User tetap langsung online setelah klik **Putus** | Akun belum di-suspend | Aktifkan opsi **Sekaligus Suspend Akun** di modal Putus Sesi. |

---

## 6. Checklist Keamanan Produksi
- [ ] `DEMO_MODE=false` pada `.env` produksi.
- [ ] Password PostgreSQL, `JWT_SECRET`, RADIUS Secret, Admin AdGuard, User REST API MikroTik, dan Admin Dashboard sudah diganti semua.
- [ ] Port wizard AdGuard (`3001`) sudah ditutup di UFW setelah setup selesai.
- [ ] Rule `Drop All Other Input` dan `Drop Unsolicited WAN Forward` aktif di RB3011.
- [ ] Jadwalkan backup harian database PostgreSQL (`pg_dump -U radius radius > backup.sql`).
