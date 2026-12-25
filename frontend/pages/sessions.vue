<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="text-sm text-slate-600">
        Menampilkan <strong class="font-mono-num text-slate-900">{{ sessions.length }}</strong> sesi aktif dari tabel FreeRADIUS
        <code class="font-mono-num">radacct</code>.
      </div>
      <div class="flex gap-2">
        <button class="btn-secondary text-xs" :disabled="loading" @click="loadSessions">
          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loading }" />
          Refresh Live
        </button>
      </div>
    </div>

    <div class="card overflow-hidden">
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-200 text-sm">
          <thead class="bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500">
            <tr>
              <th class="px-4 py-3">User / Email</th>
              <th class="px-4 py-3">Role / VLAN</th>
              <th class="px-4 py-3">IP &amp; MAC Address</th>
              <th class="px-4 py-3">Port NAS</th>
              <th class="px-4 py-3 text-right">Speed Up / Down</th>
              <th class="px-4 py-3 text-right">Total Up / Down</th>
              <th class="px-4 py-3 text-right">Durasi</th>
              <th class="px-4 py-3 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="s in sessions" :key="s.id" class="hover:bg-slate-50">
              <td class="px-4 py-3">
                <NuxtLink v-if="s.userId" :to="`/users/${s.userId}`" class="font-semibold text-slate-900 hover:text-indigo-600">
                  {{ s.fullName }}
                </NuxtLink>
                <span v-else class="font-semibold text-slate-900">{{ s.username }}</span>
                <p class="font-mono-num text-[11px] text-slate-400">{{ s.username }}</p>
              </td>
              <td class="px-4 py-3">
                <VlanBadge :label="s.roleName" :vlan-id="s.vlanId" :color="s.roleColor" />
              </td>
              <td class="px-4 py-3 font-mono-num text-xs text-slate-600">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span>{{ s.framedIp }}</span>
                  <span
                    v-if="s.ipSource === 'dhcp'"
                    class="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700"
                    title="IP dipetakan dari DHCP/ARP MikroTik berdasarkan MAC"
                  >
                    DHCP
                  </span>
                  <span
                    v-else-if="s.framedIp === '-'"
                    class="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700"
                    title="Aktifkan MikroTik REST API atau DHCP lease-script di Pengaturan"
                  >
                    IP belum terpetakan
                  </span>
                </div>
                <p class="text-[11px] text-slate-400">{{ s.macAddress }}</p>
              </td>
              <td class="px-4 py-3 font-mono-num text-xs text-slate-500">
                <p>{{ s.nasPort }}</p>
                <p class="text-[10px] text-slate-400">{{ s.nasIp }}</p>
              </td>
              <td class="px-4 py-3 text-right font-mono-num text-xs">
                <p class="text-sky-600">↑ {{ formatBps(s.uploadBps) }}</p>
                <p class="text-emerald-600">↓ {{ formatBps(s.downloadBps) }}</p>
              </td>
              <td class="px-4 py-3 text-right font-mono-num text-xs">
                <p class="text-sky-700">↑ {{ formatBytes(s.uploadBytes) }}</p>
                <p class="text-emerald-700">↓ {{ formatBytes(s.downloadBytes) }}</p>
              </td>
              <td class="px-4 py-3 text-right font-mono-num text-xs text-slate-600">
                {{ formatDuration(s.durationSec) }}
              </td>
              <td class="px-4 py-3 text-right">
                <button
                  v-if="s.userId"
                  class="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                  @click="disconnect(s)"
                >
                  <WifiOff class="h-3.5 w-3.5" />
                  Putus
                </button>
              </td>
            </tr>
            <tr v-if="!loading && sessions.length === 0">
              <td colspan="8" class="px-4 py-10 text-center text-sm text-slate-400">
                Tidak ada sesi aktif yang tercatat.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <DisconnectModal
      :open="showDisconnect"
      :target="disconnectTarget"
      @close="showDisconnect = false"
      @done="loadSessions"
    />
  </div>
</template>

<script setup lang="ts">
import { RefreshCw, WifiOff } from 'lucide-vue-next'

const { request } = useApi()
const { formatBytes, formatBps, formatDuration } = useFormat()

const sessions = ref<any[]>([])
const loading = ref(false)
const showDisconnect = ref(false)
const disconnectTarget = ref<any>(null)

async function loadSessions() {
  loading.value = true
  try {
    const res = await request('/api/dashboard/active-sessions')
    sessions.value = res.sessions || []
  } finally {
    loading.value = false
  }
}

function disconnect(s: any) {
  disconnectTarget.value = {
    userId: s.userId,
    fullName: s.fullName,
    username: s.username,
    framedIp: s.framedIp,
    macAddress: s.macAddress,
    nasPort: s.nasPort,
  }
  showDisconnect.value = true
}

let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  loadSessions()
  timer = setInterval(loadSessions, 15_000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>
