# ==============================================================================
# NetMonitor — Patch Idempoten Opsi 3: Hotspot Terpadu (vlan50-access)
# ==============================================================================
# Untuk RB3011UiAS-RM (RouterOS v7) yang SUDAH menjalankan topologi 2 VLAN:
#   - vlan10-mgmt   (VLAN 10, bridge-lan)
#   - vlan50-access (VLAN 50, bridge-lan)
#
# AMAN: Skrip ini TIDAK menyentuh vlan10-mgmt, ether3 (server NetMonitor),
# maupun ether10 (port darurat off-bridge).
# ==============================================================================

# 1. Nonaktifkan seluruh server 802.1X (dot1x) agar port LAN tidak pindah ke
#    VLAN 20/99 yang tidak ada (penyebab IP 169.254.x.x).
/interface/dot1x/server
:if ([:len [find]] > 0) do={
  disable [find]
}

# 2. Pastikan FastTrack nonaktif agar Simple Queue (Mikrotik-Rate-Limit) dan
#    accounting Hotspot tetap akurat di RB3011.
/ip/firewall/filter
:if ([:len [find action=fasttrack-connection]] > 0) do={
  disable [find action=fasttrack-connection]
}

# 3. Pastikan port client LAN (ether4-ether9) berada di VLAN 50 (pvid=50),
#    terisolasi L2 (horizon=1), dan tanpa delay RSTP (edge=yes).
/interface/bridge/port
:foreach p in={"ether4";"ether5";"ether6";"ether7";"ether8";"ether9"} do={
  :if ([:len [find bridge=bridge-lan interface=$p]] > 0) do={
    set [find bridge=bridge-lan interface=$p] pvid=50 horizon=1 edge=yes
  }
}

# 4. Pastikan VLAN 50 pada bridge-lan memuat ether4-ether9 sebagai untagged.
/interface/bridge/vlan
:if ([:len [find bridge=bridge-lan vlan-ids=50]] > 0) do={
  set [find bridge=bridge-lan vlan-ids=50] tagged=bridge-lan,ether2 untagged=ether4,ether5,ether6,ether7,ether8,ether9
} else={
  add bridge=bridge-lan vlan-ids=50 tagged=bridge-lan,ether2 untagged=ether4,ether5,ether6,ether7,ether8,ether9 comment="VLAN 50 Gerbang Hotspot"
}

# 5. Pastikan IP Pool dinamis untuk atribut Framed-Pool FreeRADIUS tersedia.
/ip/pool
:if ([:len [find name="pool-vlan10"]] = 0) do={
  add name=pool-vlan10 ranges=10.71.33.10-10.71.33.240
}
:if ([:len [find name="pool-vlan20"]] = 0) do={
  add name=pool-vlan20 ranges=10.50.22.10-10.50.22.240
}
:if ([:len [find name="pool-vlan99"]] = 0) do={
  add name=pool-vlan99 ranges=192.168.22.10-192.168.22.240
}

# 5B. WAJIB: Tambahkan IP gateway sekunder (.1/24) pada vlan50-access untuk setiap
#     subnet Framed-Pool agar paket balasan ke to-address tidak looping ke WAN (Tx = 0 bps).
:foreach pname in={"pool-vlan10";"pool-vlan20";"pool-vlan99"} do={
  :local pid [/ip/pool find name=$pname]
  :if ([:len $pid] > 0) do={
    :local rng [/ip/pool get $pid ranges]
    :local commaPos [:find $rng ","]
    :local seg $rng
    :if ([:typeof $commaPos] = "num") do={ :set seg [:pick $rng 0 $commaPos] }
    :local dashPos [:find $seg "-"]
    :local startIp $seg
    :if ([:typeof $dashPos] = "num") do={ :set startIp [:pick $seg 0 $dashPos] }
    :local d1 [:find $startIp "."]
    :local d2 [:find $startIp "." ($d1 + 1)]
    :local d3 [:find $startIp "." ($d2 + 1)]
    :if ([:typeof $d3] = "num") do={
      :local gw ([:pick $startIp 0 $d3] . ".1/24")
      :if ([:len [/ip/address find interface=vlan50-access address=$gw]] = 0) do={
        /ip/address add address=$gw interface=vlan50-access comment=("GW Pool " . $pname)
      }
    }
  }
}

# 6. Pastikan Hotspot memakai address-pool=none & RADIUS accounting aktif.
/ip/hotspot/profile
:if ([:len [find name="hsprof-netmonitor"]] > 0) do={
  set [find name="hsprof-netmonitor"] use-radius=yes radius-accounting=yes radius-interim-update=1m login-by=http-pap,http-chap
}

/ip/hotspot
:if ([:len [find name="hs-access"]] > 0) do={
  set [find name="hs-access"] interface=vlan50-access address-pool=none disabled=no
}

/ip/hotspot/user/profile
set default address-pool=none keepalive-timeout=2m shared-users=1

# 7. Pastikan Bridge VLAN Filtering aktif pada bridge-lan.
/interface/bridge
set [find name=bridge-lan] vlan-filtering=yes

# ------------------------------------------------------------------------------
# CATATAN WAN PPPoE:
# Jika ISP Anda memakai PPPoE (bukan DHCP/Static di ether1), pastikan interface
# PPPoE dimasukkan ke interface list WAN agar NAT & rule internet berjalan:
#   /interface/list/member add list=WAN interface=pppoe-out1
#
# PERINTAH VERIFIKASI (Terminal WinBox):
#   /interface/dot1x/server/print
#   /interface/bridge/vlan/print
#   /ip/pool/print
#   /ip/hotspot/print
#   /ip/hotspot/active/print
#   /ip/hotspot/host/print
#   /ip/firewall/address-list/print where dynamic=yes
# ------------------------------------------------------------------------------
