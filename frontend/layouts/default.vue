<template>
  <div class="min-h-screen bg-slate-50 text-slate-900">
    <!-- Mobile Backdrop -->
    <div
      v-if="mobileOpen"
      class="fixed inset-0 z-30 bg-slate-900/60 backdrop-blur-sm lg:hidden"
      @click="mobileOpen = false"
    />

    <!-- Sidebar -->
    <aside
      :class="[
        'fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-slate-950 text-slate-200 transition-transform duration-200 lg:translate-x-0',
        mobileOpen ? 'translate-x-0' : '-translate-x-full',
      ]"
    >
      <!-- Brand -->
      <div class="flex h-16 items-center gap-3 border-b border-slate-800/80 px-5">
        <div class="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow">
          <ShieldCheck class="h-5 w-5" />
        </div>
        <div class="min-w-0">
          <p class="truncate text-sm font-bold tracking-tight text-white">NetMonitor IT</p>
          <p class="truncate text-[11px] text-slate-400">FreeRADIUS • AdGuard • RB3011</p>
        </div>
      </div>

      <!-- Nav -->
      <nav class="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        <NuxtLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          :class="[
            'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition',
            isActive(item.to)
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white',
          ]"
          @click="mobileOpen = false"
        >
          <component :is="item.icon" class="h-4 w-4 shrink-0" />
          <span class="truncate">{{ item.label }}</span>
        </NuxtLink>
      </nav>

      <!-- Footer Admin -->
      <div class="border-t border-slate-800/80 p-3">
        <div class="mb-2 flex items-center gap-3 rounded-lg bg-slate-900/90 px-3 py-2">
          <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-bold text-indigo-300">
            {{ initials }}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-xs font-semibold text-white">{{ admin?.name || 'Admin IT' }}</p>
            <p class="truncate text-[11px] text-slate-400">{{ admin?.email }}</p>
          </div>
        </div>
        <button
          class="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-800 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-rose-500/15 hover:text-rose-300"
          @click="logout"
        >
          <LogOut class="h-3.5 w-3.5" />
          Keluar
        </button>
      </div>
    </aside>

    <!-- Main area -->
    <div class="flex min-h-screen flex-col lg:pl-64">
      <!-- Topbar -->
      <header class="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur lg:px-8">
        <div class="flex items-center gap-3">
          <button
            class="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            @click="mobileOpen = true"
          >
            <Menu class="h-5 w-5" />
          </button>
          <div>
            <h1 class="text-base font-semibold text-slate-900 lg:text-lg">{{ pageTitle }}</h1>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <span
            v-if="healthDemoMode"
            class="hidden items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 sm:inline-flex"
          >
            <span class="h-1.5 w-1.5 rounded-full bg-amber-500" />
            Mode Demo
          </span>
          <span class="hidden items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 sm:inline-flex">
            <span class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            RouterOS v7 Ready
          </span>
        </div>
      </header>

      <!-- Page Content -->
      <main class="flex-1 p-4 lg:p-8">
        <slot />
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  Activity,
  Globe,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-vue-next'

const route = useRoute()
const { admin, logout } = useAuth()
const { request } = useApi()

const mobileOpen = ref(false)
const healthDemoMode = ref(false)

const navItems = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/users', label: 'Manajemen User', icon: Users },
  { to: '/roles', label: 'Role & VLAN', icon: Network },
  { to: '/sessions', label: 'Sesi & Bandwidth', icon: Activity },
  { to: '/logs', label: 'Log Akses (AdGuard)', icon: Globe },
  { to: '/auth-logs', label: 'Log Auth & Audit', icon: KeyRound },
  { to: '/settings', label: 'Pengaturan', icon: Settings },
]

function isActive(target: string) {
  if (target === '/') return route.path === '/'
  return route.path === target || route.path.startsWith(`${target}/`)
}

const pageTitle = computed(() => {
  if (route.path === '/') return 'Overview Jaringan'
  if (route.path.startsWith('/users/')) return 'Detail Monitoring User'
  if (route.path === '/users') return 'Manajemen User & Reset Password'
  if (route.path === '/roles') return 'Manajemen Role & VLAN'
  if (route.path === '/sessions') return 'Sesi Aktif & Bandwidth'
  if (route.path === '/logs') return 'Log Akses DNS (AdGuard Home)'
  if (route.path === '/auth-logs') return 'Log Autentikasi & Audit Reset'
  if (route.path === '/settings') return 'Pengaturan Integrasi'
  return 'NetMonitor IT'
})

const initials = computed(() => {
  const name = admin.value?.name || 'IT'
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')
})

onMounted(async () => {
  try {
    const h = await request<{ demoMode: boolean }>('/api/health')
    healthDemoMode.value = h.demoMode
  } catch {
    // ignore
  }
})
</script>
