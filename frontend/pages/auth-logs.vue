<template>
  <div class="space-y-5">
    <div class="flex gap-2">
      <button
        :class="['rounded-lg px-4 py-2 text-xs font-semibold transition', tab === 'auth' ? 'bg-indigo-600 text-white' : 'border border-slate-200 bg-white text-slate-600']"
        @click="tab = 'auth'"
      >
        Log Autentikasi FreeRADIUS (radpostauth)
      </button>
      <button
        :class="['rounded-lg px-4 py-2 text-xs font-semibold transition', tab === 'reset' ? 'bg-indigo-600 text-white' : 'border border-slate-200 bg-white text-slate-600']"
        @click="tab = 'reset'"
      >
        Audit Reset Password (Single &amp; Bulk)
      </button>
    </div>

    <div v-if="tab === 'auth'" class="card overflow-hidden">
      <div class="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
        <input v-model="searchUser" type="text" class="input-field max-w-xs" placeholder="Filter email username..." @keyup.enter="loadAuth" />
        <select v-model="replyFilter" class="input-field w-44" @change="loadAuth">
          <option value="">Semua Reply</option>
          <option value="Access-Accept">Access-Accept</option>
          <option value="Access-Reject">Access-Reject</option>
        </select>
        <button class="btn-secondary text-xs" @click="loadAuth">Refresh</button>
      </div>
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-100 text-xs">
          <thead class="bg-slate-50 text-left font-semibold uppercase text-slate-500">
            <tr>
              <th class="px-4 py-2.5">Waktu</th>
              <th class="px-4 py-2.5">Username</th>
              <th class="px-4 py-2.5">Status Reply</th>
              <th class="px-4 py-2.5">Called Station</th>
              <th class="px-4 py-2.5">MAC Client</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="l in authLogs" :key="l.id" class="hover:bg-slate-50">
              <td class="whitespace-nowrap px-4 py-2.5 font-mono-num text-slate-500">{{ formatDateTime(l.authdate) }}</td>
              <td class="px-4 py-2.5 font-mono-num font-medium text-slate-900">{{ l.username }}</td>
              <td class="px-4 py-2.5">
                <span
                  :class="[
                    'rounded-full px-2 py-0.5 text-[10px] font-semibold',
                    l.reply === 'Access-Accept' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700',
                  ]"
                >
                  {{ l.reply }}
                </span>
              </td>
              <td class="px-4 py-2.5 font-mono-num text-slate-500">{{ l.calledstationid || '-' }}</td>
              <td class="px-4 py-2.5 font-mono-num text-slate-500">{{ l.callingstationid || '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-else class="card overflow-hidden">
      <div class="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <p class="text-xs text-slate-500">Catatan audit setiap reset password oleh IT (tanpa menyimpan password plaintext).</p>
        <button class="btn-secondary text-xs" @click="loadResetHistory">Refresh</button>
      </div>
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-100 text-xs">
          <thead class="bg-slate-50 text-left font-semibold uppercase text-slate-500">
            <tr>
              <th class="px-4 py-2.5">Waktu</th>
              <th class="px-4 py-2.5">Tipe</th>
              <th class="px-4 py-2.5">Email User</th>
              <th class="px-4 py-2.5">Cakupan / Batch</th>
              <th class="px-4 py-2.5">Admin IT</th>
              <th class="px-4 py-2.5">CoA Disconnect</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="h in resetHistory" :key="h.id" class="hover:bg-slate-50">
              <td class="whitespace-nowrap px-4 py-2.5 font-mono-num text-slate-500">{{ formatDateTime(h.created_at) }}</td>
              <td class="px-4 py-2.5">
                <span
                  :class="[
                    'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase',
                    h.reset_type === 'bulk' ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-700',
                  ]"
                >
                  {{ h.reset_type }}
                </span>
              </td>
              <td class="px-4 py-2.5 font-mono-num font-medium text-slate-900">{{ h.user_email }}</td>
              <td class="px-4 py-2.5 text-slate-600">
                {{ h.scope_label }}
                <span v-if="h.batch_id" class="ml-1 font-mono-num text-[10px] text-slate-400">[{{ h.batch_id.slice(0, 8) }}]</span>
              </td>
              <td class="px-4 py-2.5 font-mono-num text-slate-500">{{ h.reset_by_email }}</td>
              <td class="px-4 py-2.5 text-slate-600">{{ h.coa_disconnected ? 'Ya' : 'Tidak' }}</td>
            </tr>
            <tr v-if="resetHistory.length === 0">
              <td colspan="6" class="px-4 py-8 text-center text-slate-400">Belum ada riwayat reset password.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
const { request } = useApi()
const { formatDateTime } = useFormat()

const tab = ref<'auth' | 'reset'>('auth')
const authLogs = ref<any[]>([])
const resetHistory = ref<any[]>([])
const searchUser = ref('')
const replyFilter = ref('')

async function loadAuth() {
  const res = await request('/api/logs/auth', {
    query: { username: searchUser.value, reply: replyFilter.value, limit: 80 },
  })
  authLogs.value = res.logs || []
}

async function loadResetHistory() {
  const res = await request('/api/users/reset-history', { query: { limit: 100 } })
  resetHistory.value = res.history || []
}

onMounted(async () => {
  await Promise.all([loadAuth(), loadResetHistory()])
})
</script>
