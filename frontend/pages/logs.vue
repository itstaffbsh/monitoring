<template>
  <div class="space-y-5">
    <!-- Top Summary -->
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <StatCard title="Total Query DNS (24 Jam)" :value="summary?.totalQueries ?? 0" tone="indigo">
        <template #icon><Globe class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Query Diblokir AdGuard"
        :value="summary?.blockedQueries ?? 0"
        :subtitle="`${summary?.blockedPercent ?? 0}% dari total traffic DNS`"
        tone="rose"
      >
        <template #icon><ShieldAlert class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Top Domain Diakses"
        :value="summary?.topAllowed?.[0]?.domain || '-'"
        :subtitle="`${summary?.topAllowed?.[0]?.hits ?? 0} request`"
        tone="emerald"
      >
        <template #icon><TrendingUp class="h-5 w-5" /></template>
      </StatCard>
    </div>

    <!-- Filter Bar -->
    <div class="card flex flex-wrap items-center justify-between gap-3 p-4">
      <div class="flex flex-1 flex-wrap items-center gap-2">
        <input
          v-model="filterDomain"
          type="text"
          class="input-field max-w-xs"
          placeholder="Cari domain, email user, atau IP..."
          @keyup.enter="loadLogs(1)"
        />
        <select v-model="filterUserId" class="input-field w-48" @change="loadLogs(1)">
          <option value="">Semua User</option>
          <option v-for="u in userOptions" :key="u.id" :value="String(u.id)">
            {{ u.fullName }}
          </option>
        </select>
        <select v-model="filterRoleId" class="input-field w-44" @change="loadLogs(1)">
          <option value="">Semua VLAN</option>
          <option v-for="r in roles" :key="r.id" :value="String(r.id)">
            {{ r.name }} (VLAN {{ r.vlan_id }})
          </option>
        </select>
        <select v-model="filterStatus" class="input-field w-36" @change="loadLogs(1)">
          <option value="">Semua Status</option>
          <option value="allowed">Allowed</option>
          <option value="blocked">Blocked</option>
        </select>
        <button class="btn-secondary" @click="loadLogs(1)">Filter</button>
      </div>

      <div class="flex gap-2">
        <button class="btn-secondary text-xs" :disabled="syncing" @click="syncNow">
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': syncing }" />
          {{ syncing ? 'Sinkron...' : 'Sync AdGuard' }}
        </button>
        <button class="btn-primary text-xs" @click="exportCsv">
          <Download class="h-3.5 w-3.5" />
          Export CSV
        </button>
      </div>
    </div>

    <div
      v-if="summary?.syncState?.lastError"
      class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800"
    >
      <span><strong>Error sinkronisasi AdGuard:</strong> {{ summary.syncState.lastError }}</span>
      <NuxtLink to="/settings" class="font-semibold underline hover:text-rose-950">Pengaturan AdGuard</NuxtLink>
    </div>

    <div
      v-if="summary && summary.unmappedQueries > 0"
      class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900"
    >
      <span>
        <strong>{{ summary.unmappedQueries }} query DNS belum terpetakan ke user.</strong>
        Aktifkan sinkronisasi DHCP/ARP MikroTik (untuk LAN 802.1X) atau gunakan chain <code class="font-mono-num">pre-hotspot</code> di RB3011.
      </span>
      <NuxtLink to="/settings" class="font-semibold underline hover:text-amber-950">Buka Pengaturan</NuxtLink>
    </div>

    <p v-if="syncMessage" class="rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-800">
      {{ syncMessage }}
    </p>

    <!-- Table -->
    <div class="card overflow-hidden">
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-200 text-xs">
          <thead class="bg-slate-50 text-left font-semibold uppercase text-slate-500">
            <tr>
              <th class="px-4 py-3">Waktu</th>
              <th class="px-4 py-3">User / IP Client</th>
              <th class="px-4 py-3">VLAN</th>
              <th class="px-4 py-3">Domain Diakses</th>
              <th class="px-4 py-3">Tipe</th>
              <th class="px-4 py-3">Status</th>
              <th class="px-4 py-3">Rule / Alasan</th>
              <th class="px-4 py-3 text-right">Latency</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="l in logs" :key="l.id" class="hover:bg-slate-50">
              <td class="whitespace-nowrap px-4 py-2.5 font-mono-num text-slate-500">{{ formatDateTime(l.queried_at) }}</td>
              <td class="px-4 py-2.5">
                <NuxtLink v-if="l.user_id" :to="`/users/${l.user_id}`" class="font-semibold text-slate-900 hover:text-indigo-600">
                  {{ l.full_name || l.username }}
                </NuxtLink>
                <span v-else class="text-slate-400">Tidak terpetakan</span>
                <p class="font-mono-num text-[11px] text-slate-400">{{ l.client_ip }}</p>
              </td>
              <td class="px-4 py-2.5">
                <VlanBadge v-if="l.vlan_id" :vlan-id="l.vlan_id" :color="l.role_color" />
                <span v-else class="text-slate-400">-</span>
              </td>
              <td class="px-4 py-2.5 font-mono-num font-medium text-slate-900">{{ l.domain }}</td>
              <td class="px-4 py-2.5 font-mono-num text-slate-500">{{ l.query_type }}</td>
              <td class="px-4 py-2.5">
                <span
                  :class="[
                    'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase',
                    l.status === 'blocked' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700',
                  ]"
                >
                  {{ l.status }}
                </span>
              </td>
              <td class="px-4 py-2.5 font-mono-num text-slate-400">{{ l.rule || l.reason || '-' }}</td>
              <td class="px-4 py-2.5 text-right font-mono-num text-slate-500">{{ Number(l.elapsed_ms || 0).toFixed(1) }} ms</td>
            </tr>
            <tr v-if="!loading && logs.length === 0">
              <td colspan="8" class="px-4 py-10 text-center text-sm text-slate-400">
                Belum ada log DNS yang cocok.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
        <span>Total {{ total }} entri • Halaman {{ page }} / {{ totalPages }}</span>
        <div class="flex gap-2">
          <button class="btn-secondary px-3 py-1 text-xs" :disabled="page <= 1" @click="loadLogs(page - 1)">Sebelumnya</button>
          <button class="btn-secondary px-3 py-1 text-xs" :disabled="page >= totalPages" @click="loadLogs(page + 1)">Berikutnya</button>
        </div>
      </div>
    </div>

    <!-- Top Domains & Top Blocked Panels -->
    <div v-if="summary" class="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <div class="card p-5">
        <h3 class="mb-3 text-sm font-bold text-slate-900">Top 10 Domain Diizinkan</h3>
        <div class="space-y-2">
          <div v-for="d in summary.topAllowed" :key="d.domain" class="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
            <span class="font-mono-num text-slate-800">{{ d.domain }}</span>
            <span class="font-mono-num font-bold text-emerald-700">{{ d.hits }}</span>
          </div>
        </div>
      </div>

      <div class="card p-5">
        <h3 class="mb-3 text-sm font-bold text-slate-900">Top 10 Domain Diblokir</h3>
        <div class="space-y-2">
          <div v-for="d in summary.topBlocked" :key="d.domain" class="flex items-center justify-between rounded-lg bg-rose-50/70 px-3 py-2 text-xs">
            <span class="font-mono-num text-rose-900">{{ d.domain }}</span>
            <span class="font-mono-num font-bold text-rose-700">{{ d.hits }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Download, Globe, RefreshCw, ShieldAlert, TrendingUp } from 'lucide-vue-next'

const { request, downloadFile } = useApi()
const { formatDateTime } = useFormat()

const logs = ref<any[]>([])
const summary = ref<any>(null)
const roles = ref<any[]>([])
const userOptions = ref<any[]>([])
const loading = ref(false)
const syncing = ref(false)
const syncMessage = ref('')

const filterDomain = ref('')
const filterUserId = ref('')
const filterRoleId = ref('')
const filterStatus = ref('')
const page = ref(1)
const total = ref(0)
const totalPages = ref(1)

async function loadOptions() {
  const [r, u] = await Promise.all([
    request('/api/roles'),
    request('/api/users', { query: { limit: 200 } }),
  ])
  roles.value = r.roles || []
  userOptions.value = u.users || []
}

async function loadLogs(targetPage = 1) {
  loading.value = true
  page.value = targetPage
  try {
    const [res, sum] = await Promise.all([
      request('/api/logs/dns', {
        query: {
          domain: filterDomain.value,
          userId: filterUserId.value,
          roleId: filterRoleId.value,
          status: filterStatus.value,
          page: targetPage,
          limit: 40,
        },
      }),
      request('/api/logs/dns/summary', {
        query: {
          userId: filterUserId.value,
          roleId: filterRoleId.value,
          range: '24h',
        },
      }),
    ])
    logs.value = res.logs || []
    total.value = res.total || 0
    totalPages.value = res.totalPages || 1
    summary.value = sum
  } finally {
    loading.value = false
  }
}

async function syncNow() {
  syncing.value = true
  syncMessage.value = ''
  try {
    const res = await request('/api/logs/dns/sync', { method: 'POST' })
    syncMessage.value = res.message
    await loadLogs(1)
  } catch (err: any) {
    syncMessage.value = err.message
  } finally {
    syncing.value = false
  }
}

async function exportCsv() {
  await downloadFile(
    '/api/logs/dns',
    {
      domain: filterDomain.value,
      userId: filterUserId.value,
      roleId: filterRoleId.value,
      status: filterStatus.value,
      format: 'csv',
    },
    `netmonitor-dns-logs-${new Date().toISOString().slice(0, 10)}.csv`,
  )
}

onMounted(async () => {
  await loadOptions()
  await loadLogs(1)
})
</script>
