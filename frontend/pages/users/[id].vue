<template>
  <div class="space-y-6">
    <!-- Header Back & User Summary -->
    <div class="card p-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex items-start gap-4">
          <NuxtLink to="/users" class="mt-1 rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50">
            <ArrowLeft class="h-4 w-4" />
          </NuxtLink>
          <div v-if="user">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-xl font-bold text-slate-900">{{ user.fullName }}</h2>
              <VlanBadge :label="user.roleName" :vlan-id="user.vlanId" :color="user.roleColor" />
              <span
                :class="[
                  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold',
                  user.online ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600',
                ]"
              >
                <span class="h-1.5 w-1.5 rounded-full" :class="user.online ? 'bg-emerald-500' : 'bg-slate-400'" />
                {{ user.online ? 'Online' : 'Offline' }}
              </span>
              <span v-if="user.status === 'suspended'" class="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-700">
                Suspended
              </span>
            </div>
            <p class="mt-1 font-mono-num text-xs text-slate-500">
              {{ user.email }} • {{ user.department || 'Tanpa Departemen' }} • IP: {{ user.lastIp || '-' }}
              <span v-if="user.lastMac"> • MAC: {{ user.lastMac }}</span>
              <span v-if="user.rateLimitUp"> • Limit: {{ user.rateLimitUp }}/{{ user.rateLimitDown }}</span>
            </p>
          </div>
        </div>

        <div v-if="user" class="flex flex-wrap items-center gap-2">
          <select v-model="range" class="input-field w-32" @change="loadDetail">
            <option value="24h">24 Jam</option>
            <option value="7d">7 Hari</option>
            <option value="30d">30 Hari</option>
          </select>
          <button class="btn-secondary text-xs" @click="showReset = true">
            <KeyRound class="h-3.5 w-3.5" />
            Reset Password
          </button>
          <button v-if="user.online || user.status === 'active'" class="btn-secondary text-xs text-amber-700" @click="disconnectNow">
            <WifiOff class="h-3.5 w-3.5" />
            {{ user.online ? 'Putus & Blokir' : 'Putus Sesi Router' }}
          </button>
          <button
            :class="user.status === 'active' ? 'btn-danger text-xs' : 'btn-primary text-xs'"
            @click="toggleSuspend"
          >
            {{ user.status === 'active' ? 'Suspend Akun' : 'Aktifkan Akun' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="user && summary" class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard
        title="Total Download"
        :value="formatBytes(summary.downloadBytes)"
        :subtitle="`All-time: ${formatBytes(summary.allTimeDownloadBytes)}`"
        tone="emerald"
      >
        <template #icon><ArrowDownCircle class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Total Upload"
        :value="formatBytes(summary.uploadBytes)"
        :subtitle="`All-time: ${formatBytes(summary.allTimeUploadBytes)}`"
        tone="sky"
      >
        <template #icon><ArrowUpCircle class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Bandwidth Saat Ini"
        :value="formatBps(summary.currentDownloadBps)"
        :subtitle="`Upload: ${formatBps(summary.currentUploadBps)}`"
        tone="indigo"
      >
        <template #icon><Activity class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Akses DNS / Diblokir"
        :value="`${summary.totalDnsQueries} / ${summary.blockedDnsQueries}`"
        :subtitle="`${summary.sessionCount} sesi pada rentang terpilih`"
        tone="rose"
      >
        <template #icon><Globe class="h-5 w-5" /></template>
      </StatCard>
    </div>

    <!-- Bandwidth Chart -->
    <div class="card p-5">
      <h3 class="mb-4 text-sm font-bold text-slate-900">Grafik Bandwidth Upload & Download User</h3>
      <BandwidthChart :series="bandwidthSeries" :height="270" />
    </div>

    <!-- Top Domains -->
    <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <div class="card p-5">
        <h3 class="mb-3 text-sm font-bold text-slate-900">Top Domain Diakses (Diizinkan)</h3>
        <div v-if="topDomains.length > 0" class="space-y-2">
          <div v-for="d in topDomains" :key="d.domain" class="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
            <span class="truncate font-mono-num font-medium text-slate-800">{{ d.domain }}</span>
            <span class="ml-3 shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 font-mono-num font-semibold text-emerald-700">
              {{ d.hits }}x
            </span>
          </div>
        </div>
        <p v-else class="py-6 text-center text-xs text-slate-400">Belum ada log domain untuk user ini.</p>
      </div>

      <div class="card p-5">
        <h3 class="mb-3 text-sm font-bold text-slate-900">Top Domain Diblokir (AdGuard Home)</h3>
        <div v-if="topBlocked.length > 0" class="space-y-2">
          <div v-for="d in topBlocked" :key="d.domain" class="flex items-center justify-between rounded-lg bg-rose-50/70 px-3 py-2 text-xs">
            <div class="min-w-0">
              <p class="truncate font-mono-num font-medium text-rose-900">{{ d.domain }}</p>
              <p v-if="d.rule" class="truncate font-mono-num text-[10px] text-rose-600">{{ d.rule }}</p>
            </div>
            <span class="ml-3 shrink-0 rounded-full bg-rose-100 px-2 py-0.5 font-mono-num font-semibold text-rose-700">
              {{ d.hits }}x
            </span>
          </div>
        </div>
        <p v-else class="py-6 text-center text-xs text-slate-400">Tidak ada domain terblokir pada rentang ini.</p>
      </div>
    </div>

    <!-- Tabs: Log DNS & Sesi RADIUS -->
    <div class="card overflow-hidden">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
        <div class="flex gap-2">
          <button
            :class="[
              'rounded-lg px-3 py-1.5 text-xs font-semibold transition',
              activeTab === 'dns' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100',
            ]"
            @click="activeTab = 'dns'"
          >
            Log Akses Website / DNS ({{ recentDns.length }})
          </button>
          <button
            :class="[
              'rounded-lg px-3 py-1.5 text-xs font-semibold transition',
              activeTab === 'sessions' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100',
            ]"
            @click="activeTab = 'sessions'"
          >
            Riwayat Sesi RADIUS ({{ sessions.length }})
          </button>
        </div>

        <div v-if="activeTab === 'dns'" class="flex items-center gap-2">
          <button class="btn-secondary px-3 py-1 text-xs" :disabled="syncingDns" @click="syncAdguardNow">
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncingDns }" />
            {{ syncingDns ? 'Sinkron...' : 'Sync AdGuard' }}
          </button>
          <select v-model="dnsStatusFilter" class="input-field w-32 py-1 text-xs">
            <option value="">Semua Status</option>
            <option value="allowed">Allowed</option>
            <option value="blocked">Blocked</option>
          </select>
          <button class="btn-secondary px-3 py-1 text-xs" @click="exportUserDnsCsv">
            <Download class="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div v-if="activeTab === 'dns'" class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-100 text-xs">
          <thead class="bg-slate-50 text-left font-semibold uppercase text-slate-500">
            <tr>
              <th class="px-4 py-2.5">Waktu</th>
              <th class="px-4 py-2.5">Domain</th>
              <th class="px-4 py-2.5">Tipe</th>
              <th class="px-4 py-2.5">IP Client</th>
              <th class="px-4 py-2.5">Status</th>
              <th class="px-4 py-2.5">Rule / Alasan</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="l in filteredDns" :key="l.id" class="hover:bg-slate-50">
              <td class="whitespace-nowrap px-4 py-2 font-mono-num text-slate-500">{{ formatDateTime(l.queried_at) }}</td>
              <td class="px-4 py-2 font-mono-num font-medium text-slate-900">{{ l.domain }}</td>
              <td class="px-4 py-2 font-mono-num text-slate-500">{{ l.query_type }}</td>
              <td class="px-4 py-2 font-mono-num text-slate-500">{{ l.client_ip }}</td>
              <td class="px-4 py-2">
                <span
                  :class="[
                    'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase',
                    l.status === 'blocked' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700',
                  ]"
                >
                  {{ l.status }}
                </span>
              </td>
              <td class="px-4 py-2 font-mono-num text-slate-400">{{ l.rule || l.reason || '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-100 text-xs">
          <thead class="bg-slate-50 text-left font-semibold uppercase text-slate-500">
            <tr>
              <th class="px-4 py-2.5">Mulai</th>
              <th class="px-4 py-2.5">Selesai</th>
              <th class="px-4 py-2.5">IP / MAC</th>
              <th class="px-4 py-2.5">Durasi</th>
              <th class="px-4 py-2.5 text-right">Upload</th>
              <th class="px-4 py-2.5 text-right">Download</th>
              <th class="px-4 py-2.5">Status / Penyebab</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="s in sessions" :key="s.radacctid" class="hover:bg-slate-50">
              <td class="whitespace-nowrap px-4 py-2 font-mono-num text-slate-600">{{ formatDateTime(s.acctstarttime) }}</td>
              <td class="whitespace-nowrap px-4 py-2 font-mono-num text-slate-600">
                {{ s.acctstoptime ? formatDateTime(s.acctstoptime) : 'Aktif' }}
              </td>
              <td class="px-4 py-2 font-mono-num text-slate-500">
                {{ s.framedipaddress || '-' }} / {{ s.callingstationid || '-' }}
              </td>
              <td class="px-4 py-2 font-mono-num text-slate-600">{{ formatDuration(s.acctsessiontime) }}</td>
              <td class="px-4 py-2 text-right font-mono-num text-sky-700">{{ formatBytes(s.acctinputoctets) }}</td>
              <td class="px-4 py-2 text-right font-mono-num text-emerald-700">{{ formatBytes(s.acctoutputoctets) }}</td>
              <td class="px-4 py-2 text-slate-500">{{ s.acctstoptime ? (s.acctterminatecause || 'Closed') : 'Online' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <SingleResetModal
      :open="showReset"
      :user="user"
      @close="showReset = false"
      @reset-done="loadDetail"
    />

    <DisconnectModal
      :open="showDisconnect"
      :target="disconnectTarget"
      @close="showDisconnect = false"
      @done="loadDetail"
    />
  </div>
</template>

<script setup lang="ts">
import {
  Activity,
  ArrowDownCircle,
  ArrowLeft,
  ArrowUpCircle,
  Download,
  Globe,
  KeyRound,
  RefreshCw,
  WifiOff,
} from 'lucide-vue-next'

const route = useRoute()
const { request, downloadFile } = useApi()
const { formatBytes, formatBps, formatDateTime, formatDuration } = useFormat()

const userId = computed(() => Number(route.params.id))
const range = ref('24h')
const user = ref<any>(null)
const summary = ref<any>(null)
const bandwidthSeries = ref<any[]>([])
const sessions = ref<any[]>([])
const recentDns = ref<any[]>([])
const topDomains = ref<any[]>([])
const topBlocked = ref<any[]>([])
const activeTab = ref<'dns' | 'sessions'>('dns')
const dnsStatusFilter = ref('')
const showReset = ref(false)
const showDisconnect = ref(false)
const syncingDns = ref(false)

const disconnectTarget = computed(() => {
  if (!user.value) return null
  return {
    userId: user.value.id,
    fullName: user.value.fullName,
    username: user.value.email,
    framedIp: user.value.lastIp || '-',
    macAddress: user.value.lastMac || '-',
    nasPort: sessions.value[0]?.nasportid || '-',
  }
})

const filteredDns = computed(() => {
  if (!dnsStatusFilter.value) return recentDns.value
  return recentDns.value.filter((d) => d.status === dnsStatusFilter.value)
})

async function loadDetail() {
  const res = await request(`/api/users/${userId.value}/detail`, { query: { range: range.value } })
  user.value = res.user
  summary.value = res.summary
  bandwidthSeries.value = res.bandwidthSeries || []
  sessions.value = res.sessions || []
  recentDns.value = res.recentDns || []
  topDomains.value = res.topDomains || []
  topBlocked.value = res.topBlocked || []
}

async function syncAdguardNow() {
  syncingDns.value = true
  try {
    await request('/api/logs/dns/sync', { method: 'POST' })
    await loadDetail()
  } catch (err: any) {
    alert(err.message)
  } finally {
    syncingDns.value = false
  }
}

async function toggleSuspend() {
  if (!user.value) return
  const nextStatus = user.value.status === 'active' ? 'suspended' : 'active'
  if (!confirm(`Ubah status "${user.value.email}" menjadi ${nextStatus}?`)) return
  await request(`/api/users/${user.value.id}`, {
    method: 'PUT',
    body: { status: nextStatus, disconnect_on_change: true },
  })
  await loadDetail()
}

function disconnectNow() {
  if (!user.value) return
  showDisconnect.value = true
}

async function exportUserDnsCsv() {
  await downloadFile(
    '/api/logs/dns',
    { userId: userId.value, status: dnsStatusFilter.value, format: 'csv' },
    `dns-log-user-${userId.value}.csv`,
  )
}

onMounted(loadDetail)
</script>
