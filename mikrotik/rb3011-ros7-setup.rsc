# ==============================================================================
# NetMonitor — Skrip Konfigurasi MikroTik RB3011UiAS-RM (RouterOS v7)
# Mode: 1 Gerbang Hotspot Terpadu (vlan50-access) + Dynamic Framed-Pool & Role
# ==============================================================================
# CARA KERJA:
# - Semua user (kabel LAN ether4-ether9 maupun 1 SSID Wi-Fi AP di ether2) masuk
#   ke 1 jaringan akses terisolasi: VLAN 50 (vlan50-access, 172.16.50.0/24).
# - User TIDAK memilih VLAN sendiri dan TIDAK punya akses internet sebelum login.
# - Saat login email & password di captive portal Hotspot, FreeRADIUS membaca
#   Role user di Dashboard NetMonitor dan otomatis mengembalikan:
#     * Framed-Pool           -> IP 1:1 (to-address) sesuai Role/segmen
#     * Mikrotik-Address-List -> Grup firewall (vlan-mgmt / vlan-bod / vlan-guest)
#     * Mikrotik-Rate-Limit   -> Limit bandwidth Upload/Download
#     * Acct-Interim-Interval -> Update trafik radacct per 60 detik
#     * Session-Timeout       -> Durasi maksimal sesi (mis. 4 jam untuk Guest)
#
# PERINGATAN PENTING SEBELUM MENJALANKAN:
# 1. Cadangkan konfigurasi router terlebih dahulu:
#      /system/backup/save name=sebelum-netmonitor
#      /export file=sebelum-netmonitor
# 2. Pastikan Anda terhubung melalui port darurat OFF-BRIDGE (ether10) agar tidak
#    terkunci saat `vlan-filtering=yes` diaktifkan!
# 3. Jika router masih memakai config bawaan pabrik (defconf), MATIKAN FastTrack:
#      /ip/firewall/filter/disable [find action=fasttrack-connection]
#    agar Simple Queue (Mikrotik-Rate-Limit), Hotspot accounting, dan firewall
#    tetap akurat di RB3011UiAS-RM.
# 4. Ganti nilai berikut sesuai lingkungan Anda (otomatis terisi jika memakai
#    scripts/setup-ubuntu-vbox.sh -> mikrotik/rb3011-ros7-generated.rsc):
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
#                *Jika AP Anda memakai VLAN 10 TAGGED untuk manajemen, ubah
#                 baris ether2 di bagian bridge/port ke pvid=1 dan pindahkan
#                 ether2 ke `tagged=` pada vlan-ids=10.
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
add name=bridge-lan vlan-filtering=no comment="Bridge VLAN Utama NetMonitor"

/interface/vlan
add name=vlan10-mgmt   vlan-id=10 interface=bridge-lan comment="Infra Mgmt: Server NetMonitor, AP & Switch"
add name=vlan50-access vlan-id=50 interface=bridge-lan comment="Gerbang Tunggal Hotspot Client (LAN + Wi-Fi)"

# Daftarkan port ke bridge (ether1=WAN dan ether10=emergency tidak dimasukkan).
# horizon=1 mencegah komunikasi langsung antar client di Layer-2 (split-horizon).
/interface/bridge/port
add bridge=bridge-lan interface=ether2 pvid=10 horizon=1 comment="Trunk AP Enterprise (Mgmt untagged V10, Wi-Fi tagged V50)"
add bridge=bridge-lan interface=ether3 pvid=10           comment="Server NetMonitor (FreeRADIUS + AdGuard)"
add bridge=bridge-lan interface=ether4 pvid=50 horizon=1 comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether5 pvid=50 horizon=1 comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether6 pvid=50 horizon=1 comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether7 pvid=50 horizon=1 comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether8 pvid=50 horizon=1 comment="Client LAN -> Hotspot VLAN 50"
add bridge=bridge-lan interface=ether9 pvid=50 horizon=1 comment="Client LAN -> Hotspot VLAN 50"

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
# Pool infrastruktur (AP/Switch/Admin lokal VLAN 10; server 10.71.32.10 statik)
add name=pool-infra  ranges=10.71.32.50-10.71.32.99
# Pool DHCP sementara sebelum user login Hotspot
add name=pool-access ranges=172.16.50.10-172.16.50.250
# Pool dinamis yang diberikan FreeRADIUS via Framed-Pool sesuai Role Dashboard!
# Catatan: pool-vlan10 memakai 10.71.33.0/24 (terpisah dari infra 10.71.32.0/24)
# agar tidak terjadi bentrok ARP dengan IP statik Server NetMonitor (10.71.32.10).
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
# 4. Konfigurasi RADIUS Client + Accounting Interim Update + CoA (UDP 3799)
# ------------------------------------------------------------------------------
/radius
add service=hotspot,dot1x,wireless,ppp,dhcp \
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
# 5. Hotspot Terpadu di vlan50-access (HANYA User Terdaftar di Dashboard!)
# ------------------------------------------------------------------------------
# WAJIB address-pool=none pada Hotspot server DAN user profile agar RouterOS
# mengikuti atribut `Framed-Pool` dari FreeRADIUS untuk 1:1 NAT `to-address`.
# JANGAN buat user lokal di /ip/hotspot/user dan JANGAN aktifkan mode `trial`!
# JANGAN aktifkan /interface/dot1x/server pada ether4-ether9 saat memakai mode
# Hotspot terpadu ini (vlan50-access); jika ISP memakai PPPoE tambahkan
# interface pppoe-out1 ke /interface/list/member list=WAN.
/ip/hotspot/profile
add name=hsprof-netmonitor \
    hotspot-address=172.16.50.1 \
    dns-name=login.kantor.local \
    use-radius=yes \
    radius-accounting=yes \
    radius-interim-update=1m \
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
# 6. Interface List, NAT (Tanpa Masquerade Internal!) & Firewall Ketat per Role
# ------------------------------------------------------------------------------
/interface/list
add name=WAN
add name=LAN-ACCESS

/interface/list/member
add list=WAN        interface=ether1
add list=LAN-ACCESS interface=vlan50-access

/ip/firewall/address-list
add list=INTERNAL-NETS address=10.71.32.0/24   comment="VLAN 10 Infra (Server, MikroTik, AP)"
add list=INTERNAL-NETS address=10.71.33.0/24   comment="Pool Role MGMT (pool-vlan10)"
add list=INTERNAL-NETS address=10.50.22.0/24   comment="Pool Role BOD (pool-vlan20)"
add list=INTERNAL-NETS address=192.168.22.0/24 comment="Pool Role Guest (pool-vlan99)"
add list=INTERNAL-NETS address=172.16.50.0/24  comment="VLAN 50 Gerbang Hotspot"
add list=INTERNAL-NETS address=192.168.88.0/24 comment="Emergency Off-Bridge ether10"

/ip/firewall/nat
# Masquerade HANYA ke WAN (ether1). JANGAN masquerade trafik antar jaringan internal
# agar AdGuard Home (10.71.32.10) tetap melihat IP to-address asli client
# (10.71.33.x / 10.50.22.x / 192.168.22.x) sesuai Framed-IP-Address di radacct!
add chain=srcnat out-interface-list=WAN action=masquerade comment="NAT Internet Only"

# Paksa semua query DNS port 53 dari user Hotspot YANG SUDAH LOGIN menuju AdGuard Home.
# WAJIB pakai chain=pre-hotspot (bukan dstnat) agar DNS proxy dinamis Hotspot (port 64872)
# tidak membajak query DNS user yang sudah login dan menyamarkan IP client menjadi IP router!
add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=udp dst-port=53 src-address=!10.71.32.10 \
    action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS UDP Auth -> AdGuard"
add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=tcp dst-port=53 src-address=!10.71.32.10 \
    action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS TCP Auth -> AdGuard"

/ip/firewall/filter
# --- INPUT CHAIN ---
add chain=input connection-state=established,related action=accept comment="Input Established"
add chain=input protocol=udp dst-port=3799 src-address=10.71.32.10 action=accept comment="RADIUS CoA from NetMonitor"
add chain=input in-interface=vlan10-mgmt action=accept comment="Mgmt from VLAN 10 Infra"
add chain=input in-interface=ether10 action=accept comment="Mgmt from Off-Bridge ether10"
add chain=input in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt action=accept comment="Mgmt from Role MGMT (Hotspot)"
add chain=input in-interface=vlan50-access protocol=udp dst-port=67,68 action=accept comment="Allow DHCP vlan50-access"
add chain=input in-interface=vlan50-access protocol=udp dst-port=53,64872 action=accept comment="Allow Hotspot DNS/Proxy UDP"
add chain=input in-interface=vlan50-access protocol=tcp dst-port=53,80,443,64872-64875 action=accept comment="Allow Hotspot Portal TCP"
add chain=input in-interface-list=WAN protocol=udp dst-port=53 action=drop comment="Drop DNS from WAN (UDP)"
add chain=input in-interface-list=WAN protocol=tcp dst-port=53 action=drop comment="Drop DNS from WAN (TCP)"
add chain=input in-interface=vlan50-access action=drop comment="Drop Other Input from Hotspot Clients"

# --- FORWARD CHAIN ---
add chain=forward connection-state=established,related action=accept comment="Forward Established"

# Blokir DNS-over-TLS (TCP 853) & DNS-over-QUIC (UDP 853) agar client tidak mem-bypass AdGuard Home
add chain=forward in-interface=vlan50-access protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass"
add chain=forward in-interface=vlan50-access protocol=udp dst-port=853 action=drop comment="Block DoQ Bypass"

# Izinkan user Hotspot yang sudah terautentikasi mengakses AdGuard Home DNS
add chain=forward in-interface=vlan50-access hotspot=auth dst-address=10.71.32.10 protocol=udp dst-port=53 action=accept comment="Allow AdGuard DNS UDP (Auth)"
add chain=forward in-interface=vlan50-access hotspot=auth dst-address=10.71.32.10 protocol=tcp dst-port=53 action=accept comment="Allow AdGuard DNS TCP (Auth)"

# Hak akses Role Management / IT (pool-vlan10 / vlan-mgmt): akses penuh ke Infra VLAN 10 & Internet
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt dst-address=10.71.32.0/24 action=accept comment="Role MGMT -> VLAN 10 Infra"
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt out-interface-list=WAN action=accept comment="Role MGMT -> Internet"

# Hak akses Role BOD (pool-vlan20 / vlan-bod): isolasi dari jaringan internal, izinkan Internet
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-bod dst-address-list=INTERNAL-NETS action=drop comment="Isolate Role BOD from Internal"
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-bod out-interface-list=WAN action=accept comment="Role BOD -> Internet"

# Hak akses Role Guest (pool-vlan99 / vlan-guest): isolasi dari jaringan internal, izinkan Internet
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-guest dst-address-list=INTERNAL-NETS action=drop comment="Isolate Role Guest from Internal"
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-guest out-interface-list=WAN action=accept comment="Role Guest -> Internet"

# Template menambah Role kustom di masa depan (mis. pool-vlan40 & address-list vlan-staff):
# /ip/pool add name=pool-vlan40 ranges=10.50.40.10-10.50.40.240
# /ip/address add address=10.50.40.1/24 interface=vlan50-access comment="GW Pool Role Staff (pool-vlan40)"
# /ip/firewall/address-list add list=INTERNAL-NETS address=10.50.40.0/24 comment="Pool Role Staff"
# /ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-staff dst-address-list=INTERNAL-NETS action=drop place-before=[find comment="BLOCK All Other Hotspot Traffic"]
# /ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-staff out-interface-list=WAN action=accept place-before=[find comment="BLOCK All Other Hotspot Traffic"]

# Izinkan VLAN 10 Infra (Server NetMonitor & AP) mengakses Internet (DNS upstream / Docker / update)
add chain=forward in-interface=vlan10-mgmt out-interface-list=WAN action=accept comment="Infra VLAN 10 -> Internet"

# DEFAULT DENY: Tolak semua trafik forward lain dari vlan50-access
# Menjamin user tidak terdaftar, belum login, atau tanpa Role valid TIDAK dapat internet!
add chain=forward in-interface=vlan50-access action=drop comment="BLOCK All Other Hotspot Traffic"

# ------------------------------------------------------------------------------
# 7. AKTIFKAN Bridge VLAN Filtering (PASTIKAN sedang terhubung via ether10!)
# ------------------------------------------------------------------------------
/interface/bridge
set bridge-lan vlan-filtering=yes

# ------------------------------------------------------------------------------
# 8. Logging RADIUS untuk Troubleshooting
# ------------------------------------------------------------------------------
/system/logging
add topics=radius,debug action=memory prefix=RADIUS

# ------------------------------------------------------------------------------
# 9. (Opsional) User REST API RouterOS v7 untuk Sync IP/MAC & Force Disconnect
# ------------------------------------------------------------------------------
# /user/group add name=netmonitor-rest policy=read,write,api,rest-api
# /user add name=netmonitor group=netmonitor-rest password=GantiPasswordKuat address=10.71.32.10/32

# ------------------------------------------------------------------------------
# PERINTAH VERIFIKASI (jalankan di Terminal RouterOS v7):
#   /interface/bridge/vlan/print
#   /ip/pool/print
#   /radius/print
#   /radius/monitor 0 once
#   /radius/incoming/print
#   /ip/hotspot/active/print
#   /ip/hotspot/host/print
#   /ip/firewall/address-list/print
#   /ip/firewall/nat/print stats
#   /log/print where topics~"radius"
# ------------------------------------------------------------------------------
