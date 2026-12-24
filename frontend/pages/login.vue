<template>
  <div class="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-4">
    <div class="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 shadow-2xl backdrop-blur">
      <div class="mb-7 flex items-center gap-3">
        <div class="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-600/30">
          <ShieldCheck class="h-6 w-6" />
        </div>
        <div>
          <h1 class="text-xl font-bold text-white">NetMonitor IT</h1>
          <p class="text-xs text-slate-400">FreeRADIUS • AdGuard API • MikroTik RB3011</p>
        </div>
      </div>

      <form class="space-y-4" @submit.prevent="handleLogin">
        <div>
          <label class="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-300">Email Admin IT</label>
          <input
            v-model="email"
            type="email"
            required
            class="w-full rounded-lg border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            placeholder="admin@company.local"
          />
        </div>

        <div>
          <label class="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-300">Password</label>
          <input
            v-model="password"
            type="password"
            required
            class="w-full rounded-lg border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            placeholder="••••••••"
          />
        </div>

        <p v-if="errorMsg" class="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {{ errorMsg }}
        </p>

        <button
          type="submit"
          :disabled="loading"
          class="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-600/20 transition hover:bg-indigo-500 disabled:opacity-60"
        >
          <LogIn class="h-4 w-4" />
          {{ loading ? 'Memverifikasi...' : 'Masuk Dashboard IT' }}
        </button>
      </form>

      <div class="mt-6 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
        <p class="font-semibold text-slate-300">Default Akun Awal (ubah di .env & Pengaturan):</p>
        <p class="mt-1 font-mono-num">admin@company.local / Admin@NetMonitor2026!</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { LogIn, ShieldCheck } from 'lucide-vue-next'

definePageMeta({ layout: 'auth' })

const { login } = useAuth()
const email = ref('admin@company.local')
const password = ref('')
const loading = ref(false)
const errorMsg = ref('')

async function handleLogin() {
  errorMsg.value = ''
  loading.value = true
  try {
    await login(email.value, password.value)
    await navigateTo('/')
  } catch (err: any) {
    errorMsg.value = err.message || 'Login gagal.'
  } finally {
    loading.value = false
  }
}
</script>
