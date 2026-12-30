# ==============================================================================
# NetMonitor — Skrip Cleanup & Optimasi Idempoten (Single-Subnet Hotspot Terpadu)
# ==============================================================================
# Untuk RB3011UiAS-RM (RouterOS v7) yang SUDAH berjalan dan ingin dirapikan:
#   - Seluruh eksekusi dibungkus satu blok `{ ... }` agar variabel :local tetap
#     aktif baik saat di-/import maupun di-paste di Terminal WinBox.
#   - Otomatis memulihkan IP gateway utama vlan50-access serta 3 pool/gateway
#     per Role (pool-vlan10, pool-vlan20, pool-vlan99) jika sempat terhapus.
#   - Menghapus 802.1X (dot1x), DHCP lease-script lama, dan logging debug.
#   - Menghapus IP/DHCP/VLAN/Pool legacy 802.1X (vlan500-bod, vlan200-guest).
#   - Merampingkan Interface List, Address-List statis, NAT & Firewall Filter
#     ke 3 rule NAT + 17 rule Filter yang aman dari lockout.
#
# AMAN: Skrip ini mempertahankan vlan10-mgmt, ether3 (server NetMonitor),
# ether10 (port darurat off-bridge), WAN, dan gateway utama Hotspot.
# Cadangkan router terlebih dahulu:
#   /system/backup/save name=sebelum-cleanup-netmonitor
#   /export file=sebelum-cleanup-netmonitor
# ==============================================================================

{
  # ----------------------------------------------------------------------------
  # 0. Deteksi otomatis IP Server NetMonitor, Interface & Gateway utama Hotspot
  # ----------------------------------------------------------------------------
  :local serverIp "10.71.32.10"
  :local radIds [/radius find comment~"NetMonitor"]
  :if ([:len $radIds] = 0) do={ :set radIds [/radius find] }
  :if ([:len $radIds] > 0) do={
    :local detected [:tostr [/radius get [:pick $radIds 0] address]]
    :if ([:len $detected] >= 7 && $detected != "0.0.0.0") do={
      :set serverIp $detected
    }
  }

  :local hsIface "vlan50-access"
  :local hsProfName "hsprof-netmonitor"
  :local hsIds [/ip/hotspot find name="hs-access"]
  :if ([:len $hsIds] = 0) do={ :set hsIds [/ip/hotspot find disabled=no] }
  :if ([:len $hsIds] > 0) do={
    :local firstHs [:pick $hsIds 0]
    :local detIface [:tostr [/ip/hotspot get $firstHs interface]]
    :if ([:len $detIface] > 0) do={ :set hsIface $detIface }
    :local detProf [:tostr [/ip/hotspot get $firstHs profile]]
    :if ([:len $detProf] > 0) do={ :set hsProfName $detProf }
  }

  :local hsGw "172.16.50.1"
  :local profIds [/ip/hotspot/profile find name=$hsProfName]
  :if ([:len $profIds] = 0) do={ :set profIds [/ip/hotspot/profile find name="hsprof-netmonitor"] }
  :if ([:len $profIds] > 0) do={
    :local detectedGw [:tostr [/ip/hotspot/profile get [:pick $profIds 0] hotspot-address]]
    :if ([:len $detectedGw] >= 7 && $detectedGw != "0.0.0.0") do={
      :set hsGw $detectedGw
    }
  }

  :local primaryAddr ($hsGw . "/24")
  :local hsGwPrefix ($hsGw . "/")
  :put ("NetMonitor cleanup — serverIp=" . $serverIp . " hsIface=" . $hsIface . " hsGw=" . $hsGw)

  # ----------------------------------------------------------------------------
  # 1. Hapus seluruh server 802.1X (dot1x) & skrip DHCP webhook lama
  # ----------------------------------------------------------------------------
  :if ([:len [/interface/dot1x/server find]] > 0) do={
    /interface/dot1x/server remove [/interface/dot1x/server find]
  }

  :foreach d in=[/ip/dhcp-server find lease-script="netmonitor-dhcp-sync"] do={
    /ip/dhcp-server set $d lease-script=""
  }

  :if ([:len [/system/script find name="netmonitor-dhcp-sync"]] > 0) do={
    /system/script remove [/system/script find name="netmonitor-dhcp-sync"]
  }

  # ----------------------------------------------------------------------------
  # 2. Hapus logging debug RADIUS/Dot1X yang membebani memori/CPU
  # ----------------------------------------------------------------------------
  :foreach l in=[/system/logging find] do={
    :local t [:tostr [/system/logging get $l topics]]
    :if (([:typeof [:find $t "radius"]] = "num" && [:typeof [:find $t "debug"]] = "num") || [:typeof [:find $t "dot1x"]] = "num") do={
      /system/logging remove $l
    }
  }

  # ----------------------------------------------------------------------------
  # 3. Optimasi non-destruktif port bridge VLAN 50 (JANGAN timpa pemetaan port/AP!)
  # ----------------------------------------------------------------------------
  # Pertahankan pvid, frame-types, tagged, dan untagged sesuai topologi fisik router Anda.
  # Hanya aktifkan edge=yes pada port bridge yang sudah berada di pvid=50.
  :foreach bp in=[/interface/bridge/port find pvid=50] do={
    /interface/bridge/port set $bp edge=yes
  }

  :if ([:len [/interface/bridge find name="bridge-lan"]] > 0) do={
    :if ([:len [/interface/bridge/vlan find bridge=bridge-lan vlan-ids=50]] = 0) do={
      :put "PERINGATAN: vlan-ids=50 belum ada di /interface/bridge/vlan pada bridge-lan — tambahkan sesuai port AP/LAN fisik Anda."
    }
  }

  # ----------------------------------------------------------------------------
  # 4. Pastikan IP utama Hotspot, 3 Pool Role & Gateway Sekundernya tersedia
  # ----------------------------------------------------------------------------
  :if ([:len [/interface find name=$hsIface]] > 0) do={
    :if ([:len [/ip/address find interface=$hsIface address=$primaryAddr]] = 0) do={
      /ip/address add address=$primaryAddr interface=$hsIface comment="GW VLAN 50 Gerbang Hotspot"
      :put ("Memulihkan IP utama Hotspot: " . $primaryAddr . " pada " . $hsIface)
    }
  }

  # Pastikan 3 IP Pool Role tersedia (JANGAN hapus pool-vlan10/20/99!)
  :if ([:len [/ip/pool find name="pool-vlan10"]] = 0) do={
    /ip/pool add name=pool-vlan10 ranges=10.71.33.10-10.71.33.240
    :put "Membuat IP Pool: pool-vlan10 (10.71.33.10-10.71.33.240)"
  }
  :if ([:len [/ip/pool find name="pool-vlan20"]] = 0) do={
    /ip/pool add name=pool-vlan20 ranges=10.50.22.10-10.50.22.240
    :put "Membuat IP Pool: pool-vlan20 (10.50.22.10-10.50.22.240)"
  }
  :if ([:len [/ip/pool find name="pool-vlan99"]] = 0) do={
    /ip/pool add name=pool-vlan99 ranges=192.168.22.10-192.168.22.240
    :put "Membuat IP Pool: pool-vlan99 (192.168.22.10-192.168.22.240)"
  }

  # Pastikan IP gateway sekunder (.1/24) pada $hsIface ada untuk setiap pool Role
  # (wajib agar paket balasan ke to-address 1:1 NAT tidak looping / Tx = 0 bps!)
  :if ([:len [/interface find name=$hsIface]] > 0) do={
    :foreach pname in={"pool-vlan10";"pool-vlan20";"pool-vlan99"} do={
      :local pid [/ip/pool find name=$pname]
      :if ([:len $pid] > 0) do={
        :local rng [:tostr [/ip/pool get [:pick $pid 0] ranges]]
        :local commaPos [:find $rng ","]
        :local seg $rng
        :if ([:typeof $commaPos] = "num") do={ :set seg [:pick $rng 0 $commaPos] }
        :local dashPos [:find $seg "-"]
        :local startIp $seg
        :if ([:typeof $dashPos] = "num") do={ :set startIp [:pick $seg 0 $dashPos] }
        :local d1 [:find $startIp "."]
        :if ([:typeof $d1] = "num") do={
          :local d2 [:find $startIp "." ($d1 + 1)]
          :if ([:typeof $d2] = "num") do={
            :local d3 [:find $startIp "." ($d2 + 1)]
            :if ([:typeof $d3] = "num") do={
              :local gw ([:pick $startIp 0 $d3] . ".1/24")
              :if ([:len [/ip/address find interface=$hsIface address=$gw]] = 0) do={
                /ip/address add address=$gw interface=$hsIface comment=("GW Pool " . $pname)
                :put ("Menambahkan GW Pool " . $pname . ": " . $gw . " pada " . $hsIface)
              }
            }
          }
        }
      }
    }
  }

  # Hapus IP address statis yang disabled / invalid
  :foreach a in=[/ip/address find dynamic=no disabled=yes] do={
    /ip/address remove $a
  }
  :foreach a in=[/ip/address find dynamic=no invalid=yes] do={
    /ip/address remove $a
  }

  # Hapus DHCP server, network, IP & interface VLAN legacy (vlan500-bod, vlan200-guest)
  :foreach dname in={"dhcp-vlan500";"dhcp-vlan200"} do={
    :if ([:len [/ip/dhcp-server find name=$dname]] > 0) do={
      /ip/dhcp-server remove [/ip/dhcp-server find name=$dname]
    }
  }
  :foreach net in={"10.50.66.0/24";"192.168.66.0/24"} do={
    :if ([:len [/ip/dhcp-server/network find address=$net]] > 0) do={
      /ip/dhcp-server/network remove [/ip/dhcp-server/network find address=$net]
    }
  }
  :foreach iface in={"vlan500-bod";"vlan200-guest"} do={
    :if ([:len [/ip/address find interface=$iface dynamic=no]] > 0) do={
      /ip/address remove [/ip/address find interface=$iface dynamic=no]
    }
  }
  :foreach vname in={"vlan500-bod";"vlan200-guest"} do={
    :if ([:len [/interface/vlan find name=$vname]] > 0) do={
      /interface/vlan remove [/interface/vlan find name=$vname]
    }
  }

  # Hapus HANYA IP Pool legacy 802.1X yang tidak dipakai DHCP server maupun Hotspot
  :foreach pname in={"pool-vlan500";"pool-vlan200"} do={
    :if ([:len [/ip/pool find name=$pname]] > 0) do={
      :local usedByDhcp [:len [/ip/dhcp-server find address-pool=$pname]]
      :local usedByHs [:len [/ip/hotspot find address-pool=$pname]]
      :if ($usedByDhcp = 0 && $usedByHs = 0) do={
        :put ("Menghapus IP Pool legacy tak terpakai: " . $pname)
        /ip/pool remove [/ip/pool find name=$pname]
      }
    }
  }

  # ----------------------------------------------------------------------------
  # 5. Optimasi RADIUS & Hotspot (Hotspot-only, address-pool=none)
  # ----------------------------------------------------------------------------
  :foreach r in=[/radius find comment~"NetMonitor"] do={
    /radius set $r service=hotspot
  }
  /radius/incoming set accept=yes port=3799

  :if ([:len [/ip/hotspot/profile find name=$hsProfName]] > 0) do={
    /ip/hotspot/profile set [/ip/hotspot/profile find name=$hsProfName] use-radius=yes radius-accounting=yes radius-interim-update=received login-by=http-pap,http-chap
  }

  :if ([:len [/ip/hotspot find name="hs-access"]] > 0) do={
    /ip/hotspot set [/ip/hotspot find name="hs-access"] interface=$hsIface address-pool=none disabled=no
  }

  /ip/hotspot/user/profile set default address-pool=none keepalive-timeout=2m shared-users=1

  # ----------------------------------------------------------------------------
  # 6. Pastikan Interface List WAN & MGMT tersedia
  # ----------------------------------------------------------------------------
  :if ([:len [/interface/list find name="WAN"]] = 0) do={
    /interface/list add name=WAN
  }
  :if ([:len [/interface/list/member find list="WAN"]] = 0 && [:len [/interface find name="ether1"]] > 0) do={
    /interface/list/member add list=WAN interface=ether1
  }

  :if ([:len [/interface/list find name="MGMT"]] = 0) do={
    /interface/list add name=MGMT
  }
  :if ([:len [/interface find name="vlan10-mgmt"]] > 0 && [:len [/interface/list/member find list="MGMT" interface="vlan10-mgmt"]] = 0) do={
    /interface/list/member add list=MGMT interface=vlan10-mgmt
  }
  :if ([:len [/interface find name="ether10"]] > 0 && [:len [/interface/list/member find list="MGMT" interface="ether10"]] = 0) do={
    /interface/list/member add list=MGMT interface=ether10
  }

  # ----------------------------------------------------------------------------
  # 7. Firewall Migration (URUTAN AMAN ANTI-LOCKOUT, full absolute path)
  # ----------------------------------------------------------------------------
  # 7A. Hapus rule FastTrack serta rule filter/NAT statis yang disabled / invalid
  :if ([:len [/ip/firewall/filter find action=fasttrack-connection dynamic=no]] > 0) do={
    /ip/firewall/filter remove [/ip/firewall/filter find action=fasttrack-connection dynamic=no]
  }
  :foreach r in=[/ip/firewall/filter find dynamic=no disabled=yes] do={
    /ip/firewall/filter remove $r
  }
  :foreach r in=[/ip/firewall/filter find dynamic=no invalid=yes] do={
    /ip/firewall/filter remove $r
  }
  :foreach r in=[/ip/firewall/nat find dynamic=no disabled=yes] do={
    /ip/firewall/nat remove $r
  }
  :foreach r in=[/ip/firewall/nat find dynamic=no invalid=yes] do={
    /ip/firewall/nat remove $r
  }

  # 7B. Pastikan rule INPUT baru tersedia SEBELUM menghapus rule INPUT lama
  :if ([:len [/ip/firewall/filter find chain=input comment="Input Established"]] = 0) do={
    /ip/firewall/filter add chain=input connection-state=established,related,untracked action=accept comment="Input Established"
  } else={
    /ip/firewall/filter set [/ip/firewall/filter find chain=input comment="Input Established"] connection-state=established,related,untracked action=accept
  }
  :if ([:len [/ip/firewall/filter find chain=input comment="Drop Invalid Input"]] = 0) do={
    /ip/firewall/filter add chain=input connection-state=invalid action=drop comment="Drop Invalid Input"
  }
  :if ([:len [/ip/firewall/filter find chain=input comment="Mgmt from VLAN 10 Infra & ether10"]] = 0) do={
    /ip/firewall/filter add chain=input in-interface-list=MGMT action=accept comment="Mgmt from VLAN 10 Infra & ether10"
  }
  :if ([:len [/ip/firewall/filter find chain=input comment="Mgmt from Role MGMT (Hotspot)"]] = 0) do={
    /ip/firewall/filter add chain=input in-interface=$hsIface hotspot=auth src-address-list=vlan-mgmt action=accept comment="Mgmt from Role MGMT (Hotspot)"
  }
  :if ([:len [/ip/firewall/filter find chain=input comment="Allow Hotspot DHCP & DNS/Proxy UDP"]] = 0) do={
    /ip/firewall/filter add chain=input in-interface=$hsIface protocol=udp dst-port=53,67,64872 action=accept comment="Allow Hotspot DHCP & DNS/Proxy UDP"
  }
  :if ([:len [/ip/firewall/filter find chain=input comment="Allow Hotspot Portal TCP"]] = 0) do={
    /ip/firewall/filter add chain=input in-interface=$hsIface protocol=tcp dst-port=53,80,443,64872-64875 action=accept comment="Allow Hotspot Portal TCP"
  }

  # Hapus rule INPUT lama yang redundan
  :foreach c in={"RADIUS CoA from NetMonitor";"Mgmt from VLAN 10 Infra";"Mgmt from Off-Bridge ether10";"Allow DHCP vlan50-access";"Allow Hotspot DNS/Proxy UDP";"Drop DNS from WAN (UDP)";"Drop DNS from WAN (TCP)";"Drop Other Input from Hotspot Clients";"Mgmt from bridge1";"Mgmt from Off-Bridge";"Allow DHCP"} do={
    :if ([:len [/ip/firewall/filter find chain=input comment=$c dynamic=no]] > 0) do={
      /ip/firewall/filter remove [/ip/firewall/filter find chain=input comment=$c dynamic=no]
    }
  }

  # Pastikan "Drop All Other Input" ada di paling bawah chain input (hanya jika rule MGMT aktif)
  :if ([:len [/ip/firewall/filter find chain=input comment="Mgmt from VLAN 10 Infra & ether10" disabled=no]] > 0) do={
    :if ([:len [/ip/firewall/filter find chain=input comment="Drop All Other Input" dynamic=no]] > 0) do={
      /ip/firewall/filter remove [/ip/firewall/filter find chain=input comment="Drop All Other Input" dynamic=no]
    }
    /ip/firewall/filter add chain=input action=drop comment="Drop All Other Input"
  }

  # 7C. Rapikan rule FORWARD dengan nilai $serverIp & $hsIface yang valid
  :if ([:len [/ip/firewall/filter find chain=forward comment="Forward Established"]] = 0) do={
    /ip/firewall/filter add chain=forward connection-state=established,related,untracked action=accept comment="Forward Established"
  } else={
    /ip/firewall/filter set [/ip/firewall/filter find chain=forward comment="Forward Established"] connection-state=established,related,untracked action=accept
  }
  :if ([:len [/ip/firewall/filter find chain=forward comment="Drop Invalid Forward"]] = 0) do={
    /ip/firewall/filter add chain=forward connection-state=invalid action=drop comment="Drop Invalid Forward"
  }
  :if ([:len [/ip/firewall/filter find chain=forward comment="Block DoT Bypass"]] = 0) do={
    /ip/firewall/filter add chain=forward in-interface=$hsIface protocol=tcp dst-port=853 action=drop comment="Block DoT Bypass"
  }
  :if ([:len [/ip/firewall/filter find chain=forward comment="Block DoQ Bypass"]] = 0) do={
    /ip/firewall/filter add chain=forward in-interface=$hsIface protocol=udp dst-port=853 action=drop comment="Block DoQ Bypass"
  }

  # Recreate rule DNS, Role MGMT, dan Internet agar selalu memakai $serverIp valid & urutan benar
  :foreach c in={"Allow AdGuard DNS UDP (Auth)";"Allow AdGuard DNS TCP (Auth)";"Role MGMT -> VLAN 10 Infra";"Hotspot Auth -> Internet"} do={
    :if ([:len [/ip/firewall/filter find chain=forward comment=$c dynamic=no]] > 0) do={
      /ip/firewall/filter remove [/ip/firewall/filter find chain=forward comment=$c dynamic=no]
    }
  }
  /ip/firewall/filter add chain=forward in-interface=$hsIface hotspot=auth dst-address=$serverIp protocol=udp dst-port=53 action=accept comment="Allow AdGuard DNS UDP (Auth)"
  /ip/firewall/filter add chain=forward in-interface=$hsIface hotspot=auth dst-address=$serverIp protocol=tcp dst-port=53 action=accept comment="Allow AdGuard DNS TCP (Auth)"
  :if ([:len [/interface find name="vlan10-mgmt"]] > 0) do={
    /ip/firewall/filter add chain=forward in-interface=$hsIface hotspot=auth src-address-list=vlan-mgmt out-interface=vlan10-mgmt action=accept comment="Role MGMT -> VLAN 10 Infra"
  }
  /ip/firewall/filter add chain=forward in-interface=$hsIface hotspot=auth out-interface-list=WAN action=accept comment="Hotspot Auth -> Internet"

  # Hapus rule FORWARD lama yang redundan / legacy 802.1X
  :foreach c in={"Role MGMT -> Internet";"Role BOD -> Internet";"Role Guest -> Internet";"Isolate Role BOD from Internal";"Isolate Role Guest from Internal";"Infra VLAN 10 -> Internet";"Block DoT Bypass (LAN-CLIENTS)";"Block DoQ Bypass (LAN-CLIENTS)";"Block External DNS UDP (bridge1)";"Block External DNS TCP (bridge1)";"Block DoT Bypass (bridge1)";"Block DoQ Bypass (bridge1)";"Allow AdGuard DNS UDP";"Allow AdGuard DNS TCP";"Isolate Guest from Internal VLANs";"Protect Mgmt (bridge1) from BOD"} do={
    :if ([:len [/ip/firewall/filter find chain=forward comment=$c dynamic=no]] > 0) do={
      /ip/firewall/filter remove [/ip/firewall/filter find chain=forward comment=$c dynamic=no]
    }
  }
  :foreach r in=[/ip/firewall/filter find chain=forward dynamic=no in-interface-list="LAN-CLIENTS"] do={
    /ip/firewall/filter remove $r
  }
  :foreach r in=[/ip/firewall/filter find chain=forward dynamic=no in-interface="vlan500-bod"] do={
    /ip/firewall/filter remove $r
  }
  :foreach r in=[/ip/firewall/filter find chain=forward dynamic=no in-interface="vlan200-guest"] do={
    /ip/firewall/filter remove $r
  }

  # Letakkan rule drop akhir di paling bawah chain forward
  :foreach c in={"BLOCK All Other Hotspot Traffic";"Drop Unsolicited WAN Forward"} do={
    :if ([:len [/ip/firewall/filter find chain=forward comment=$c dynamic=no]] > 0) do={
      /ip/firewall/filter remove [/ip/firewall/filter find chain=forward comment=$c dynamic=no]
    }
  }
  /ip/firewall/filter add chain=forward in-interface=$hsIface action=drop comment="BLOCK All Other Hotspot Traffic"
  /ip/firewall/filter add chain=forward in-interface-list=WAN connection-state=new connection-nat-state=!dstnat action=drop comment="Drop Unsolicited WAN Forward"

  # 7D. Recreate NAT pre-hotspot DNS dengan $serverIp valid & hapus rule dstnat DNS legacy
  :foreach c in={"Force DNS UDP -> AdGuard";"Force DNS TCP -> AdGuard"} do={
    :if ([:len [/ip/firewall/nat find chain=dstnat comment=$c dynamic=no]] > 0) do={
      /ip/firewall/nat remove [/ip/firewall/nat find chain=dstnat comment=$c dynamic=no]
    }
  }
  :foreach c in={"Force DNS UDP Auth -> AdGuard";"Force DNS TCP Auth -> AdGuard"} do={
    :if ([:len [/ip/firewall/nat find chain=pre-hotspot comment=$c dynamic=no]] > 0) do={
      /ip/firewall/nat remove [/ip/firewall/nat find chain=pre-hotspot comment=$c dynamic=no]
    }
  }
  /ip/firewall/nat add chain=pre-hotspot in-interface=$hsIface hotspot=auth protocol=udp dst-port=53 action=dst-nat to-addresses=$serverIp to-ports=53 comment="Force DNS UDP Auth -> AdGuard"
  /ip/firewall/nat add chain=pre-hotspot in-interface=$hsIface hotspot=auth protocol=tcp dst-port=53 action=dst-nat to-addresses=$serverIp to-ports=53 comment="Force DNS TCP Auth -> AdGuard"

  # ----------------------------------------------------------------------------
  # 8. Hapus Address-List statis & Interface List tak terpakai
  # ----------------------------------------------------------------------------
  :foreach lname in={"INTERNAL-NETS";"INTERNAL-VLANS"} do={
    :if ([:len [/ip/firewall/address-list find list=$lname dynamic=no]] > 0) do={
      /ip/firewall/address-list remove [/ip/firewall/address-list find list=$lname dynamic=no]
    }
  }
  :foreach lname in={"LAN-ACCESS";"LAN-CLIENTS"} do={
    :if ([:len [/interface/list/member find list=$lname]] > 0) do={
      /interface/list/member remove [/interface/list/member find list=$lname]
    }
    :if ([:len [/interface/list find name=$lname]] > 0) do={
      /interface/list remove [/interface/list find name=$lname]
    }
  }

  # ----------------------------------------------------------------------------
  # 9. Pastikan Bridge VLAN Filtering aktif pada bridge-lan
  # ----------------------------------------------------------------------------
  :if ([:len [/interface/bridge find name="bridge-lan"]] > 0) do={
    /interface/bridge set [/interface/bridge find name="bridge-lan"] vlan-filtering=yes
  }

  :put "=========================================================================="
  :put ("SELESAI optimasi NetMonitor! serverIp=" . $serverIp . " hsIface=" . $hsIface . " gw=" . $primaryAddr)
  :put "WAJIB: 1) Di Dashboard NetMonitor -> Pengaturan -> klik 'Resync Role -> RADIUS'"
  :put "          (pastikan tiap Role berisi Framed-Pool: pool-vlan10 / pool-vlan20 / pool-vlan99)"
  :put "       2) Di Server Ubuntu -> izinkan UFW port 53 dari 10.71.33.0/24, 10.50.22.0/24, 192.168.22.0/24"
  :put "          dan port 3000,4000,8080/tcp dari 10.71.33.0/24 (sesuaikan jika subnet pool berbeda)"
  :put "=========================================================================="
}
