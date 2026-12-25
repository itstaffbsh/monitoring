# ==============================================================================
# NetMonitor — Skrip Konfigurasi MikroTik RB3011UiAS-RM (RouterOS v7)
# ==============================================================================
# PERINGATAN PENTING SEBELUM MENJALANKAN:
# 1. Cadangkan konfigurasi router terlebih dahulu: /system/backup/save name=sebelum-netmonitor
# 2. Pastikan Anda terhubung melalui port darurat OFF-BRIDGE (ether10) agar tidak
#    terkunci saat `vlan-filtering=yes` diaktifkan!
# 3. Ganti nilai berikut sesuai lingkungan Anda:
#    - 10.61.32.10 -> IP Server NetMonitor (Docker: FreeRADIUS + AdGuard + Dashboard)
#    - Bl4ckjack   -> Secret yang SAMA PERSIS dengan infra/freeradius/clients.conf & .env
#    - ether1      -> Interface WAN ISP Anda
#
# PEMETAAN PORT RB3011UiAS-RM (Dual Switch Chip QCA8337):
#   Switch 1 (ether1-ether5):
#     - ether1  : WAN / ISP (di luar bridge)
#     - ether2  : Trunk ke Managed Switch / Access Point Enterprise (Mgmt untagged PVID 1, VLAN 500 & 200 tagged)
#     - ether3  : Server Monitoring NetMonitor (Access Mgmt bridge1 untagged / PVID 1)
#     - ether4  : Access Port 802.1X / LAN (default PVID 500 BOD)
#     - ether5  : Access Port 802.1X / LAN (default PVID 500 BOD)
#   Switch 2 (ether6-ether10):
#     - ether6-ether9 : Access Port / Trunk tambahan
#     - ether10       : EMERGENCY OFF-BRIDGE MANAGEMENT (192.168.88.1/24)
#   Catatan: Di RB3011, Bridge VLAN Filtering berjalan di CPU untuk lintas switch chip,
#   jadi FastTrack dimatikan atau dibatasi agar Queue/Accounting/VLAN tetap akurat.
# ==============================================================================

# ------------------------------------------------------------------------------
# 1. Port Emergency Management (ether10 OFF-BRIDGE)
# ------------------------------------------------------------------------------
/interface/ethernet
set [find default-name=ether10] comment="MGMT-OFF-BRIDGE"

/ip/address
add address=192.168.88.1/24 interface=ether10 comment="Emergency Management Off-Bridge"

# ------------------------------------------------------------------------------
# 2. Bridge & Interface VLAN
# ------------------------------------------------------------------------------
/interface/bridge
add name=bridge1 vlan-filtering=no comment="Bridge Utama & Management NetMonitor"

/interface/vlan
add name=vlan500-bod   vlan-id=500 interface=bridge1 comment="Role: BOD"
add name=vlan200-guest vlan-id=200 interface=bridge1 comment="Role: Guest / Tamu"

# Daftarkan port ke bridge1 (ether1=WAN dan ether10=emergency tidak dimasukkan)
/interface/bridge/port
add bridge=bridge1 interface=ether2 pvid=1   comment="Trunk Switch/AP (Mgmt Native, VLAN 500,200 Tagged)"
add bridge=bridge1 interface=ether3 pvid=1   comment="Server NetMonitor (FreeRADIUS + AdGuard - Mgmt)"
add bridge=bridge1 interface=ether4 pvid=500 comment="LAN Port / 802.1X"
add bridge=bridge1 interface=ether5 pvid=500 comment="LAN Port / 802.1X"
add bridge=bridge1 interface=ether6 pvid=500 comment="LAN BOD"
add bridge=bridge1 interface=ether7 pvid=500 comment="LAN BOD"
add bridge=bridge1 interface=ether8 pvid=200 comment="LAN Guest"
add bridge=bridge1 interface=ether9 pvid=500 comment="LAN BOD"

# VLAN 1 (Mgmt) otomatis untagged pada bridge1, ether2, dan ether3 (pvid=1)
/interface/bridge/vlan
add bridge=bridge1 vlan-ids=500 tagged=bridge1,ether2 untagged=ether4,ether5,ether6,ether7,ether9 comment="VLAN 500 BOD"
add bridge=bridge1 vlan-ids=200 tagged=bridge1,ether2 untagged=ether8 comment="VLAN 200 Guest"

# ------------------------------------------------------------------------------
# 3. IP Address, Pool & DHCP Server (DNS wajib mengarah ke AdGuard 10.61.32.10)
# ------------------------------------------------------------------------------
/ip/address
add address=10.61.32.1/24   interface=bridge1       comment="GW Management (bridge1)"
add address=10.50.66.1/24   interface=vlan500-bod   comment="GW VLAN 500 BOD"
add address=192.168.66.1/24 interface=vlan200-guest comment="GW VLAN 200 Guest"

/ip/pool
add name=pool-mgmt    ranges=10.61.32.50-10.61.32.240
add name=pool-vlan500 ranges=10.50.66.10-10.50.66.240
add name=pool-vlan200 ranges=192.168.66.10-192.168.66.240

/ip/dhcp-server
add name=dhcp-mgmt    interface=bridge1       address-pool=pool-mgmt    lease-time=8h disabled=no
add name=dhcp-vlan500 interface=vlan500-bod   address-pool=pool-vlan500 lease-time=8h disabled=no
add name=dhcp-vlan200 interface=vlan200-guest address-pool=pool-vlan200 lease-time=2h disabled=no

/ip/dhcp-server/network
add address=10.61.32.0/24   gateway=10.61.32.1   dns-server=10.61.32.10 comment="Mgmt (bridge1) -> AdGuard"
add address=10.50.66.0/24   gateway=10.50.66.1   dns-server=10.61.32.10 comment="VLAN 500 BOD -> AdGuard"
add address=192.168.66.0/24 gateway=192.168.66.1 dns-server=10.61.32.10 comment="VLAN 200 Guest -> AdGuard"

# ------------------------------------------------------------------------------
# 4. Interface List & Firewall (Anti-Bypass DNS TANPA NAT IP Masking antar VLAN)
# ------------------------------------------------------------------------------
/interface/list
add name=WAN
add name=LAN-CLIENTS

/interface/list/member
add list=WAN interface=ether1
add list=LAN-CLIENTS interface=vlan500-bod
add list=LAN-CLIENTS interface=vlan200-guest

/ip/firewall/address-list
add list=INTERNAL-VLANS address=10.61.32.0/24   comment="Management / IT (bridge1)"
add list=INTERNAL-VLANS address=10.50.66.0/24   comment="VLAN 500 BOD"
add list=INTERNAL-VLANS address=192.168.88.0/24 comment="Emergency Off-Bridge ether10"

/ip/firewall/nat
# Masquerade HANYA ke WAN (ether1). JANGAN masquerade antar VLAN ke 10.61.32.10
# agar AdGuard Home tetap melihat IP asli client untuk korelasi user FreeRADIUS!
add chain=srcnat out-interface-list=WAN action=masquerade comment="NAT Internet Only"

# Paksa semua query DNS port 53 dari VLAN client menuju AdGuard Home (10.61.32.10)
add chain=dstnat in-interface-list=LAN-CLIENTS protocol=udp dst-port=53 src-address=!10.61.32.10 \
    action=dst-nat to-addresses=10.61.32.10 to-ports=53 comment="Force DNS UDP -> AdGuard"
add chain=dstnat in-interface-list=LAN-CLIENTS protocol=tcp dst-port=53 src-address=!10.61.32.10 \
    action=dst-nat to-addresses=10.61.32.10 to-ports=53 comment="Force DNS TCP -> AdGuard"

/ip/firewall/filter
# Izinkan koneksi yang sudah established/related
add chain=input connection-state=established,related action=accept comment="Input Established"
add chain=forward connection-state=established,related action=accept comment="Forward Established"

# Izinkan RADIUS CoA/Disconnect (UDP 3799) dari Server NetMonitor (10.61.32.10)
add chain=input protocol=udp dst-port=3799 src-address=10.61.32.10 action=accept comment="RADIUS CoA from NetMonitor"

# Izinkan manajemen penuh dari Mgmt (bridge1) dan port darurat ether10
add chain=input in-interface=bridge1 action=accept comment="Mgmt from bridge1"
add chain=input in-interface=ether10 action=accept comment="Mgmt from Off-Bridge"
add chain=input in-interface-list=LAN-CLIENTS protocol=udp dst-port=67,68 action=accept comment="Allow DHCP"

# Blokir DNS-over-TLS (port 853) agar client tidak mem-bypass AdGuard Home
add chain=forward in-interface-list=LAN-CLIENTS protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass"

# Izinkan semua client VLAN mengakses AdGuard Home DNS (10.61.32.10:53)
add chain=forward in-interface-list=LAN-CLIENTS dst-address=10.61.32.10 protocol=udp dst-port=53 action=accept comment="Allow AdGuard DNS UDP"
add chain=forward in-interface-list=LAN-CLIENTS dst-address=10.61.32.10 protocol=tcp dst-port=53 action=accept comment="Allow AdGuard DNS TCP"

# Isolasi VLAN 200 Guest dari seluruh jaringan internal (hanya boleh ke internet & DNS)
add chain=forward in-interface=vlan200-guest dst-address-list=INTERNAL-VLANS action=drop comment="Isolate Guest from Internal VLANs"
# Lindungi Management (bridge1) dari akses langsung VLAN 500 BOD
add chain=forward in-interface=vlan500-bod dst-address=10.61.32.0/24 action=drop comment="Protect Mgmt (bridge1) from BOD"

# ------------------------------------------------------------------------------
# 5. Konfigurasi RADIUS Client + Accounting Interim Update + CoA (UDP 3799)
# ------------------------------------------------------------------------------
/radius
add service=dot1x,wireless,hotspot,ppp,dhcp \
    address=10.61.32.10 \
    secret=Bl4ckjack \
    authentication-port=1812 \
    accounting-port=1813 \
    timeout=3000ms \
    src-address=10.61.32.1 \
    comment="FreeRADIUS NetMonitor"

/radius/incoming
set accept=yes port=3799

# ------------------------------------------------------------------------------
# 6. OPSI A: Wired 802.1X Dynamic VLAN (otomatis pindah VLAN sesuai Role)
# ------------------------------------------------------------------------------
# Pastikan Switch/NIC Client mendukung IEEE 802.1X (EAP-PEAP / MSCHAPv2).
# FreeRADIUS akan mengembalikan Tunnel-Private-Group-Id (1/500/200) & Mikrotik-Rate-Limit.
/interface/dot1x/server
add interface=ether4 auth-types=dot1x reject-vlan-id=200 accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether4"
add interface=ether5 auth-types=dot1x reject-vlan-id=200 accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether5"

# ------------------------------------------------------------------------------
# 7. OPSI B (Alternatif): Hotspot Captive Portal + RADIUS Accounting
# ------------------------------------------------------------------------------
# Jika perangkat user tidak mendukung 802.1X dan Anda ingin login via browser
# (email & password di captive portal), aktifkan baris di bawah pada VLAN target:
#
# /ip/hotspot/profile
# add name=hsprof-netmonitor hotspot-address=192.168.66.1 use-radius=yes \
#     radius-accounting=yes radius-interim-update=1m login-by=http-pap,http-chap
# /ip/hotspot
# add name=hs-guest interface=vlan200-guest address-pool=pool-vlan200 profile=hsprof-netmonitor disabled=no
# /ip/hotspot/user/profile
# set default on-login="" keepalive-timeout=2m

# ------------------------------------------------------------------------------
# 8. AKTIFKAN Bridge VLAN Filtering (PASTIKAN sedang terhubung via ether10!)
# ------------------------------------------------------------------------------
/interface/bridge
set bridge1 vlan-filtering=yes

# ------------------------------------------------------------------------------
# 9. Logging RADIUS untuk Troubleshooting
# ------------------------------------------------------------------------------
/system/logging
add topics=radius,debug action=memory prefix=RADIUS

# ------------------------------------------------------------------------------
# PERINTAH VERIFIKASI (jalankan di Terminal RouterOS v7):
#   /interface/bridge/vlan/print
#   /radius/print
#   /radius/monitor 0 once
#   /radius/incoming/print
#   /interface/dot1x/server/print
#   /log/print where topics~"radius"
#   /ip/firewall/nat/print stats
# ------------------------------------------------------------------------------