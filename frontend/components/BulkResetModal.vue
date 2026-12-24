<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
    <div class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
      <div class="sticky top-0 flex items-center justify-between border-b border-slate-100 bg-white px-6 py-4">
        <div>
          <h3 class="text-base font-bold text-slate-900">Reset Password Massal (Bulk Reset)</h3>
          <p class="text-xs text-slate-500">Reset semua user sekaligus, per Role/VLAN, atau hanya user yang dipilih.</p>
        </div>
        <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" @click="close">
          <X class="h-5 w-5" />
        </button>
      </div>

      <div v-if="!bulkResult" class="space-y-5 p-6">
        <div>
          <label class="label-text">Target Reset</label>
          <div class="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <button
              type="button"
              :class="scopeBtnClass('all')"
              @click="scope = 'all'"
            >
              <span class="font-semibold">Semua User Aktif</span>
              <span class="block text-[11px] opacity-80">Reset massal seluruh kantor</span>
            </button>
            <button
              type="button"
              :class="scopeBtnClass('role')"
              @click="scope = 'role'"
            >
              <span class="font-semibold">Berdasarkan Role/VLAN</span>
              <span class="block text-[11px] opacity-80">Contoh: hanya Guest / BOD</span>
            </button>
            <button
              type="button"
              :class="scopeBtnClass('selected')"
              :disabled="selectedUserIds.length === 0"
              @click="scope = 'selected'"
            >
              <span class="font-semibold">User Terpilih ({{ selectedUserIds.length }})</span>
              <span class="block text-[11px] opacity-80">Dari checkbox tabel</span>
            </button>
          </div>
        </div>

        <div v-if="scope === 'role'">
          <label class="label-text">Pilih Role / VLAN</label>
          <select v-model.number="roleId" class="input-field">
            <option v-for="r in roles" :key="r.id" :value="r.id">
              {{ r.name }} — VLAN {{ r.vlan_id }} ({{ r.userCount ?? 0 }} user)
            </option>
          </select>
        </div>

        <div>
          <label class="label-text">Mode Password Baru</label>
          <div class="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              :class="[
                'rounded-lg border px-3 py-2.5 text-left text-sm transition',
                passwordMode === 'unique'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ]"
              @click="passwordMode = 'unique'"
            >
              <span class="font-semibold">Acak Unik per User (Disarankan)</span>
              <span class="block text-[11px] opacity-80">Setiap email dapat password kuat berbeda</span>
            </button>
            <button
              type="button"
              :class="[
                'rounded-lg border px-3 py-2.5 text-left text-sm transition',
                passwordMode === 'shared'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ]"
              @click="passwordMode = 'shared'"
            >
              <span class="font-semibold">Satu Password Sama</span>
              <span class="block text-[11px] opacity-80">Misalnya untuk WiFi Tamu / Event</span>
            </button>
          </div>
        </div>

        <div v-if="passwordMode === 'shared'">
          <label class="label-text">Password Bersama</label>
          <input
            v-model="sharedPassword"
            type="text"
            class="input-field font-mono-num"
            placeholder="Minimal 6 karakter..."
          />
        </div>

        <label class="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <input v-model="disconnectActive" type="checkbox" class="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600" />
          <div class="text-xs text-slate-700">
            <p class="font-semibold">Putuskan semua sesi aktif di MikroTik (RADIUS CoA)</p>
            <p class="text-slate-500">Direkomendasikan agar perubahan password langsung berlaku seketika.</p>
          </div>
        </label>

        <div class="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          <strong>Perhatian:</strong> Semua password lama user pada target akan segera ditimpa di tabel FreeRADIUS
          <code class="font-mono-num">radcheck</code>. Pastikan Anda mengunduh CSV kredensial baru setelah proses selesai.
        </div>

        <p v-if="errorMsg" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {{ errorMsg }}
        </p>

        <div class="flex justify-end gap-2 pt-2">
          <button type="button" class="btn-secondary" @click="close">Batal</button>
          <button type="button" class="btn-danger" :disabled="loading" @click="submit">
            <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" />
            {{ loading ? 'Mereset...' : 'Jalankan Reset Massal' }}
          </button>
        </div>
      </div>

      <div v-else class="space-y-4 p-6">
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <div>
            <p class="text-sm font-bold text-emerald-900">
              {{ bulkResult.totalReset }} Password User Berhasil Direset
            </p>
            <p class="text-xs text-emerald-700">
              Target: {{ bulkResult.scopeLabel }} • Batch ID:
              <span class="font-mono-num">{{ bulkResult.batchId.slice(0, 8) }}</span>
              • Sesi diputus: {{ bulkResult.coaSummary.sessionsClosed }}
            </p>
          </div>
          <div class="flex gap-2">
            <button type="button" class="btn-secondary text-xs" @click="copyAll">
              <Copy class="h-3.5 w-3.5" />
              {{ copiedAll ? 'Tersalin!' : 'Copy Semua' }}
            </button>
            <button type="button" class="btn-primary text-xs" @click="downloadCsv">
              <Download class="h-3.5 w-3.5" />
              Download CSV
            </button>
          </div>
        </div>

        <div class="overflow-x-auto rounded-xl border border-slate-200">
          <table class="min-w-full divide-y divide-slate-200 text-sm">
            <thead class="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th class="px-4 py-2.5">Nama</th>
                <th class="px-4 py-2.5">Email</th>
                <th class="px-4 py-2.5">Role / VLAN</th>
                <th class="px-4 py-2.5">Password Baru</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="c in bulkResult.credentials" :key="c.id" class="hover:bg-slate-50">
                <td class="px-4 py-2.5 font-medium text-slate-900">{{ c.fullName }}</td>
                <td class="px-4 py-2.5 font-mono-num text-xs text-slate-600">{{ c.email }}</td>
                <td class="px-4 py-2.5 text-xs text-slate-600">{{ c.roleName }} (VLAN {{ c.vlanId }})</td>
                <td class="px-4 py-2.5">
                  <code class="select-all rounded bg-slate-100 px-2 py-0.5 font-mono-num text-xs font-bold text-slate-900">
                    {{ c.newPassword }}
                  </code>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="flex justify-end">
          <button type="button" class="btn-primary" @click="close">Tutup</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Copy, Download, RefreshCw, X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  roles: Array<{ id: number; name: string; vlan_id: number; userCount?: number }>
  selectedUserIds: number[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'reset-done'): void
}>()

const { request } = useApi()
const { exportCsvRows } = useFormat()

const scope = ref<'all' | 'role' | 'selected'>('all')
const roleId = ref<number>(0)
const passwordMode = ref<'unique' | 'shared'>('unique')
const sharedPassword = ref('')
const disconnectActive = ref(true)
const loading = ref(false)
const errorMsg = ref('')
const copiedAll = ref(false)
const bulkResult = ref<any>(null)

watch(
  () => props.open,
  (val) => {
    if (val) {
      scope.value = props.selectedUserIds.length > 0 ? 'selected' : 'all'
      roleId.value = props.roles[0]?.id || 0
      passwordMode.value = 'unique'
      sharedPassword.value = ''
      disconnectActive.value = true
      errorMsg.value = ''
      copiedAll.value = false
      bulkResult.value = null
    }
  },
)

function scopeBtnClass(target: string) {
  return [
    'rounded-lg border px-3 py-2.5 text-left text-sm transition disabled:cursor-not-allowed disabled:opacity-40',
    scope.value === target
      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
      : 'border-slate-200 text-slate-600 hover:bg-slate-50',
  ]
}

async function submit() {
  errorMsg.value = ''
  loading.value = true
  try {
    const res = await request('/api/users/reset-passwords/bulk', {
      method: 'POST',
      body: {
        scope: scope.value,
        roleId: scope.value === 'role' ? roleId.value : undefined,
        userIds: scope.value === 'selected' ? props.selectedUserIds : undefined,
        passwordMode: passwordMode.value,
        sharedPassword: passwordMode.value === 'shared' ? sharedPassword.value : undefined,
        disconnectActive: disconnectActive.value,
      },
    })
    bulkResult.value = res
    emit('reset-done')
  } catch (err: any) {
    errorMsg.value = err.message
  } finally {
    loading.value = false
  }
}

async function copyAll() {
  if (!bulkResult.value) return
  const text = bulkResult.value.credentials
    .map((c: any) => `${c.fullName}\t${c.email}\tVLAN ${c.vlanId}\t${c.newPassword}`)
    .join('\n')
  await navigator.clipboard.writeText(text)
  copiedAll.value = true
  setTimeout(() => (copiedAll.value = false), 2000)
}

function downloadCsv() {
  if (!bulkResult.value) return
  exportCsvRows(
    `netmonitor-password-reset-${new Date().toISOString().slice(0, 10)}.csv`,
    ['Nama', 'Email', 'Departemen', 'Role', 'VLAN ID', 'Password Baru'],
    bulkResult.value.credentials.map((c: any) => [
      c.fullName,
      c.email,
      c.department,
      c.roleName,
      c.vlanId,
      c.newPassword,
    ]),
  )
}

function close() {
  emit('close')
}
</script>
