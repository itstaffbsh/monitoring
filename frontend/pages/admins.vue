<template>
  <div class="space-y-5">
    <!-- Summary KPIs -->
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <StatCard title="Total Admin Dashboard" :value="admins.length" tone="indigo">
        <template #icon><UserCog class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Super Admin"
        :value="superadminCount"
        subtitle="Akses penuh + kelola akun admin"
        tone="emerald"
      >
        <template #icon><ShieldCheck class="h-5 w-5" /></template>
      </StatCard>
      <StatCard
        title="Admin IT / Viewer"
        :value="adminItCount + viewerCount"
        :subtitle="`${adminItCount} Admin IT • ${viewerCount} Viewer`"
        tone="sky"
      >
        <template #icon><Users class="h-5 w-5" /></template>
      </StatCard>
    </div>

    <!-- Role Permissions Banner -->
    <div class="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-xs text-indigo-900">
      <p class="font-semibold">Tingkat Hak Akses Dashboard:</p>
      <ul class="mt-1 space-y-0.5 text-[11px] text-indigo-800">
        <li><strong>Super Admin:</strong> Akses penuh seluruh fitur termasuk menambah, mengedit, mereset password, dan menghapus akun admin dashboard.</li>
        <li><strong>Admin IT:</strong> Mengelola user jaringan, Role &amp; VLAN, sesi, log DNS, serta pengaturan integrasi MikroTik/AdGuard (tidak dapat mengelola akun admin lain).</li>
        <li><strong>Viewer:</strong> Hanya akses lihat/monitoring (read-only), tidak dapat mengubah data atau konfigurasi.</li>
      </ul>
    </div>

    <!-- Actions Bar -->
    <div class="card flex flex-wrap items-center justify-between gap-3 p-4">
      <div class="flex flex-1 flex-wrap items-center gap-2">
        <input
          v-model="search"
          type="text"
          class="input-field max-w-xs"
          placeholder="Cari nama atau email admin..."
          @keyup.enter="loadAdmins"
        />
        <select v-model="filterRole" class="input-field w-44" @change="loadAdmins">
          <option value="">Semua Hak Akses</option>
          <option value="superadmin">Super Admin</option>
          <option value="admin">Admin IT</option>
          <option value="viewer">Viewer</option>
        </select>
        <button class="btn-secondary" @click="loadAdmins">
          <Search class="h-4 w-4" />
          Filter
        </button>
      </div>

      <button class="btn-primary" @click="openCreateModal">
        <UserPlus class="h-4 w-4" />
        Tambah Admin
      </button>
    </div>

    <p v-if="pageError" class="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
      {{ pageError }}
    </p>

    <!-- Admins Table -->
    <div class="card overflow-hidden">
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-200 text-sm">
          <thead class="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th class="px-4 py-3">Admin / Email</th>
              <th class="px-4 py-3">Hak Akses</th>
              <th class="px-4 py-3">Dibuat</th>
              <th class="px-4 py-3">Terakhir Diubah</th>
              <th class="px-4 py-3 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="a in admins" :key="a.id" class="hover:bg-slate-50/80">
              <td class="px-4 py-3">
                <div class="flex items-center gap-3">
                  <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-xs font-bold text-indigo-700">
                    {{ getInitials(a.name) }}
                  </div>
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <p class="font-semibold text-slate-900">{{ a.name }}</p>
                      <span
                        v-if="a.id === currentAdmin?.id"
                        class="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700"
                      >
                        Akun Anda
                      </span>
                    </div>
                    <p class="font-mono-num text-xs text-slate-500">{{ a.email }}</p>
                  </div>
                </div>
              </td>
              <td class="px-4 py-3">
                <span
                  class="inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  :class="rolePillClass(a.role)"
                >
                  {{ roleTitle(a.role) }}
                </span>
                <p class="mt-0.5 text-[11px] text-slate-400">{{ roleDesc(a.role) }}</p>
              </td>
              <td class="whitespace-nowrap px-4 py-3 font-mono-num text-xs text-slate-500">
                {{ formatDateTime(a.createdAt) }}
              </td>
              <td class="whitespace-nowrap px-4 py-3 font-mono-num text-xs text-slate-500">
                {{ formatDateTime(a.updatedAt) }}
              </td>
              <td class="px-4 py-3">
                <div class="flex items-center justify-end gap-1">
                  <button
                    title="Reset Password Admin"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-600"
                    @click="openResetModal(a)"
                  >
                    <KeyRound class="h-4 w-4" />
                  </button>
                  <button
                    title="Edit Admin"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-sky-50 hover:text-sky-600"
                    @click="openEditModal(a)"
                  >
                    <Pencil class="h-4 w-4" />
                  </button>
                  <button
                    title="Hapus Admin"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-500"
                    :disabled="a.id === currentAdmin?.id || (a.role === 'superadmin' && superadminCount <= 1)"
                    @click="confirmDelete(a)"
                  >
                    <Trash2 class="h-4 w-4" />
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!loading && admins.length === 0">
              <td colspan="5" class="px-4 py-10 text-center text-sm text-slate-400">
                Tidak ada akun admin yang cocok dengan filter.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Modal Tambah / Edit Admin -->
    <div v-if="showAdminModal" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h3 class="text-base font-bold text-slate-900">{{ editingAdmin ? 'Edit Admin Dashboard' : 'Tambah Admin Dashboard Baru' }}</h3>
          <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100" @click="closeAdminModal">
            <X class="h-5 w-5" />
          </button>
        </div>

        <form v-if="!createdPasswordInfo" class="space-y-4 p-6" @submit.prevent="submitAdmin">
          <div>
            <label class="label-text">Nama Lengkap *</label>
            <input v-model="form.name" required type="text" class="input-field" placeholder="Administrator Operasional" />
          </div>

          <div>
            <label class="label-text">Email Login Dashboard *</label>
            <input v-model="form.email" required type="email" class="input-field font-mono-num" placeholder="admin.ops@company.local" />
          </div>

          <div>
            <label class="label-text">Hak Akses (Role) *</label>
            <select
              v-model="form.role"
              required
              class="input-field disabled:bg-slate-100 disabled:text-slate-500"
              :disabled="editingAdmin?.id === currentAdmin?.id"
            >
              <option value="superadmin">Super Admin — Akses penuh + kelola akun admin</option>
              <option value="admin">Admin IT — Kelola user, VLAN, sesi &amp; pengaturan</option>
              <option value="viewer">Viewer — Hanya lihat / monitoring (read-only)</option>
            </select>
            <p v-if="editingAdmin?.id === currentAdmin?.id" class="mt-1 text-[11px] text-slate-500">
              Hak akses akun yang sedang login tidak dapat diturunkan.
            </p>
          </div>

          <div v-if="!editingAdmin" class="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <label class="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input v-model="form.auto_generate_password" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-indigo-600" />
              Auto-generate password acak aman (12 karakter)
            </label>
            <input
              v-if="!form.auto_generate_password"
              v-model="form.password"
              type="text"
              required
              minlength="8"
              maxlength="64"
              class="input-field font-mono-num"
              placeholder="Password awal (min. 8 karakter)"
            />
          </div>

          <p v-if="formError" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {{ formError }}
          </p>

          <div class="flex justify-end gap-2 pt-2">
            <button type="button" class="btn-secondary" @click="closeAdminModal">Batal</button>
            <button type="submit" class="btn-primary" :disabled="saving">
              {{ saving ? 'Menyimpan...' : editingAdmin ? 'Simpan Perubahan' : 'Buat Admin' }}
            </button>
          </div>
        </form>

        <div v-else class="space-y-4 p-6">
          <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p class="text-xs font-semibold uppercase text-emerald-700">Akun Admin Berhasil Dibuat</p>
            <p class="mt-1 text-sm font-semibold text-slate-900">{{ createdPasswordInfo.email }}</p>
            <div class="mt-3 flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-emerald-200">
              <span class="select-all font-mono-num text-base font-bold text-slate-900">{{ createdPasswordInfo.password }}</span>
              <button type="button" class="btn-secondary shrink-0 px-3 py-1 text-xs" @click="copyText(createdPasswordInfo.password, 'create')">
                <Copy class="h-3.5 w-3.5" />
                {{ copiedKey === 'create' ? 'Tersalin!' : 'Copy' }}
              </button>
            </div>
            <p class="mt-2 text-[11px] text-emerald-800">
              Simpan password ini sekarang karena password tidak akan ditampilkan kembali dalam teks biasa.
            </p>
          </div>
          <div class="flex justify-end">
            <button type="button" class="btn-primary" @click="closeAdminModal">Selesai</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Modal Reset Password Admin -->
    <div v-if="showResetModal && resetTarget" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h3 class="text-base font-bold text-slate-900">Reset Password Admin</h3>
          <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100" @click="closeResetModal">
            <X class="h-5 w-5" />
          </button>
        </div>

        <form v-if="!resetPasswordResult" class="space-y-4 p-6" @submit.prevent="submitResetPassword">
          <div class="rounded-lg bg-slate-50 px-3 py-2 text-xs">
            <p class="font-semibold text-slate-900">{{ resetTarget.name }}</p>
            <p class="font-mono-num text-slate-500">{{ resetTarget.email }}</p>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              :class="[
                'rounded-lg border px-3 py-2 text-left text-xs transition',
                resetForm.mode === 'auto'
                  ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ]"
              @click="resetForm.mode = 'auto'"
            >
              Acak Otomatis
              <span class="block text-[10px] font-normal opacity-80">12 karakter aman</span>
            </button>
            <button
              type="button"
              :class="[
                'rounded-lg border px-3 py-2 text-left text-xs transition',
                resetForm.mode === 'manual'
                  ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ]"
              @click="resetForm.mode = 'manual'"
            >
              Isi Manual
              <span class="block text-[10px] font-normal opacity-80">Min. 8 karakter</span>
            </button>
          </div>

          <div v-if="resetForm.mode === 'manual'">
            <label class="label-text">Password Baru *</label>
            <input
              v-model="resetForm.password"
              type="text"
              required
              minlength="8"
              maxlength="64"
              class="input-field font-mono-num"
              placeholder="Minimal 8 karakter..."
            />
          </div>

          <p v-if="resetError" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {{ resetError }}
          </p>

          <div class="flex justify-end gap-2 pt-1">
            <button type="button" class="btn-secondary" @click="closeResetModal">Batal</button>
            <button type="submit" class="btn-danger" :disabled="resetting">
              {{ resetting ? 'Mereset...' : 'Reset Password' }}
            </button>
          </div>
        </form>

        <div v-else class="space-y-4 p-6">
          <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p class="text-xs font-semibold uppercase text-emerald-700">Password Baru Berhasil Dibuat</p>
            <p class="mt-1 text-xs text-slate-700">{{ resetTarget.email }}</p>
            <div class="mt-3 flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-emerald-200">
              <span class="select-all font-mono-num text-base font-bold text-slate-900">{{ resetPasswordResult }}</span>
              <button type="button" class="btn-secondary shrink-0 px-3 py-1 text-xs" @click="copyText(resetPasswordResult, 'reset')">
                <Copy class="h-3.5 w-3.5" />
                {{ copiedKey === 'reset' ? 'Tersalin!' : 'Copy' }}
              </button>
            </div>
          </div>
          <div class="flex justify-end">
            <button type="button" class="btn-primary" @click="closeResetModal">Selesai</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Copy, KeyRound, Pencil, Search, ShieldCheck, Trash2, UserCog, UserPlus, Users, X } from 'lucide-vue-next'

const { request } = useApi()
const { admin: currentAdmin, refreshMe } = useAuth()
const { formatDateTime } = useFormat()

const admins = ref<any[]>([])
const loading = ref(false)
const pageError = ref('')
const search = ref('')
const filterRole = ref('')

const showAdminModal = ref(false)
const editingAdmin = ref<any>(null)
const saving = ref(false)
const formError = ref('')
const createdPasswordInfo = ref<{ email: string; password: string } | null>(null)

const showResetModal = ref(false)
const resetTarget = ref<any>(null)
const resetting = ref(false)
const resetError = ref('')
const resetPasswordResult = ref('')
const copiedKey = ref('')

const form = reactive({
  name: '',
  email: '',
  role: 'admin',
  password: '',
  auto_generate_password: true,
})

const resetForm = reactive({
  mode: 'auto' as 'auto' | 'manual',
  password: '',
})

const superadminCount = computed(() => admins.value.filter((a) => a.role === 'superadmin').length)
const adminItCount = computed(() => admins.value.filter((a) => a.role === 'admin').length)
const viewerCount = computed(() => admins.value.filter((a) => a.role === 'viewer').length)

function roleTitle(role: string) {
  if (role === 'superadmin') return 'Super Admin'
  if (role === 'viewer') return 'Viewer'
  return 'Admin IT'
}

function roleDesc(role: string) {
  if (role === 'superadmin') return 'Akses penuh + kelola admin'
  if (role === 'viewer') return 'Hanya lihat (read-only)'
  return 'Kelola operasional jaringan'
}

function rolePillClass(role: string) {
  if (role === 'superadmin') return 'bg-emerald-100 text-emerald-800'
  if (role === 'viewer') return 'bg-slate-200 text-slate-700'
  return 'bg-sky-100 text-sky-800'
}

function getInitials(name: string) {
  return (name || 'A')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')
}

async function loadAdmins() {
  loading.value = true
  pageError.value = ''
  try {
    const res = await request('/api/admins', {
      query: {
        search: search.value,
        role: filterRole.value,
      },
    })
    admins.value = res.admins || []
  } catch (err: any) {
    pageError.value = err.message || 'Gagal memuat daftar admin.'
  } finally {
    loading.value = false
  }
}

function openCreateModal() {
  editingAdmin.value = null
  createdPasswordInfo.value = null
  formError.value = ''
  form.name = ''
  form.email = ''
  form.role = 'admin'
  form.password = ''
  form.auto_generate_password = true
  showAdminModal.value = true
}

function openEditModal(a: any) {
  editingAdmin.value = a
  createdPasswordInfo.value = null
  formError.value = ''
  form.name = a.name
  form.email = a.email
  form.role = a.role
  form.password = ''
  form.auto_generate_password = true
  showAdminModal.value = true
}

function closeAdminModal() {
  showAdminModal.value = false
  createdPasswordInfo.value = null
  formError.value = ''
}

async function submitAdmin() {
  formError.value = ''
  saving.value = true
  try {
    if (editingAdmin.value) {
      await request(`/api/admins/${editingAdmin.value.id}`, {
        method: 'PUT',
        body: {
          name: form.name,
          email: form.email,
          role: form.role,
        },
      })
      if (editingAdmin.value.id === currentAdmin.value?.id) {
        await refreshMe()
      }
      showAdminModal.value = false
    } else {
      const res = await request('/api/admins', {
        method: 'POST',
        body: {
          name: form.name,
          email: form.email,
          role: form.role,
          password: form.auto_generate_password ? undefined : form.password,
          auto_generate_password: form.auto_generate_password,
        },
      })
      if (res.generatedPassword) {
        createdPasswordInfo.value = { email: form.email, password: res.generatedPassword }
      } else {
        showAdminModal.value = false
      }
    }
    await loadAdmins()
  } catch (err: any) {
    formError.value = err.message
  } finally {
    saving.value = false
  }
}

function openResetModal(a: any) {
  resetTarget.value = a
  resetForm.mode = 'auto'
  resetForm.password = ''
  resetError.value = ''
  resetPasswordResult.value = ''
  showResetModal.value = true
}

function closeResetModal() {
  showResetModal.value = false
  resetTarget.value = null
  resetPasswordResult.value = ''
  resetError.value = ''
}

async function submitResetPassword() {
  if (!resetTarget.value) return
  resetError.value = ''
  resetting.value = true
  try {
    const res = await request(`/api/admins/${resetTarget.value.id}/reset-password`, {
      method: 'POST',
      body: {
        mode: resetForm.mode,
        password: resetForm.mode === 'manual' ? resetForm.password : undefined,
      },
    })
    resetPasswordResult.value = res.newPassword
    await loadAdmins()
  } catch (err: any) {
    resetError.value = err.message
  } finally {
    resetting.value = false
  }
}

async function confirmDelete(a: any) {
  if (!confirm(`Hapus akun admin "${a.email}"? Sesi login admin tersebut akan langsung terputus.`)) return
  pageError.value = ''
  try {
    await request(`/api/admins/${a.id}`, { method: 'DELETE' })
    await loadAdmins()
  } catch (err: any) {
    pageError.value = err.message
  }
}

async function copyText(text: string, key: string) {
  await navigator.clipboard.writeText(text)
  copiedKey.value = key
  setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = ''
  }, 2000)
}

onMounted(loadAdmins)
</script>
