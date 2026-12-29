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
# Untuk port 802.1X (ether4/ether5):
# - edge=yes mencegah delay RSTP yang membuat DHCP Discover timeout (169.254.x.x)
#   sesaat setelah autentikasi 802.1X selesai.
# - hw=no wajib karena switch chip QCA8337 pada RB3011 tidak mendukung hardware
#   offloading untuk bridge vlan-filtering=yes.
/interface/bridge/port
add bridge=bridge1 interface=ether2 pvid=1   comment="Trunk Switch/AP (Mgmt Native, VLAN 500,200 Tagged)"
add bridge=bridge1 interface=ether3 pvid=1   comment="Server NetMonitor (FreeRADIUS + AdGuard - Mgmt)"
add bridge=bridge1 interface=ether4 pvid=1 edge=yes hw=no frame-types=admit-all comment="LAN Port / 802.1X Dynamic VLAN"
add bridge=bridge1 interface=ether5 pvid=1 edge=yes hw=no frame-types=admit-all comment="LAN Port / 802.1X Dynamic VLAN"
add bridge=bridge1 interface=ether6 pvid=500 comment="LAN BOD"
add bridge=bridge1 interface=ether7 pvid=500 comment="LAN BOD"
add bridge=bridge1 interface=ether8 pvid=200 comment="LAN Guest"
add bridge=bridge1 interface=ether9 pvid=500 comment="LAN BOD"

# JANGAN masukkan port dot1x (ether4/ether5) ke untagged statis!
# RouterOS dot1x akan menambahkan port secara dinamis ke VLAN dari atribut
# FreeRADIUS Tunnel-Private-Group-Id.
/interface/bridge/vlan
add bridge=bridge1 vlan-ids=1   untagged=bridge1,ether2,ether3 comment="VLAN 1 Mgmt (bridge1)"
add bridge=bridge1 vlan-ids=500 tagged=bridge1,ether2 untagged=ether6,ether7,ether9 comment="VLAN 500 BOD (JANGAN masukkan port dot1x ether4/ether5 ke untagged statis)"
add bridge=bridge1 vlan-ids=200 tagged=bridge1,ether2 untagged=ether8 comment="VLAN 200 Guest (port dot1x dinamis)"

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

# Blokir DNS-over-TLS (TCP 853) & DNS-over-QUIC (UDP 853) agar client tidak mem-bypass AdGuard Home
add chain=forward in-interface-list=LAN-CLIENTS protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass (LAN-CLIENTS)"
add chain=forward in-interface-list=LAN-CLIENTS protocol=udp dst-port=853 action=drop comment="Block DoQ Bypass (LAN-CLIENTS)"

# Paksa user LAN di Mgmt (bridge1) juga lewat AdGuard (kecuali server AdGuard 10.61.32.10 sendiri)
add chain=forward in-interface=bridge1 src-address=!10.61.32.10 dst-address=!10.61.32.10 protocol=udp dst-port=53 action=drop comment="Block External DNS UDP (bridge1)"
add chain=forward in-interface=bridge1 src-address=!10.61.32.10 dst-address=!10.61.32.10 protocol=tcp dst-port=53 action=drop comment="Block External DNS TCP (bridge1)"
add chain=forward in-interface=bridge1 src-address=!10.61.32.10 protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass (bridge1)"
add chain=forward in-interface=bridge1 src-address=!10.61.32.10 protocol=udp dst-port=853 action=drop comment="Block DoQ Bypass (bridge1)"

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
# PENTING:
# 1. VLAN ID pada setiap Role di Dashboard NetMonitor (/roles) WAJIB cocok
#    dengan VLAN ID yang ada di RB3011 (1, 500, 200). Role bawaan seed awal
#    (10, 20, 99) TIDAK memiliki /interface/vlan & DHCP Server di RB3011 ini,
#    sehingga client akan sukses Access-Accept tetapi mendapat IP 169.254.x.x!
# 2. JANGAN set `reject-vlan-id=200`! Karena vlan200-guest memiliki akses
#    internet, reject-vlan-id=200 menyebabkan user LAN yang di-suspend/diputus tetap
#    mendapat internet lewat VLAN 200. Biarkan tanpa reject-vlan-id agar port diblokir.
/interface/dot1x/server
add interface=ether4 auth-types=dot1x accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether4"
add interface=ether5 auth-types=dot1x accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether5"
# PERINGATAN: Port LAN lain (ether6-ether9) yang TIDAK memiliki dot1x akan mem-bypass
# autentikasi 802.1X & pemutusan sesi! Aktifkan baris berikut jika port dipakai client LAN:
# add interface=ether6 auth-types=dot1x accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether6"
# add interface=ether7 auth-types=dot1x accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether7"
# add interface=ether8 auth-types=dot1x accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether8"
# add interface=ether9 auth-types=dot1x accounting=yes interim-update=1m radius-mac-format=XX:XX:XX:XX:XX:XX comment="802.1X Dynamic VLAN ether9"

# ------------------------------------------------------------------------------
# 6B. Sinkronisasi Lease DHCP IP <-> MAC ke NetMonitor (WAJIB untuk LAN 802.1X!)
# ------------------------------------------------------------------------------
# Autentikasi 802.1X berjalan di Layer-2 sehingga radacct tidak membawa Framed-IP-Address.
# Skrip ini mengirim mapping IP <-> MAC ke backend NetMonitor agar log DNS AdGuard
# langsung terpetakan ke user yang login.
/system/script
add name=netmonitor-dhcp-sync policy=read,write,test source={
  :if ($leaseBound = 1) do={
    :do {
      /tool/fetch url=("http://10.61.32.10:4000/api/integrations/mikrotik/dhcp-lease\?secret=Bl4ckjack&ip=" . $leaseActIP . "&mac=" . $leaseActMAC . "&host=" . $"lease-hostname" . "&bound=1") keep-result=no
    } on-error={}
  }
}

/ip/dhcp-server
set dhcp-mgmt    lease-script=netmonitor-dhcp-sync
set dhcp-vlan500 lease-script=netmonitor-dhcp-sync
set dhcp-vlan200 lease-script=netmonitor-dhcp-sync

# ------------------------------------------------------------------------------
# 6C. (Opsional) User REST API RouterOS v7 untuk Sync IP/MAC & Force Disconnect
# ------------------------------------------------------------------------------
# Aktifkan di NetMonitor Dashboard -> Pengaturan -> MikroTik RouterOS v7 REST API:
# /user/group add name=netmonitor-rest policy=read,write,api,rest-api
# /user add name=netmonitor group=netmonitor-rest password=GantiPasswordKuat address=10.61.32.10/32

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
# 9. Logging RADIUS & Dot1X untuk Troubleshooting
# ------------------------------------------------------------------------------
/system/logging
add topics=radius,debug action=memory prefix=RADIUS
add topics=dot1x,debug action=memory prefix=DOT1X

# ------------------------------------------------------------------------------
# PERINTAH VERIFIKASI (jalankan di Terminal RouterOS v7):
#   /interface/bridge/vlan/print
#   /interface/bridge/port/print
#   /ip/dhcp-server/print
#   /radius/print
#   /radius/monitor 0 once
#   /radius/incoming/print
#   /interface/dot1x/server/print
#   /interface/dot1x/server/active/print detail
#   /log/print where topics~"dot1x|radius"
#   /ip/firewall/nat/print stats
#
# PATCH CEPAT UNTUK RB3011 YANG SUDAH TERPASANG (tanpa import ulang seluruh .rsc):
#   /interface/bridge/port set [find interface=ether4] pvid=1 edge=yes hw=no frame-types=admit-all
#   /interface/bridge/port set [find interface=ether5] pvid=1 edge=yes hw=no frame-types=admit-all
#   /interface/bridge/vlan set [find bridge=bridge1 vlan-ids=500] untagged=ether6,ether7,ether9
# ------------------------------------------------------------------------------