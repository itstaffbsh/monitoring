<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
    <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl">
      <div class="flex items-center justify-between border-b border-slate-100 px-6 py-4">
        <div>
          <h3 class="text-base font-bold text-slate-900">Reset Password User</h3>
          <p class="text-xs text-slate-500">{{ user?.fullName }} • {{ user?.email }}</p>
        </div>
        <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" @click="close">
          <X class="h-5 w-5" />
        </button>
      </div>

      <div v-if="!result" class="space-y-4 p-6">
        <div>
          <label class="label-text">Metode Password Baru</label>
          <div class="mt-1 grid grid-cols-2 gap-2">
            <button
              type="button"
              :class="[
                'rounded-lg border px-3 py-2.5 text-left text-sm font-medium transition',
                mode === 'auto'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ]"
              @click="mode = 'auto'"
            >
              Auto-Generate Aman
              <span class="block text-[11px] font-normal opacity-80">12 karakter acak kuat</span>
            </button>
            <button
              type="button"
              :class="[
                'rounded-lg border px-3 py-2.5 text-left text-sm font-medium transition',
                mode === 'manual'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ]"
              @click="mode = 'manual'"
            >
              Input Manual
              <span class="block text-[11px] font-normal opacity-80">Tentukan sendiri</span>
            </button>
          </div>
        </div>

        <div v-if="mode === 'manual'">
          <label class="label-text">Password Baru</label>
          <input
            v-model="manualPassword"
            type="text"
            class="input-field font-mono-num"
            placeholder="Minimal 6 karakter..."
          />
        </div>

        <label class="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <input v-model="disconnectActive" type="checkbox" class="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600" />
          <div class="text-xs text-slate-700">
            <p class="font-semibold">Putuskan sesi aktif di MikroTik (RADIUS CoA)</p>
            <p class="text-slate-500">User langsung logout dan wajib login ulang menggunakan password baru.</p>
          </div>
        </label>

        <p v-if="errorMsg" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {{ errorMsg }}
        </p>

        <div class="flex justify-end gap-2 pt-2">
          <button type="button" class="btn-secondary" @click="close">Batal</button>
          <button type="button" class="btn-primary" :disabled="loading" @click="submit">
            <KeyRound class="h-4 w-4" />
            {{ loading ? 'Memproses...' : 'Reset Password' }}
          </button>
        </div>
      </div>

      <div v-else class="space-y-4 p-6">
        <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p class="text-xs font-semibold uppercase tracking-wide text-emerald-700">Password Baru Berhasil Dibuat</p>
          <div class="mt-2 flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-emerald-200">
            <span class="select-all font-mono-num text-base font-bold text-slate-900">{{ result.newPassword }}</span>
            <button type="button" class="btn-secondary px-3 py-1.5 text-xs" @click="copyPassword">
              <Copy class="h-3.5 w-3.5" />
              {{ copied ? 'Tersalin!' : 'Copy' }}
            </button>
          </div>
          <p class="mt-2 text-xs text-emerald-800">
            Segera bagikan ke user. Password ini tidak disimpan dalam riwayat audit.
          </p>
        </div>

        <div v-if="result.coaResult" class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
          Sesi aktif diputus: <strong>{{ result.coaResult.closedCount }}/{{ result.coaResult.activeCount }}</strong>
        </div>

        <div class="flex justify-end">
          <button type="button" class="btn-primary" @click="close">Selesai</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Copy, KeyRound, X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  user: { id: number; fullName: string; email: string } | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'reset-done'): void
}>()

const { request } = useApi()
const mode = ref<'auto' | 'manual'>('auto')
const manualPassword = ref('')
const disconnectActive = ref(true)
const loading = ref(false)
const errorMsg = ref('')
const copied = ref(false)
const result = ref<{ newPassword: string; coaResult: any } | null>(null)

watch(
  () => props.open,
  (val) => {
    if (val) {
      mode.value = 'auto'
      manualPassword.value = ''
      disconnectActive.value = true
      errorMsg.value = ''
      copied.value = false
      result.value = null
    }
  },
)

async function submit() {
  if (!props.user) return
  errorMsg.value = ''
  loading.value = true
  try {
    const res = await request(`/api/users/${props.user.id}/reset-password`, {
      method: 'POST',
      body: {
        mode: mode.value,
        password: mode.value === 'manual' ? manualPassword.value : undefined,
        disconnectActive: disconnectActive.value,
      },
    })
    result.value = { newPassword: res.newPassword, coaResult: res.coaResult }
    emit('reset-done')
  } catch (err: any) {
    errorMsg.value = err.message
  } finally {
    loading.value = false
  }
}

async function copyPassword() {
  if (!result.value) return
  await navigator.clipboard.writeText(result.value.newPassword)
  copied.value = true
  setTimeout(() => (copied.value = false), 2000)
}

function close() {
  emit('close')
}
</script>
