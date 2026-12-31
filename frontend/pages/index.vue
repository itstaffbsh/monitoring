<template>
  <div class="space-y-6">
    <!-- Filter Bar -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2">
        <button
          v-for="opt in rangeOptions"
          :key="opt.value"
          :class="[
            'rounded-lg px-3 py-1.5 text-xs font-semibold transition',
            range === opt.value
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
          ]"
          @click="setRange(opt.value)"
        >
          {{ opt.label }}
        </button>
      </div>
      <div class="flex items-center gap-2">
        <span
          :class="[
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium',
            overview?.adguardConnected
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : 'border-rose-200 bg-rose-50 text-rose-700',
          ]"
        >
          <span class="h-1.5 w-1.5 rounded-full" :class="overview?.adguardConnected ? 'bg-emerald-500' : 'bg-rose-500'" />
          AdGuard: {{ overview?.adguardConnected ? 'Terhubung' : 'Offline' }}
        </span>
        <button class="btn-secondary px-3 py-1.5 text-xs" :disabled="loading" @click="loadAll">
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loading }" />
          Refresh
        </button>
      </div>
    </div>

    <!-- Diagnostic Banners -->
    <div
      v-if="overview && (!overview.adguardConnected || overview.adguardError)"
      class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
    >
      <div>
        <strong>Koneksi / Sinkronisasi AdGuard Home bermasalah:</strong>
        {{ overview.adguardError || 'Tidak dapat menghubungi AdGuard Home API.' }}
      </div>
      <NuxtLink to="/settings" class="font-semibold underline hover:text-rose-950">Periksa Pengaturan</NuxtLink>
    </div>

    <!-- KPI Grid -->
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard
        title="Total Download"
        :value="formatBytes(overview?.totalDownloadBytes)"
        :subtitle="`Live: ${formatBps(overview?.currentDownloadBps)}`"
        tone="emerald"
      >
        <template #icon><ArrowDownCircle class="h-5 w-5" /></template>
      </StatCard>

      <StatCard
        title="Total Upload"
        :value="formatBytes(overview?.totalUploadBytes)"
        :subtitle="`Live: ${formatBps(overview?.currentUploadBps)}`"
        tone="sky"
      >
        <template #icon><ArrowUpCircle class="h-5 w-5" /></template>
      </StatCard>

      <StatCard
        title="Sesi Online / User"
        :value="`${overview?.onlineSessions ?? 0} / ${overview?.totalUsers ?? 0}`"
        :subtitle="`${overview?.activeUsers ?? 0} aktif • ${overview?.totalRoles ?? 0} Role/VLAN`"
        tone="indigo"
      >
        <template #icon><Users class="h-5 w-5" /></template>
      </StatCard>

      <StatCard
        title="Akses DNS User"
        :value="overview?.totalDnsQueries ?? 0"
        :subtitle="`${overview?.uniqueDnsDomains ?? 0} domain unik diakses`"
        tone="amber"
      >
        <template #icon><Globe class="h-5 w-5" /></template>
      </StatCard>
    </div>

    <!-- Charts -->
    <div class="grid grid-cols-1 gap-6 xl:grid-cols-3">
      <div class="card p-5 xl:col-span-2">
        <div class="mb-4 flex items-center justify-between">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Penggunaan Bandwidth Jaringan (Upload vs Download)</h2>
            <p class="text-xs text-slate-500">Agregasi seluruh sesi FreeRADIUS <code class="font-mono-num">radacct</code></p>
          </div>
        </div>
        <BandwidthChart :series="series" :height="280" />
      </div>

      <div class="card p-5">
        <div class="mb-4">
          <h2 class="text-sm font-bold text-slate-900">Trafik per VLAN / Role</h2>
          <p class="text-xs text-slate-500">Distribusi total GB upload & download</p>
        </div>
        <VlanTrafficChart :vlans="vlans" :height="280" />
      </div>
    </div>

    <!-- Top Users & Active Sessions -->
    <div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <div class="card overflow-hidden">
        <div class="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Top Pengguna Bandwidth</h2>
            <p class="text-xs text-slate-500">Klik nama user untuk melihat detail & log DNS</p>
          </div>
          <NuxtLink to="/users" class="text-xs font-semibold text-indigo-600 hover:underline">Lihat semua</NuxtLink>
        </div>
        <div class="overflow-x-auto">
          <table class="min-w-full divide-y divide-slate-100 text-sm">
            <thead class="bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500">
              <tr>
                <th class="px-4 py-2.5">User</th>
                <th class="px-4 py-2.5">VLAN</th>
                <th class="px-4 py-2.5 text-right">Upload</th>
                <th class="px-4 py-2.5 text-right">Download</th>
                <th class="px-4 py-2.5 text-right">DNS</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="u in topUsers" :key="u.id" class="hover:bg-slate-50">
                <td class="px-4 py-2.5">
                  <NuxtLink :to="`/users/${u.id}`" class="group flex items-center gap-2">
                    <span class="h-2 w-2 rounded-full" :class="u.online ? 'bg-emerald-500' : 'bg-slate-300'" />
                    <div>
                      <p class="font-medium text-slate-900 group-hover:text-indigo-600">{{ u.fullName }}</p>
                      <p class="font-mono-num text-[11px] text-slate-400">{{ u.email }}</p>
                    </div>
                  </NuxtLink>
                </td>
                <td class="px-4 py-2.5">
                  <VlanBadge :vlan-id="u.vlanId" :color="u.roleColor" />
                </td>
                <td class="px-4 py-2.5 text-right font-mono-num text-xs text-sky-700">{{ formatBytes(u.uploadBytes) }}</td>
                <td class="px-4 py-2.5 text-right font-mono-num text-xs text-emerald-700">{{ formatBytes(u.downloadBytes) }}</td>
                <td class="px-4 py-2.5 text-right font-mono-num text-xs text-slate-600">
                  {{ u.dnsQueries }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card overflow-hidden">
        <div class="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Sesi Aktif Real-Time</h2>
            <p class="text-xs text-slate-500">Terhubung melalui MikroTik RB3011</p>
          </div>
          <NuxtLink to="/sessions" class="text-xs font-semibold text-indigo-600 hover:underline">Kelola sesi</NuxtLink>
        </div>
        <div class="overflow-x-auto">
          <table class="min-w-full divide-y divide-slate-100 text-sm">
            <thead class="bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500">
              <tr>
                <th class="px-4 py-2.5">User / IP</th>
                <th class="px-4 py-2.5">VLAN</th>
                <th class="px-4 py-2.5 text-right">Speed Up / Down</th>
                <th class="px-4 py-2.5 text-right">Durasi</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="s in sessions.slice(0, 7)" :key="s.id" class="hover:bg-slate-50">
                <td class="px-4 py-2.5">
                  <NuxtLink v-if="s.userId" :to="`/users/${s.userId}`" class="font-medium text-slate-900 hover:text-indigo-600">
                    {{ s.fullName }}
                  </NuxtLink>
                  <span v-else class="font-medium text-slate-900">{{ s.username }}</span>
                  <p class="font-mono-num text-[11px] text-slate-400">{{ s.framedIp }} • {{ s.nasPort }}</p>
                </td>
                <td class="px-4 py-2.5">
                  <VlanBadge :vlan-id="s.vlanId" :color="s.roleColor" />
                </td>
                <td class="px-4 py-2.5 text-right font-mono-num text-xs">
                  <span class="text-sky-600">↑ {{ formatBps(s.uploadBps) }}</span>
                  <span class="mx-1 text-slate-300">/</span>
                  <span class="text-emerald-600">↓ {{ formatBps(s.downloadBps) }}</span>
                </td>
                <td class="px-4 py-2.5 text-right font-mono-num text-xs text-slate-600">
                  {{ formatDuration(s.durationSec) }}
                </td>
              </tr>
              <tr v-if="sessions.length === 0">
                <td colspan="4" class="px-4 py-8 text-center text-xs text-slate-400">
                  Tidak ada sesi aktif saat ini.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Recent DNS Activity & Top Domains -->
    <div class="grid grid-cols-1 gap-6 xl:grid-cols-3">
      <div class="card overflow-hidden xl:col-span-2">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 class="text-sm font-bold text-slate-900">Aktivitas Akses Website / Domain Terbaru (AdGuard Home)</h2>
            <p class="text-xs text-slate-500">
              Domain yang diakses oleh user terdaftar
              <span v-if="overview?.lastDnsSyncAt"> • Sync terakhir: {{ formatDateTime(overview.lastDnsSyncAt) }}</span>
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button class="btn-secondary px-2.5 py-1 text-xs" :disabled="syncingDns" @click="syncDnsNow">
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingDns }" />
              {{ syncingDns ? 'Sinkron...' : 'Sync AdGuard' }}
            </button>
            <NuxtLink to="/logs" class="text-xs font-semibold text-indigo-600 hover:underline">Lihat semua log</NuxtLink>
          </div>
        </div>
        <div v-if="syncMsg" class="border-b border-slate-100 bg-indigo-50/70 px-5 py-2 text-xs text-indigo-800">
          {{ syncMsg }}
        </div>
        <div class="overflow-x-auto">
          <table class="min-w-full divide-y divide-slate-100 text-xs">
            <thead class="bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500">
              <tr>
                <th class="px-4 py-2.5">Waktu</th>
                <th class="px-4 py-2.5">User / IP Client</th>
                <th class="px-4 py-2.5">VLAN</th>
                <th class="px-4 py-2.5">Domain</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="l in recentDns" :key="l.id" class="hover:bg-slate-50">
                <td class="whitespace-nowrap px-4 py-2 font-mono-num text-slate-500">{{ formatDateTime(l.queried_at) }}</td>
                <td class="px-4 py-2">
                  <NuxtLink :to="`/users/${l.user_id}`" class="font-semibold text-slate-900 hover:text-indigo-600">
                    {{ l.full_name || l.username }}
                  </NuxtLink>
                  <p class="font-mono-num text-[11px] text-slate-400">{{ l.client_ip }}</p>
                </td>
                <td class="px-4 py-2">
                  <VlanBadge v-if="l.vlan_id" :vlan-id="l.vlan_id" :color="l.role_color" />
                  <span v-else class="text-slate-400">-</span>
                </td>
                <td class="px-4 py-2 font-mono-num font-medium text-slate-900">{{ l.domain }}</td>
              </tr>
              <tr v-if="recentDns.length === 0">
                <td colspan="4" class="px-4 py-8 text-center text-xs text-slate-400">
                  Belum ada data akses DNS user dari AdGuard Home. Klik <strong>Sync AdGuard</strong> atau periksa pengaturan DNS/RB3011.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card p-5">
        <h3 class="mb-2.5 text-sm font-bold text-slate-900">Top Domain Diakses</h3>
        <div v-if="dnsSummary?.topAllowed?.length" class="space-y-1.5">
          <div
            v-for="d in dnsSummary.topAllowed.slice(0, 10)"
            :key="`a-${d.domain}`"
            class="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-xs"
          >
            <span class="truncate font-mono-num text-slate-800">{{ d.domain }}</span>
            <span class="ml-2 shrink-0 font-mono-num font-bold text-emerald-700">{{ d.hits }}</span>
          </div>
        </div>
        <p v-else class="text-xs text-slate-400">Belum ada domain diakses user pada rentang ini.</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowDownCircle, ArrowUpCircle, Globe, RefreshCw, Users } from 'lucide-vue-next'

const { request } = useApi()
const { formatBytes, formatBps, formatDateTime, formatDuration } = useFormat()

const rangeOptions = [
  { value: '1h', label: '1 Jam' },
  { value: '24h', label: '24 Jam' },
  { value: '7d', label: '7 Hari' },
  { value: '30d', label: '30 Hari' },
]

const range = ref('24h')
const loading = ref(false)
const syncingDns = ref(false)
const syncMsg = ref('')
const overview = ref<any>(null)
const series = ref<any[]>([])
const vlans = ref<any[]>([])
const topUsers = ref<any[]>([])
const sessions = ref<any[]>([])
const recentDns = ref<any[]>([])
const dnsSummary = ref<any>(null)

async function loadAll() {
  loading.value = true
  try {
    const [ov, bw, vl, tu, ss, dnsRes, dnsSum] = await Promise.all([
      request('/api/dashboard/overview', { query: { range: range.value } }),
      request('/api/dashboard/bandwidth-series', { query: { range: range.value } }),
      request('/api/dashboard/vlan-traffic', { query: { range: range.value } }),
      request('/api/dashboard/top-users', { query: { range: range.value, limit: 7 } }),
      request('/api/dashboard/active-sessions'),
      request('/api/logs/dns', { query: { limit: 15 } }),
      request('/api/logs/dns/summary', { query: { range: range.value } }),
    ])
    overview.value = ov
    series.value = bw.series || []
    vlans.value = vl.vlans || []
    topUsers.value = tu.users || []
    sessions.value = ss.sessions || []
    recentDns.value = dnsRes.logs || []
    dnsSummary.value = dnsSum
  } finally {
    loading.value = false
  }
}

async function syncDnsNow() {
  syncingDns.value = true
  syncMsg.value = ''
  try {
    const res = await request('/api/logs/dns/sync', { method: 'POST' })
    syncMsg.value = res.message
    await loadAll()
  } catch (err: any) {
    syncMsg.value = err.message
  } finally {
    syncingDns.value = false
  }
}

function setRange(val: string) {
  range.value = val
  loadAll()
}

let pollTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  loadAll()
  pollTimer = setInterval(loadAll, 30_000)
})
onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
})
</script>
