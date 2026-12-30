# ==============================================================================
# NetMonitor — Skrip Cleanup & Optimasi Idempoten (Single-Subnet Hotspot Terpadu)
# ==============================================================================
# Untuk RB3011UiAS-RM (RouterOS v7) yang SUDAH berjalan dan ingin dirapikan:
#   - Menghapus 802.1X (dot1x), DHCP lease-script lama, dan logging debug
#   - Menghapus IP gateway sekunder pada vlan50-access (10.71.33.1, 10.50.22.1,
#     192.168.22.1, dll.) dan IP/DHCP/VLAN legacy (vlan500-bod, vlan200-guest)
#   - Menghapus IP Pool tak terpakai (pool-vlan10/20/99/500/200)
#   - Merampingkan Interface List, Address-List statis, NAT & Firewall Filter
#     ke 3 rule NAT + 17 rule Filter yang aman dari lockout
#
# AMAN: Skrip ini mempertahankan vlan10-mgmt, ether3 (server NetMonitor),
# ether10 (port darurat off-bridge), WAN, dan gateway utama vlan50-access.
# Cadangkan router terlebih dahulu:
#   /system/backup/save name=sebelum-cleanup-netmonitor
#   /export file=sebelum-cleanup-netmonitor
# ==============================================================================

# 0. Deteksi otomatis IP Server NetMonitor & Gateway utama Hotspot
:local serverIp "10.71.32.10"
:local radIds [/radius find comment~"NetMonitor"]
:if ([:len $radIds] = 0) do={ :set radIds [/radius find] }
:if ([:len $radIds] > 0) do={
  :local detected [/radius get [:pick $radIds 0] address]
  :if ([:len $detected] > 0) do={ :set serverIp $detected }
}

:local hsGw "172.16.50.1"
:local profIds [/ip/hotspot/profile find name="hsprof-netmonitor"]
:if ([:len $profIds] > 0) do={
  :local detectedGw [/ip/hotspot/profile get [:pick $profIds 0] hotspot-address]
  :if ([:len $detectedGw] > 0 && $detectedGw != "0.0.0.0") do={ :set hsGw $detectedGw }
}

:put ("NetMonitor cleanup — serverIp=" . $serverIp . " hotspotGw=" . $hsGw)

# 1. Hapus seluruh server 802.1X (dot1x) & skrip DHCP webhook lama
/interface/dot1x/server
:if ([:len [find]] > 0) do={
  remove [find]
}

/ip/dhcp-server
:foreach d in=[find lease-script="netmonitor-dhcp-sync"] do={
  set $d lease-script=""
}

/system/script
:if ([:len [find name="netmonitor-dhcp-sync"]] > 0) do={
  remove [find name="netmonitor-dhcp-sync"]
}

# 2. Hapus logging debug RADIUS/Dot1X yang membebani memori/CPU
/system/logging
:foreach l in=[find where topics~"radius" && topics~"debug"] do={
  remove $l
}
:foreach l in=[find where topics~"dot1x"] do={
  remove $l
}

# 3. Optimasi port bridge & VLAN 50 pada bridge-lan
/interface/bridge/port
:if ([:len [find bridge=bridge-lan interface="ether3"]] > 0) do={
  set [find bridge=bridge-lan interface="ether3"] pvid=10 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes
}
:foreach p in={"ether4";"ether5";"ether6";"ether7";"ether8";"ether9"} do={
  :if ([:len [find bridge=bridge-lan interface=$p]] > 0) do={
    set [find bridge=bridge-lan interface=$p] pvid=50 horizon=1 edge=yes frame-types=admit-only-untagged-and-priority-tagged ingress-filtering=yes
  }
}

/interface/bridge/vlan
:if ([:len [find bridge=bridge-lan vlan-ids=50]] > 0) do={
  set [find bridge=bridge-lan vlan-ids=50] tagged=bridge-lan,ether2 untagged=ether4,ether5,ether6,ether7,ether8,ether9
} else={
  add bridge=bridge-lan vlan-ids=50 tagged=bridge-lan,ether2 untagged=ether4,ether5,ether6,ether7,ether8,ether9 comment="VLAN 50 Gerbang Hotspot"
}

# 4. Hapus IP sekunder pada vlan50-access (GW pool lama) + VLAN/DHCP/IP legacy 802.1X
:local hsGwPrefix ($hsGw . "/")
/ip/address
:foreach a in=[find where interface="vlan50-access" && dynamic=no] do={
  :local addr [/ip/address get $a address]
  :if ([:pick $addr 0 [:len $hsGwPrefix]] != $hsGwPrefix) do={
    :put ("Menghapus IP sekunder vlan50-access: " . $addr)
    remove $a
  }
}

# Hapus DHCP server, network, IP & interface VLAN legacy (vlan500-bod, vlan200-guest)
/ip/dhcp-server
:foreach dname in={"dhcp-vlan500";"dhcp-vlan200"} do={
  :if ([:len [find name=$dname]] > 0) do={
    remove [find name=$dname]
  }
}
/ip/dhcp-server/network
:foreach net in={"10.50.66.0/24";"192.168.66.0/24"} do={
  :if ([:len [find address=$net]] > 0) do={
    remove [find address=$net]
  }
}
/ip/address
:foreach iface in={"vlan500-bod";"vlan200-guest"} do={
  :if ([:len [find interface=$iface dynamic=no]] > 0) do={
    remove [find interface=$iface dynamic=no]
  }
}
/interface/vlan
:foreach vname in={"vlan500-bod";"vlan200-guest"} do={
  :if ([:len [find name=$vname]] > 0) do={
    remove [find name=$vname]
  }
}

# Hapus IP Pool yang tidak dipakai DHCP server maupun Hotspot
/ip/pool
:foreach pname in={"pool-vlan10";"pool-vlan20";"pool-vlan99";"pool-vlan500";"pool-vlan200"} do={
  :if ([:len [find name=$pname]] > 0) do={
    :local usedByDhcp [:len [/ip/dhcp-server find address-pool=$pname]]
    :local usedByHs [:len [/ip/hotspot find address-pool=$pname]]
    :if ($usedByDhcp = 0 && $usedByHs = 0) do={
      :put ("Menghapus IP Pool tak terpakai: " . $pname)
      remove [find name=$pname]
    }
  }
}

# 5. Optimasi RADIUS & Hotspot (Hotspot-only, radius-interim-update=received, address-pool=none)
/radius
:foreach r in=[find comment~"NetMonitor"] do={
  set $r service=hotspot
}
/radius/incoming
set accept=yes port=3799

/ip/hotspot/profile
:if ([:len [find name="hsprof-netmonitor"]] > 0) do={
  set [find name="hsprof-netmonitor"] use-radius=yes radius-accounting=yes radius-interim-update=received login-by=http-pap,http-chap
}

/ip/hotspot
:if ([:len [find name="hs-access"]] > 0) do={
  set [find name="hs-access"] interface=vlan50-access address-pool=none disabled=no
}

/ip/hotspot/user/profile
set default address-pool=none keepalive-timeout=2m shared-users=1

# 6. Interface List MGMT & Pembersihan List / Address-List Tak Terpakai
/interface/list
:if ([:len [find name="MGMT"]] = 0) do={
  add name=MGMT
}

/interface/list/member
:if ([:len [/interface find name="vlan10-mgmt"]] > 0 && [:len [find list="MGMT" interface="vlan10-mgmt"]] = 0) do={
  add list=MGMT interface=vlan10-mgmt
}
:if ([:len [/interface find name="ether10"]] > 0 && [:len [find list="MGMT" interface="ether10"]] = 0) do={
  add list=MGMT interface=ether10
}

# 7. Firewall Migration (URUTAN AMAN ANTI-LOCKOUT)
# 7A. Hapus rule FastTrack serta rule filter/NAT statis yang disabled atau invalid
/ip/firewall/filter
:if ([:len [find action=fasttrack-connection dynamic=no]] > 0) do={
  remove [find action=fasttrack-connection dynamic=no]
}
:foreach r in=[find where dynamic=no && (disabled=yes || invalid=yes)] do={
  remove $r
}

/ip/firewall/nat
:foreach r in=[find where dynamic=no && (disabled=yes || invalid=yes)] do={
  remove $r
}

# 7B. Pastikan rule INPUT baru tersedia SEBELUM menghapus rule INPUT lama
/ip/firewall/filter
:if ([:len [find chain=input comment="Input Established"]] = 0) do={
  add chain=input connection-state=established,related,untracked action=accept comment="Input Established"
} else={
  set [find chain=input comment="Input Established"] connection-state=established,related,untracked action=accept
}
:if ([:len [find chain=input comment="Drop Invalid Input"]] = 0) do={
  add chain=input connection-state=invalid action=drop comment="Drop Invalid Input"
}
:if ([:len [find chain=input comment="Mgmt from VLAN 10 Infra & ether10"]] = 0) do={
  add chain=input in-interface-list=MGMT action=accept comment="Mgmt from VLAN 10 Infra & ether10"
}
:if ([:len [find chain=input comment="Mgmt from Role MGMT (Hotspot)"]] = 0) do={
  add chain=input in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt action=accept comment="Mgmt from Role MGMT (Hotspot)"
}
:if ([:len [find chain=input comment="Allow Hotspot DHCP & DNS/Proxy UDP"]] = 0) do={
  add chain=input in-interface=vlan50-access protocol=udp dst-port=53,67,64872 action=accept comment="Allow Hotspot DHCP & DNS/Proxy UDP"
}
:if ([:len [find chain=input comment="Allow Hotspot Portal TCP"]] = 0) do={
  add chain=input in-interface=vlan50-access protocol=tcp dst-port=53,80,443,64872-64875 action=accept comment="Allow Hotspot Portal TCP"
}

# Hapus rule INPUT lama yang redundan
:foreach c in={"RADIUS CoA from NetMonitor";"Mgmt from VLAN 10 Infra";"Mgmt from Off-Bridge ether10";"Allow DHCP vlan50-access";"Allow Hotspot DNS/Proxy UDP";"Drop DNS from WAN (UDP)";"Drop DNS from WAN (TCP)";"Drop Other Input from Hotspot Clients";"Mgmt from bridge1";"Mgmt from Off-Bridge";"Allow DHCP"} do={
  :if ([:len [find chain=input comment=$c dynamic=no]] > 0) do={
    remove [find chain=input comment=$c dynamic=no]
  }
}

# Pastikan "Drop All Other Input" ada di paling bawah chain input (hanya jika rule MGMT aktif)
:if ([:len [find chain=input comment="Mgmt from VLAN 10 Infra & ether10" disabled=no]] > 0) do={
  :if ([:len [find chain=input comment="Drop All Other Input" dynamic=no]] > 0) do={
    remove [find chain=input comment="Drop All Other Input" dynamic=no]
  }
  add chain=input action=drop comment="Drop All Other Input"
}

# 7C. Pastikan rule FORWARD baru tersedia lalu hapus rule lama per-Role/legacy
:if ([:len [find chain=forward comment="Forward Established"]] = 0) do={
  add chain=forward connection-state=established,related,untracked action=accept comment="Forward Established"
} else={
  set [find chain=forward comment="Forward Established"] connection-state=established,related,untracked action=accept
}
:if ([:len [find chain=forward comment="Drop Invalid Forward"]] = 0) do={
  add chain=forward connection-state=invalid action=drop comment="Drop Invalid Forward"
}
:if ([:len [find chain=forward comment="Block DoT Bypass"]] = 0) do={
  add chain=forward in-interface=vlan50-access protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass"
}
:if ([:len [find chain=forward comment="Block DoQ Bypass"]] = 0) do={
  add chain=forward in-interface=vlan50-access protocol=udp dst-port=853 action=drop comment="Block DoQ Bypass"
}
:if ([:len [find chain=forward comment="Allow AdGuard DNS UDP (Auth)"]] = 0) do={
  add chain=forward in-interface=vlan50-access hotspot=auth dst-address=$serverIp protocol=udp dst-port=53 action=accept comment="Allow AdGuard DNS UDP (Auth)"
} else={
  set [find chain=forward comment="Allow AdGuard DNS UDP (Auth)"] dst-address=$serverIp
}
:if ([:len [find chain=forward comment="Allow AdGuard DNS TCP (Auth)"]] = 0) do={
  add chain=forward in-interface=vlan50-access hotspot=auth dst-address=$serverIp protocol=tcp dst-port=53 action=accept comment="Allow AdGuard DNS TCP (Auth)"
} else={
  set [find chain=forward comment="Allow AdGuard DNS TCP (Auth)"] dst-address=$serverIp
}
:if ([:len [find chain=forward comment="Role MGMT -> VLAN 10 Infra" dynamic=no]] > 0) do={
  remove [find chain=forward comment="Role MGMT -> VLAN 10 Infra" dynamic=no]
}
add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=vlan-mgmt out-interface=vlan10-mgmt action=accept comment="Role MGMT -> VLAN 10 Infra"

:if ([:len [find chain=forward comment="Hotspot Auth -> Internet"]] = 0) do={
  add chain=forward in-interface=vlan50-access hotspot=auth out-interface-list=WAN action=accept comment="Hotspot Auth -> Internet"
}

# Hapus rule FORWARD lama yang redundan / legacy 802.1X
:foreach c in={"Role MGMT -> Internet";"Role BOD -> Internet";"Role Guest -> Internet";"Isolate Role BOD from Internal";"Isolate Role Guest from Internal";"Infra VLAN 10 -> Internet";"Block DoT Bypass (LAN-CLIENTS)";"Block DoQ Bypass (LAN-CLIENTS)";"Block External DNS UDP (bridge1)";"Block External DNS TCP (bridge1)";"Block DoT Bypass (bridge1)";"Block DoQ Bypass (bridge1)";"Allow AdGuard DNS UDP";"Allow AdGuard DNS TCP";"Isolate Guest from Internal VLANs";"Protect Mgmt (bridge1) from BOD"} do={
  :if ([:len [find chain=forward comment=$c dynamic=no]] > 0) do={
    remove [find chain=forward comment=$c dynamic=no]
  }
}
:foreach r in=[find where chain=forward dynamic=no && (in-interface-list="LAN-CLIENTS" || in-interface="vlan500-bod" || in-interface="vlan200-guest")] do={
  remove $r
}

# Letakkan rule drop akhir di paling bawah chain forward
:foreach c in={"BLOCK All Other Hotspot Traffic";"Drop Unsolicited WAN Forward"} do={
  :if ([:len [find chain=forward comment=$c dynamic=no]] > 0) do={
    remove [find chain=forward comment=$c dynamic=no]
  }
}
add chain=forward in-interface=vlan50-access action=drop comment="BLOCK All Other Hotspot Traffic"
add chain=forward in-interface-list=WAN connection-state=new connection-nat-state=!dstnat action=drop comment="Drop Unsolicited WAN Forward"

# 7D. Rapikan NAT pre-hotspot DNS & hapus rule dstnat DNS legacy
/ip/firewall/nat
:foreach c in={"Force DNS UDP -> AdGuard";"Force DNS TCP -> AdGuard"} do={
  :if ([:len [find chain=dstnat comment=$c dynamic=no]] > 0) do={
    remove [find chain=dstnat comment=$c dynamic=no]
  }
}
:if ([:len [find chain=pre-hotspot comment="Force DNS UDP Auth -> AdGuard"]] = 0) do={
  add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=udp dst-port=53 action=dst-nat to-addresses=$serverIp to-ports=53 comment="Force DNS UDP Auth -> AdGuard"
} else={
  set [find chain=pre-hotspot comment="Force DNS UDP Auth -> AdGuard"] !src-address to-addresses=$serverIp to-ports=53
}
:if ([:len [find chain=pre-hotspot comment="Force DNS TCP Auth -> AdGuard"]] = 0) do={
  add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=tcp dst-port=53 action=dst-nat to-addresses=$serverIp to-ports=53 comment="Force DNS TCP Auth -> AdGuard"
} else={
  set [find chain=pre-hotspot comment="Force DNS TCP Auth -> AdGuard"] !src-address to-addresses=$serverIp to-ports=53
}

# 8. Hapus Address-List statis & Interface List tak terpakai (setelah rule lama dihapus)
/ip/firewall/address-list
:foreach lname in={"INTERNAL-NETS";"INTERNAL-VLANS"} do={
  :if ([:len [find list=$lname dynamic=no]] > 0) do={
    remove [find list=$lname dynamic=no]
  }
}

/interface/list/member
:foreach lname in={"LAN-ACCESS";"LAN-CLIENTS"} do={
  :if ([:len [find list=$lname]] > 0) do={
    remove [find list=$lname]
  }
}
/interface/list
:foreach lname in={"LAN-ACCESS";"LAN-CLIENTS"} do={
  :if ([:len [find name=$lname]] > 0) do={
    remove [find name=$lname]
  }
}

# 9. Pastikan Bridge VLAN Filtering aktif pada bridge-lan
/interface/bridge
set [find name=bridge-lan] vlan-filtering=yes

# ------------------------------------------------------------------------------
# LANGKAH WAJIB SETELAH SKRIP INI DIJALANKAN:
# 1. Di Dashboard NetMonitor -> Pengaturan:
#    Klik "Hapus Framed-Pool Lama & Resync Role -> RADIUS" (atau Resync Role -> RADIUS)
#    agar atribut Framed-Pool & Tunnel-* lama terhapus dari radgroupreply.
# 2. Di Server Ubuntu, perbarui UFW untuk subnet Hotspot tunggal 172.16.50.0/24:
#      sudo ufw allow from 172.16.50.0/24 to any port 53
#      sudo ufw allow from 172.16.50.0/24 to any port 3000 proto tcp
#      sudo ufw allow from 172.16.50.0/24 to any port 4000 proto tcp
#      sudo ufw allow from 172.16.50.0/24 to any port 8080 proto tcp
#      # Hapus rule UFW lama jika ada (10.71.33.0/24, 10.50.22.0/24, 192.168.22.0/24).
# 3. Verifikasi di Terminal RB3011:
#      /ip/address/print
#      /ip/pool/print
#      /ip/firewall/filter/print stats
#      /ip/firewall/nat/print stats
#      /ip/firewall/address-list/print
# ------------------------------------------------------------------------------
