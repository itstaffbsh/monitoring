# ==============================================================================
# NetMonitor — Skrip Konfigurasi MikroTik RB3011UiAS-RM (RouterOS v7)
# Mode: Hotspot Terpadu (vlan50-access) + Segmen IP per Role (Framed-Pool)
#       dengan Firewall Minimal (3 NAT + 17 Filter, tanpa INTERNAL-NETS/dot1x)
# ==============================================================================
# CARA KERJA:
# - Semua user (kabel LAN ether4-ether9 maupun 1 SSID Wi-Fi AP di ether2) masuk
#   ke 1 jaringan akses terisolasi: VLAN 50 (vlan50-access, 172.16.50.0/24).
# - Saat login email & password di captive portal Hotspot, FreeRADIUS membaca
#   Role user di Dashboard NetMonitor dan otomatis mengembalikan:
#     * Framed-Pool           -> IP 1:1 (to-address) berbeda tiap Role
#     * Mikrotik-Address-List -> Grup firewall (vlan-mgmt / vlan-bod / vlan-guest)
#     * Mikrotik-Rate-Limit   -> Limit bandwidth Upload/Download
#     * Acct-Interim-Interval -> Update trafik radacct per 60 detik
#     * Session-Timeout       -> Durasi maksimal sesi (mis. 4 jam untuk Guest)
# - Menambah Role baru cukup menambahkan /ip/pool + 1 IP gateway sekunder di
#   vlan50-access — TIDAK perlu menambah address-list maupun rule firewall baru!
#
# PERINGATAN PENTING SEBELUM MENJALANKAN:
# 1. Cadangkan konfigurasi router terlebih dahulu:
#      /system/backup/save name=sebelum-netmonitor
#      /export file=sebelum-netmonitor
# 2. Pastikan Anda terhubung melalui port darurat OFF-BRIDGE (ether10) agar tidak
#    terkunci saat `vlan-filtering=yes` diaktifkan!
# 3. Jika router masih memakai config bawaan pabrik (defconf), HAPUS FastTrack:
#      /ip/firewall/filter/remove [find action=fasttrack-connection]
#    agar Simple Queue (Mikrotik-Rate-Limit), Hotspot accounting, dan firewall
#    tetap akurat di RB3011UiAS-RM.
# 4. Nilai placeholder berikut otomatis diganti oleh scripts/setup-ubuntu-vbox.sh:
#      - 10.71.32.10          -> IP Server NetMonitor (FreeRADIUS + AdGuard + Dashboard)
#      - 10.71.32.1           -> IP Gateway VLAN 10 Infra / NAS MikroTik
#      - ChangeMeRadiusSecret -> Secret SAMA PERSIS dengan clients.conf & .env
#      - ether1               -> Interface WAN ISP Anda
#
# PEMETAAN PORT RB3011UiAS-RM (Dual Switch Chip QCA8337):
#   Switch 1 (ether1-ether5):
#     - ether1 : WAN / ISP (di luar bridge)
#     - ether2 : Trunk ke Managed Switch / Wi-Fi AP Enterprise
#                Default: PVID 10 untagged (IP manajemen AP 10.71.32.x)
#                + VLAN 50 tagged (1 SSID Wi-Fi Hotspot + Client Isolation ON).
#                *Jika AP memakai VLAN 10 TAGGED untuk manajemen, ubah ether2
#                 ke `pvid=1` dan tambahkan ether2 ke `tagged=` pada vlan-ids=10.
#     - ether3 : Server NetMonitor (Access VLAN 10 Infra, untagged, 10.71.32.10)
#     - ether4 : Access Port Client LAN (PVID 50, horizon=1 isolasi Layer-2)
#     - ether5 : Access Port Client LAN (PVID 50, horizon=1 isolasi Layer-2)
#   Switch 2 (ether6-ether10):
#     - ether6-ether9 : Access Port Client LAN (PVID 50, horizon=1 isolasi Layer-2)
#     - ether10       : EMERGENCY OFF-BRIDGE MANAGEMENT (192.168.88.1/24)
# ==============================================================================

# ------------------------------------------------------------------------------
# 1. Port Emergency Management (ether10 OFF-BRIDGE)
# ------------------------------------------------------------------------------
/interface/ethernet
set [find default-name=ether10] comment="MGMT-OFF-BRIDGE"

/ip/address
add address=192.168.88.1/24 interface=ether10 comment="Emergency Management Off-Bridge"

# ------------------------------------------------------------------------------
# 2. Bridge & Interface VLAN (vlan10-mgmt Infra + vlan50-access Gerbang Hotspot)
# ------------------------------------------------------------------------------
/interface/bridge
add name=bridge-lan vlan-filtering=no protocol-mode=rstp comment="Bridge VLAN Utama NetMonitor"

/interface/vlan
add name=vlan10-mgmt   vlan-id=10 interface=bridge-lan comment="Infra Mgmt: Server NetMonitor, AP & Switch"
add name=vlan50-access vlan-id=50 interface=bridge-lan comment="Gerbang Tunggal Hotspot Client (LAN + Wi-Fi)"

# Daftarkan port ke bridge (ether1=WAN dan ether10=emergency tidak dimasukkan).
# horizon=1 mencegah komunikasi Layer-2 langsung antar client (split-horizon).
# edge=yes mempercepat port masuk forwarding tanpa delay RSTP.
/interface/bridge/port
add bridge=bridge-lan interface=ether2 pvid=10 horizon=1 ingress-filtering=yes comment="Trunk AP Enterprise (Mgmt untagged V10, Wi-Fi tagged V50)"
add bridge=bridge-lan interface=ether3 pvid=10 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Server NetMonitor (FreeRADIUS + AdGuard)"
add bridge=bridge-lan interface=ether4 pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether5 pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether6 pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether7 pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether8 pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether9 pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes comment="Client LAN -> Hotspot VLAN 50"

# Jika manajemen AP memakai VLAN 10 TAGGED:
#   - ubah ether2 di atas menjadi `pvid=1`
#   - pada vlan-ids=10 ubah menjadi `tagged=bridge-lan,ether2 untagged=ether3`
/interface/bridge/vlan
add bridge=bridge-lan vlan-ids=10 tagged=bridge-lan untagged=ether2,ether3 comment="VLAN 10 Infra (Server + AP Mgmt)"
add bridge=bridge-lan vlan-ids=50 tagged=bridge-lan,ether2 untagged=ether4,ether5,ether6,ether7,ether8,ether9 comment="VLAN 50 Gerbang Hotspot"

# ------------------------------------------------------------------------------
# 3. IP Address, DNS Router, IP Pools (Dynamic Framed-Pool) & DHCP Server
# ------------------------------------------------------------------------------
/ip/address
add address=10.71.32.1/24   interface=vlan10-mgmt   comment="GW VLAN 10 Infra (Server & AP)"
add address=172.16.50.1/24  interface=vlan50-access comment="GW VLAN 50 Gerbang Hotspot"
# WAJIB: IP gateway sekunder pada vlan50-access untuk setiap subnet Framed-Pool
# agar paket balasan internet & AdGuard ke to-address (1:1 NAT) punya connected
# route kembali ke vlan50-access (tanpa ini, Tx Rate = 0 bps / tidak ada internet!).
add address=10.71.33.1/24   interface=vlan50-access comment="GW Pool Role MGMT (pool-vlan10)"
add address=10.50.22.1/24   interface=vlan50-access comment="GW Pool Role BOD (pool-vlan20)"
add address=192.168.22.1/24 interface=vlan50-access comment="GW Pool Role Guest (pool-vlan99)"

/ip/dns
set servers=10.71.32.10 allow-remote-requests=yes

/ip/pool
# Pool infrastruktur & DHCP awal sebelum user login Hotspot
add name=pool-infra  ranges=10.71.32.50-10.71.32.99
add name=pool-access ranges=172.16.50.10-172.16.50.250
# Pool dinamis yang diberikan FreeRADIUS via Framed-Pool sesuai Role Dashboard!
# pool-vlan10 memakai 10.71.33.0/24 agar tidak bentrok ARP dengan Infra 10.71.32.0/24.
add name=pool-vlan10 ranges=10.71.33.10-10.71.33.240
add name=pool-vlan20 ranges=10.50.22.10-10.50.22.240
add name=pool-vlan99 ranges=192.168.22.10-192.168.22.240

/ip/dhcp-server
add name=dhcp-infra  interface=vlan10-mgmt   address-pool=pool-infra  lease-time=12h disabled=no
add name=dhcp-access interface=vlan50-access address-pool=pool-access lease-time=4h  disabled=no

/ip/dhcp-server/network
add address=10.71.32.0/24  gateway=10.71.32.1  dns-server=10.71.32.10 comment="VLAN 10 Infra -> AdGuard"
add address=172.16.50.0/24 gateway=172.16.50.1 dns-server=10.71.32.10 comment="VLAN 50 Hotspot -> AdGuard"

# ------------------------------------------------------------------------------
# 4. RADIUS Client (Hotspot-only) + CoA Incoming (UDP 3799)
# ------------------------------------------------------------------------------
/radius
add service=hotspot \
    address=10.71.32.10 \
    secret=ChangeMeRadiusSecret \
    authentication-port=1812 \
    accounting-port=1813 \
    timeout=3000ms \
    src-address=10.71.32.1 \
    comment="FreeRADIUS NetMonitor"

/radius/incoming
set accept=yes port=3799

# ------------------------------------------------------------------------------
# 5. Hotspot Terpadu di vlan50-access (Dynamic Framed-Pool per Role)
# ------------------------------------------------------------------------------
# WAJIB address-pool=none pada Hotspot server DAN user profile default agar
# RouterOS mengikuti atribut `Framed-Pool` dari FreeRADIUS untuk 1:1 NAT
# `to-address` sesuai Role (10.71.33.x / 10.50.22.x / 192.168.22.x).
# JANGAN buat user lokal di /ip/hotspot/user dan JANGAN aktifkan mode `trial`!
/ip/hotspot/profile
add name=hsprof-netmonitor \
    hotspot-address=172.16.50.1 \
    dns-name=login.kantor.local \
    use-radius=yes \
    radius-accounting=yes \
    radius-interim-update=received \
    login-by=http-pap,http-chap

/ip/hotspot
add name=hs-access \
    interface=vlan50-access \
    address-pool=none \
    profile=hsprof-netmonitor \
    disabled=no

/ip/hotspot/user/profile
set default address-pool=none keepalive-timeout=2m shared-users=1

# ------------------------------------------------------------------------------
# 6. Interface List Minimal, NAT (3 Rule) & Firewall Ketat Minimal (17 Rule)
# ------------------------------------------------------------------------------
# Tidak memakai address-list statis (INTERNAL-NETS) dan tidak perlu menambah rule
# setiap kali Role baru dibuat di Dashboard.
/interface/list
add name=WAN
add name=MGMT

/interface/list/member
add list=WAN  interface=ether1
add list=MGMT interface=vlan10-mgmt
add list=MGMT interface=ether10

# Catatan ISP PPPoE: tambahkan interface pppoe-out1 ke list WAN:
#   /interface/list/member add list=WAN interface=pppoe-out1

/ip/firewall/nat
# Masquerade HANYA ke WAN (ether1). JANGAN masquerade trafik antar jaringan internal
# agar AdGuard Home (10.71.32.10) tetap melihat IP to-address asli client
# (10.71.33.x / 10.50.22.x / 192.168.22.x) sesuai Framed-IP-Address di radacct!
add chain=srcnat out-interface-list=WAN action=masquerade comment="NAT Internet Only"

# Paksa semua query DNS port 53 dari user Hotspot YANG SUDAH LOGIN menuju AdGuard Home.
# WAJIB pakai chain=pre-hotspot (bukan dstnat) agar DNS proxy dinamis Hotspot (port 64872)
# tidak membajak query DNS dan menyamarkan IP client menjadi IP router.
add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=udp dst-port=53 action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS UDP Auth -> AdGuard"
add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=tcp dst-port=53 action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS TCP Auth -> AdGuard"

/ip/firewall/filter
# --- INPUT CHAIN (7 rule) ---
add chain=input connection-state=established,related,untracked action=accept comment="Input Established"
add chain=input connection-state=invalid action=drop comment="Drop Invalid Input"
add chain=input in-interface-list=MGMT action=accept comment="Mgmt from VLAN 10 Infra & ether10"
add chain=input in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt action=accept comment="Mgmt from Role MGMT (Hotspot)"
add chain=input in-interface=vlan50-access protocol=udp dst-port=53,67,64872 action=accept comment="Allow Hotspot DHCP & DNS/Proxy UDP"
add chain=input in-interface=vlan50-access protocol=tcp dst-port=53,80,443,64872-64875 action=accept comment="Allow Hotspot Portal TCP"
add chain=input action=drop comment="Drop All Other Input"

# --- FORWARD CHAIN (10 rule) ---
add chain=forward connection-state=established,related,untracked action=accept comment="Forward Established"
add chain=forward connection-state=invalid action=drop comment="Drop Invalid Forward"

# Blokir DNS-over-TLS (TCP 853) & DNS-over-QUIC (UDP 853) agar client tidak mem-bypass AdGuard Home
add chain=forward in-interface=vlan50-access protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass"
add chain=forward in-interface=vlan50-access protocol=udp dst-port=853 action=drop comment="Block DoQ Bypass"

# Izinkan user Hotspot yang sudah login mengakses AdGuard Home DNS
add chain=forward in-interface=vlan50-access hotspot=auth dst-address=10.71.32.10 protocol=udp dst-port=53 action=accept comment="Allow AdGuard DNS UDP (Auth)"
add chain=forward in-interface=vlan50-access hotspot=auth dst-address=10.71.32.10 protocol=tcp dst-port=53 action=accept comment="Allow AdGuard DNS TCP (Auth)"

# Hanya Role Management / IT (address-list vlan-mgmt) yang boleh mengakses VLAN 10 Infra
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt out-interface=vlan10-mgmt action=accept comment="Role MGMT -> VLAN 10 Infra"

# Satu rule terpadu untuk seluruh user Hotspot yang sudah login menuju Internet
add chain=forward in-interface=vlan50-access hotspot=auth out-interface-list=WAN action=accept comment="Hotspot Auth -> Internet"

# Default deny untuk seluruh trafik lain dari vlan50-access (belum login / lintas client / ke internal)
add chain=forward in-interface=vlan50-access action=drop comment="BLOCK All Other Hotspot Traffic"

# Template menambah Role kustom baru (mis. pool-vlan40 — TANPA ubah firewall!):
#   /ip/pool add name=pool-vlan40 ranges=10.50.40.10-10.50.40.240
#   /ip/address add address=10.50.40.1/24 interface=vlan50-access comment="GW Pool Role Staff (pool-vlan40)"

# Tolak koneksi baru tak diminta dari WAN yang tidak melalui dstnat
add chain=forward in-interface-list=WAN connection-state=new connection-nat-state=!dstnat action=drop comment="Drop Unsolicited WAN Forward"

# ------------------------------------------------------------------------------
# 7. AKTIFKAN Bridge VLAN Filtering (PASTIKAN sedang terhubung via ether10!)
# ------------------------------------------------------------------------------
/interface/bridge
set bridge-lan vlan-filtering=yes

# ------------------------------------------------------------------------------
# 8. (Opsional) Debug Logging & User REST API RouterOS v7
# ------------------------------------------------------------------------------
# Logging debug RADIUS dinonaktifkan secara default untuk menghemat RAM/CPU.
# Aktifkan hanya sementara saat troubleshooting:
#   /system/logging add topics=radius,debug action=memory prefix=RADIUS
#
# User REST API RouterOS v7 untuk Diagnosa/Audit, Pembersihan & Force Disconnect:
#   /user/group add name=netmonitor-rest policy=read,write,api,rest-api
#   /user add name=netmonitor group=netmonitor-rest password=GantiPasswordKuat address=10.71.32.10/32

# ------------------------------------------------------------------------------
# PERINTAH VERIFIKASI (jalankan di Terminal RouterOS v7):
#   /ip/address/print
#   /ip/pool/print
#   /ip/firewall/filter/print stats
#   /ip/firewall/nat/print stats
#   /ip/firewall/address-list/print
#   /interface/bridge/vlan/print
#   /radius/print
#   /radius/monitor 0 once
#   /radius/incoming/print
#   /ip/hotspot/active/print
#   /ip/hotspot/host/print
# ------------------------------------------------------------------------------
