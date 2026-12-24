# ==============================================================================
# NetMonitor — Skrip Konfigurasi MikroTik RB3011UiAS-RM (RouterOS v7)
# ==============================================================================
# PERINGATAN PENTING SEBELUM MENJALANKAN:
# 1. Cadangkan konfigurasi router terlebih dahulu: /system/backup/save name=sebelum-netmonitor
# 2. Pastikan Anda terhubung melalui port darurat OFF-BRIDGE (ether10) agar tidak
#    terkunci saat `vlan-filtering=yes` diaktifkan!
# 3. Ganti nilai berikut sesuai lingkungan Anda:
#    - 10.71.32.10          -> IP Server NetMonitor (Docker: FreeRADIUS + AdGuard + Dashboard)
#    - ChangeMeRadiusSecret -> Secret yang SAMA PERSIS dengan infra/freeradius/clients.conf & .env
#    - ether1               -> Interface WAN ISP Anda
#
# PEMETAAN PORT RB3011UiAS-RM (Dual Switch Chip QCA8337):
#   Switch 1 (ether1-ether5):
#     - ether1  : WAN / ISP (di luar bridge)
#     - ether2  : Trunk ke Managed Switch / Access Point Enterprise (VLAN 10,20,99 tagged)
#     - ether3  : Server Monitoring NetMonitor (Access VLAN 10 Mgmt untagged)
#     - ether4  : Access Port 802.1X / LAN (default PVID 20 BOD)
#     - ether5  : Access Port 802.1X / LAN (default PVID 20 BOD)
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
add name=bridge-lan vlan-filtering=no comment="Bridge VLAN Utama NetMonitor"

/interface/vlan
add name=vlan10-mgmt  vlan-id=10 interface=bridge-lan comment="Role: Management / IT"
add name=vlan20-bod   vlan-id=20 interface=bridge-lan comment="Role: BOD"
add name=vlan99-guest vlan-id=99 interface=bridge-lan comment="Role: Guest / Tamu"

# Daftarkan port ke bridge (ether1=WAN dan ether10=emergency tidak dimasukkan)
/interface/bridge/port
add bridge=bridge-lan interface=ether2 pvid=1  comment="Trunk Switch/AP (VLAN 10,20,99)"
add bridge=bridge-lan interface=ether3 pvid=10 comment="Server NetMonitor (FreeRADIUS + AdGuard)"
add bridge=bridge-lan interface=ether4 pvid=20 comment="LAN Port / 802.1X"
add bridge=bridge-lan interface=ether5 pvid=20 comment="LAN Port / 802.1X"
add bridge=bridge-lan interface=ether6 pvid=20 comment="LAN BOD"
add bridge=bridge-lan interface=ether7 pvid=20 comment="LAN BOD"
add bridge=bridge-lan interface=ether8 pvid=99 comment="LAN Guest"
add bridge=bridge-lan interface=ether9 pvid=20 comment="LAN BOD"

/interface/bridge/vlan
add bridge=bridge-lan vlan-ids=10 tagged=bridge-lan,ether2 untagged=ether3 comment="VLAN 10 Mgmt & Server"
add bridge=bridge-lan vlan-ids=20 tagged=bridge-lan,ether2 untagged=ether4,ether5,ether6,ether7,ether9 comment="VLAN 20 BOD"
add bridge=bridge-lan vlan-ids=99 tagged=bridge-lan,ether2 untagged=ether8 comment="VLAN 99 Guest"

# ------------------------------------------------------------------------------
# 3. IP Address, Pool & DHCP Server (DNS wajib mengarah ke AdGuard 10.71.32.10)
# ------------------------------------------------------------------------------
/ip/address
add address=10.71.32.1/24   interface=vlan10-mgmt  comment="GW VLAN 10 Mgmt"
add address=10.50.22.1/24   interface=vlan20-bod   comment="GW VLAN 20 BOD"
add address=192.168.22.1/24 interface=vlan99-guest comment="GW VLAN 99 Guest"

/ip/pool
add name=pool-vlan10 ranges=10.71.32.50-10.71.32.240
add name=pool-vlan20 ranges=10.50.22.10-10.50.22.240
add name=pool-vlan99 ranges=192.168.22.10-192.168.22.240

/ip/dhcp-server
add name=dhcp-vlan10 interface=vlan10-mgmt  address-pool=pool-vlan10 lease-time=8h disabled=no
add name=dhcp-vlan20 interface=vlan20-bod   address-pool=pool-vlan20 lease-time=8h disabled=no
add name=dhcp-vlan99 interface=vlan99-guest address-pool=pool-vlan99 lease-time=2h disabled=no

/ip/dhcp-server/network
add address=10.71.32.0/24   gateway=10.71.32.1   dns-server=10.71.32.10 comment="VLAN 10 Mgmt -> AdGuard"
add address=10.50.22.0/24   gateway=10.50.22.1   dns-server=10.71.32.10 comment="VLAN 20 BOD -> AdGuard"
add address=192.168.22.0/24 gateway=192.168.22.1 dns-server=10.71.32.10 comment="VLAN 99 Guest -> AdGuard"

# ------------------------------------------------------------------------------
# 4. Interface List & Firewall (Anti-Bypass DNS TANPA NAT IP Masking antar VLAN)
# ------------------------------------------------------------------------------
/interface/list
add name=WAN
add name=LAN-CLIENTS

/interface/list/member
add list=WAN interface=ether1
add list=LAN-CLIENTS interface=vlan20-bod
add list=LAN-CLIENTS interface=vlan99-guest

/ip/firewall/address-list
add list=INTERNAL-VLANS address=10.71.32.0/24   comment="VLAN 10 Management / IT"
add list=INTERNAL-VLANS address=10.50.22.0/24   comment="VLAN 20 BOD"
add list=INTERNAL-VLANS address=192.168.88.0/24 comment="Emergency Off-Bridge ether10"

/ip/firewall/nat
# Masquerade HANYA ke WAN (ether1). JANGAN masquerade antar VLAN ke 10.71.32.10
# agar AdGuard Home tetap melihat IP asli client untuk korelasi user FreeRADIUS!
add chain=srcnat out-interface-list=WAN action=masquerade comment="NAT Internet Only"

# Paksa semua query DNS port 53 dari VLAN client menuju AdGuard Home (10.71.32.10)
add chain=dstnat in-interface-list=LAN-CLIENTS protocol=udp dst-port=53 src-address=!10.71.32.10 \
    action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS UDP -> AdGuard"
add chain=dstnat in-interface-list=LAN-CLIENTS protocol=tcp dst-port=53 src-address=!10.71.32.10 \
    action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS TCP -> AdGuard"

/ip/firewall/filter
# Izinkan koneksi yang sudah established/related
add chain=input connection-state=established,related action=accept comment="Input Established"
add chain=forward connection-state=established,related action=accept comment="Forward Established"

# Izinkan RADIUS CoA/Disconnect (UDP 3799) dari Server NetMonitor (10.71.32.10)
add chain=input protocol=udp dst-port=3799 src-address=10.71.32.10 action=accept comment="RADIUS CoA from NetMonitor"

# Izinkan manajemen penuh dari VLAN 10 Mgmt dan port darurat ether10
add chain=input in-interface=vlan10-mgmt action=accept comment="Mgmt from VLAN 10"
add chain=input in-interface=ether10 action=accept comment="Mgmt from Off-Bridge"
add chain=input in-interface-list=LAN-CLIENTS protocol=udp dst-port=67,68 action=accept comment="Allow DHCP"

# Blokir DNS-over-TLS (port 853) agar client tidak mem-bypass AdGuard Home
add chain=forward in-interface-list=LAN-CLIENTS protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass"

# Izinkan semua client VLAN mengakses AdGuard Home DNS (10.71.32.10:53)
add chain=forward in-interface-list=LAN-CLIENTS dst-address=10.71.32.10 protocol=udp dst-port=53 action=accept comment="Allow AdGuard DNS UDP"
add chain=forward in-interface-list=LAN-CLIENTS dst-address=10.71.32.10 protocol=tcp dst-port=53 action=accept comment="Allow AdGuard DNS TCP"

# Isolasi VLAN 99 Guest dari seluruh jaringan internal (hanya boleh ke internet & DNS)
add chain=forward in-interface=vlan99-guest dst-address-list=INTERNAL-VLANS action=drop comment="Isolate Guest from Internal VLANs"
# Lindungi VLAN 10 Mgmt dari akses langsung VLAN 20 BOD
add chain=forward in-interface=vlan20-bod dst-address=10.71.32.0/24 action=drop comment="Protect VLAN 10 Mgmt from BOD"

# ------------------------------------------------------------------------------
# 5. Konfigurasi RADIUS Client + Accounting Interim Update + CoA (UDP 3799)
# ------------------------------------------------------------------------------
/radius
add service=dot1x,wireless,hotspot,ppp,dhcp \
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
# 6. OPSI A: Wired 802.1X Dynamic VLAN (otomatis pindah VLAN sesuai Role)
# ------------------------------------------------------------------------------
# Pastikan Switch/NIC Client mendukung IEEE 802.1X (EAP-PEAP / MSCHAPv2).
# FreeRADIUS akan mengembalikan Tunnel-Private-Group-Id (10/20/99) & Mikrotik-Rate-Limit.
/interface/dot1x/server
add interface=ether4 auth-types=dot1x reject-vlan-id=99 accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether4"
add interface=ether5 auth-types=dot1x reject-vlan-id=99 accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether5"

# ------------------------------------------------------------------------------
# 7. OPSI B (Alternatif): Hotspot Captive Portal + RADIUS Accounting
# ------------------------------------------------------------------------------
# Jika perangkat user tidak mendukung 802.1X dan Anda ingin login via browser
# (email & password di captive portal), aktifkan baris di bawah pada VLAN target:
#
# /ip/hotspot/profile
# add name=hsprof-netmonitor hotspot-address=192.168.22.1 use-radius=yes \
#     radius-accounting=yes radius-interim-update=1m login-by=http-pap,http-chap
# /ip/hotspot
# add name=hs-guest interface=vlan99-guest address-pool=pool-vlan99 profile=hsprof-netmonitor disabled=no
# /ip/hotspot/user/profile
# set default on-login="" keepalive-timeout=2m

# ------------------------------------------------------------------------------
# 8. AKTIFKAN Bridge VLAN Filtering (PASTIKAN sedang terhubung via ether10!)
# ------------------------------------------------------------------------------
/interface/bridge
set bridge-lan vlan-filtering=yes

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
