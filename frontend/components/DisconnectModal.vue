<template>
  <div v-if="open && target" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
    <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl">
      <div class="flex items-center justify-between border-b border-slate-100 px-6 py-4">
        <div class="flex items-center gap-2.5">
          <div class="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
            <WifiOff class="h-4.5 w-4.5" />
          </div>
          <div>
            <h3 class="text-base font-bold text-slate-900">Putus Sesi User</h3>
            <p class="text-xs text-slate-500">RADIUS CoA Disconnect &amp; MikroTik RB3011 REST API</p>
          </div>
        </div>
        <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100" @click="close">
          <X class="h-5 w-5" />
        </button>
      </div>

      <div class="space-y-4 p-6">
        <div class="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
          <p class="font-bold text-slate-900">{{ target.fullName }}</p>
          <p class="font-mono-num text-slate-600">{{ target.username }}</p>
          <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono-num text-[11px] text-slate-500">
            <span>IP: {{ target.framedIp || '-' }}</span>
            <span>MAC: {{ target.macAddress || '-' }}</span>
            <span>Port: {{ target.nasPort || '-' }}</span>
          </div>
        </div>

        <label v-if="!result" class="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
          <input
            v-model="suspendUser"
            type="checkbox"
            class="mt-0.5 h-4 w-4 rounded border-amber-300 text-rose-600 focus:ring-rose-500"
          />
          <div class="text-xs">
            <p class="font-semibold text-amber-950">Sekaligus Suspend Akun (blokir login ulang)</p>
            <p class="mt-0.5 text-amber-800/90">
              Wajib untuk <strong>LAN 802.1X</strong>. Tanpa suspend, Windows/PC akan otomatis login ulang dalam ~1 detik
              memakai kredensial yang tersimpan sehingga internet langsung tersambung kembali.
            </p>
          </div>
        </label>

        <p v-if="errorMsg" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {{ errorMsg }}
        </p>

        <div
          v-if="result"
          :class="[
            'space-y-2.5 rounded-xl border p-4 text-xs',
            result.disconnected
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900',
          ]"
        >
          <p class="font-bold">{{ result.message }}</p>

          <ul v-if="result.coaResult?.warnings?.length" class="list-disc space-y-1 pl-4 text-rose-800">
            <li v-for="(w, idx) in result.coaResult.warnings" :key="`w-${idx}`">{{ w }}</li>
          </ul>

          <ul v-if="result.coaResult?.messages?.length" class="list-disc space-y-1 pl-4 font-mono-num text-[11px] opacity-90">
            <li v-for="(m, idx) in result.coaResult.messages" :key="`m-${idx}`">{{ m }}</li>
          </ul>

          <div v-if="!result.disconnected" class="flex flex-wrap items-center gap-3 pt-1">
            <NuxtLink to="/settings" class="font-semibold underline hover:text-rose-700" @click="close">
              Buka Pengaturan CoA / REST API
            </NuxtLink>
            <button
              v-if="result.coaResult?.activeCount > 0 && result.coaResult?.closedCount === 0"
              type="button"
              class="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-50"
              :disabled="loading"
              @click="executeDisconnect(true)"
            >
              Tutup Catatan Stale di DB Saja
            </button>
          </div>
        </div>

        <div class="flex justify-end gap-2 pt-2">
          <template v-if="!result">
            <button type="button" class="btn-secondary" :disabled="loading" @click="close">Batal</button>
            <button type="button" class="btn-danger" :disabled="loading" @click="executeDisconnect(false)">
              <WifiOff class="h-4 w-4" />
              {{ loading ? 'Memutus...' : suspendUser ? 'Putus & Suspend' : 'Putus Sesi' }}
            </button>
          </template>
          <template v-else>
            <button type="button" class="btn-primary" @click="close">Selesai</button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { WifiOff, X } from 'lucide-vue-next'

interface DisconnectTarget {
  userId: number
  fullName: string
  username: string
  framedIp?: string
  macAddress?: string
  nasPort?: string
}

const props = defineProps<{
  open: boolean
  target: DisconnectTarget | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'done'): void
}>()

const { request } = useApi()

const suspendUser = ref(true)
const loading = ref(false)
const errorMsg = ref('')
const result = ref<any>(null)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      suspendUser.value = true
      loading.value = false
      errorMsg.value = ''
      result.value = null
    }
  },
)

async function executeDisconnect(forceLocalClose: boolean) {
  if (!props.target) return
  loading.value = true
  errorMsg.value = ''
  try {
    const res = await request(`/api/users/${props.target.userId}/disconnect`, {
      method: 'POST',
      body: {
        suspendUser: forceLocalClose ? false : suspendUser.value,
        forceLocalClose,
      },
    })
    result.value = res
    emit('done')
  } catch (err: any) {
    errorMsg.value = err.message || 'Gagal memproses permintaan putus sesi.'
  } finally {
    loading.value = false
  }
}

function close() {
  emit('close')
}
</script>
