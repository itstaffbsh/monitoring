<template>
  <div class="space-y-5">
    <!-- Actions Bar -->
    <div class="card flex flex-wrap items-center justify-between gap-3 p-4">
      <div class="flex flex-1 flex-wrap items-center gap-2">
        <input
          v-model="search"
          type="text"
          class="input-field max-w-xs"
          placeholder="Cari nama, email, atau departemen..."
          @keyup.enter="loadUsers(1)"
        />
        <select v-model="filterRoleId" class="input-field w-48" @change="loadUsers(1)">
          <option value="">Semua Role / VLAN</option>
          <option v-for="r in roles" :key="r.id" :value="String(r.id)">
            {{ r.name }} (VLAN {{ r.vlan_id }})
          </option>
        </select>
        <select v-model="filterStatus" class="input-field w-36" @change="loadUsers(1)">
          <option value="">Semua Status</option>
          <option value="active">Aktif</option>
          <option value="suspended">Suspended</option>
        </select>
        <button class="btn-secondary" @click="loadUsers(1)">
          <Search class="h-4 w-4" />
          Filter
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button class="btn-danger" @click="showBulkReset = true">
          <RefreshCw class="h-4 w-4" />
          Reset Massal {{ selectedIds.length > 0 ? `(${selectedIds.length})` : 'Semua' }}
        </button>
        <button class="btn-primary" @click="openCreateModal">
          <UserPlus class="h-4 w-4" />
          Tambah User
        </button>
      </div>
    </div>

    <!-- Users Table -->
    <div class="card overflow-hidden">
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-200 text-sm">
          <thead class="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th class="w-10 px-4 py-3">
                <input
                  type="checkbox"
                  class="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  :checked="allVisibleSelected"
                  @change="toggleSelectAll"
                />
              </th>
              <th class="px-4 py-3">User / Email</th>
              <th class="px-4 py-3">Role & VLAN</th>
              <th class="px-4 py-3">Status & IP</th>
              <th class="px-4 py-3 text-right">Upload</th>
              <th class="px-4 py-3 text-right">Download</th>
              <th class="px-4 py-3 text-right">Log DNS</th>
              <th class="px-4 py-3 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="u in users" :key="u.id" class="hover:bg-slate-50/80">
              <td class="px-4 py-3">
                <input
                  v-model="selectedIds"
                  :value="u.id"
                  type="checkbox"
                  class="h-4 w-4 rounded border-slate-300 text-indigo-600"
                />
              </td>
              <td class="px-4 py-3">
                <NuxtLink :to="`/users/${u.id}`" class="group block">
                  <p class="font-semibold text-slate-900 group-hover:text-indigo-600">{{ u.fullName }}</p>
                  <p class="font-mono-num text-xs text-slate-500">{{ u.email }}</p>
                  <p v-if="u.department" class="text-[11px] text-slate-400">{{ u.department }}</p>
                </NuxtLink>
              </td>
              <td class="px-4 py-3">
                <VlanBadge :label="u.roleName" :vlan-id="u.vlanId" :color="u.roleColor" />
              </td>
              <td class="px-4 py-3">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span
                    :class="[
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                      u.status === 'active'
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-rose-50 text-rose-700',
                    ]"
                  >
                    <span class="h-1.5 w-1.5 rounded-full" :class="u.online ? 'bg-emerald-500' : 'bg-slate-400'" />
                    {{ u.status === 'active' ? (u.online ? 'Online' : 'Offline') : 'Suspended' }}
                  </span>
                </div>
                <p class="mt-0.5 font-mono-num text-[11px] text-slate-400">{{ u.lastIp || u.staticIp || '-' }}</p>
              </td>
              <td class="px-4 py-3 text-right font-mono-num text-xs text-sky-700">{{ formatBytes(u.totalUploadBytes) }}</td>
              <td class="px-4 py-3 text-right font-mono-num text-xs text-emerald-700">{{ formatBytes(u.totalDownloadBytes) }}</td>
              <td class="px-4 py-3 text-right font-mono-num text-xs text-slate-600">
                <NuxtLink :to="`/users/${u.id}`" class="hover:text-indigo-600 hover:underline">
                  {{ u.dnsQueries }}
                  <span v-if="u.blockedQueries > 0" class="text-rose-600">({{ u.blockedQueries }})</span>
                </NuxtLink>
              </td>
              <td class="px-4 py-3">
                <div class="flex items-center justify-end gap-1">
                  <NuxtLink
                    :to="`/users/${u.id}`"
                    title="Lihat Detail Bandwidth & Log DNS"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-indigo-50 hover:text-indigo-600"
                  >
                    <Eye class="h-4 w-4" />
                  </NuxtLink>
                  <button
                    title="Reset Password User Ini"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-600"
                    @click="openSingleReset(u)"
                  >
                    <KeyRound class="h-4 w-4" />
                  </button>
                  <button
                    title="Edit Role/VLAN & Profil"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-sky-50 hover:text-sky-600"
                    @click="openEditModal(u)"
                  >
                    <Pencil class="h-4 w-4" />
                  </button>
                  <button
                    title="Hapus User"
                    class="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                    @click="confirmDelete(u)"
                  >
                    <Trash2 class="h-4 w-4" />
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!loading && users.length === 0">
              <td colspan="8" class="px-4 py-10 text-center text-sm text-slate-400">
                Tidak ada user yang cocok dengan filter.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Pagination -->
      <div class="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
        <span>Total {{ total }} user • Halaman {{ page }} / {{ totalPages }}</span>
        <div class="flex gap-2">
          <button class="btn-secondary px-3 py-1 text-xs" :disabled="page <= 1" @click="loadUsers(page - 1)">Sebelumnya</button>
          <button class="btn-secondary px-3 py-1 text-xs" :disabled="page >= totalPages" @click="loadUsers(page + 1)">Berikutnya</button>
        </div>
      </div>
    </div>

    <!-- Modal Tambah / Edit User -->
    <div v-if="showUserModal" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h3 class="text-base font-bold text-slate-900">{{ editingUser ? 'Edit User & VLAN' : 'Tambah User Baru' }}</h3>
          <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100" @click="showUserModal = false">
            <X class="h-5 w-5" />
          </button>
        </div>

        <form v-if="!createdPasswordInfo" class="space-y-4 p-6" @submit.prevent="submitUser">
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label class="label-text">Nama Lengkap *</label>
              <input v-model="form.full_name" required type="text" class="input-field" placeholder="Budi Santoso" />
            </div>
            <div>
              <label class="label-text">Departemen</label>
              <input v-model="form.department" type="text" class="input-field" placeholder="Management / BOD / Visitor" />
            </div>
          </div>

          <div>
            <label class="label-text">Email (Username Login FreeRADIUS) *</label>
            <input v-model="form.email" required type="email" class="input-field font-mono-num" placeholder="user@company.local" />
          </div>

          <div>
            <label class="label-text">Role & Alokasi VLAN Otomatis *</label>
            <select v-model.number="form.role_id" required class="input-field">
              <option v-for="r in roles" :key="r.id" :value="r.id">
                {{ r.name }} → VLAN {{ r.vlan_id }} ({{ r.rate_limit_up || '-' }}/{{ r.rate_limit_down || '-' }})
              </option>
            </select>
          </div>

          <div v-if="!editingUser" class="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <label class="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input v-model="form.auto_generate_password" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-indigo-600" />
              Auto-generate password acak aman (12 karakter)
            </label>
            <input
              v-if="!form.auto_generate_password"
              v-model="form.password"
              type="text"
              required
              minlength="6"
              class="input-field font-mono-num"
              placeholder="Password awal (min. 6 karakter)"
            />
          </div>

          <div v-else class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label class="label-text">Status Akun</label>
              <select v-model="form.status" class="input-field">
                <option value="active">Aktif</option>
                <option value="suspended">Suspended (Reject Auth)</option>
              </select>
            </div>
            <div>
              <label class="label-text">Static IP (Opsional)</label>
              <input v-model="form.static_ip" type="text" class="input-field font-mono-num" placeholder="10.50.22.50" />
            </div>
          </div>

          <div v-if="!editingUser">
            <label class="label-text">Static IP / Framed-IP-Address (Opsional)</label>
            <input v-model="form.static_ip" type="text" class="input-field font-mono-num" placeholder="Biarkan kosong untuk DHCP VLAN" />
          </div>

          <div>
            <label class="label-text">Catatan IT</label>
            <input v-model="form.notes" type="text" class="input-field" placeholder="Opsional..." />
          </div>

          <p v-if="formError" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {{ formError }}
          </p>

          <div class="flex justify-end gap-2 pt-2">
            <button type="button" class="btn-secondary" @click="showUserModal = false">Batal</button>
            <button type="submit" class="btn-primary" :disabled="saving">
              {{ saving ? 'Menyimpan...' : editingUser ? 'Simpan Perubahan' : 'Buat User' }}
            </button>
          </div>
        </form>

        <div v-else class="space-y-4 p-6">
          <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p class="text-xs font-semibold uppercase text-emerald-700">User Berhasil Ditambahkan ke FreeRADIUS</p>
            <p class="mt-1 text-sm font-semibold text-slate-900">{{ createdPasswordInfo.email }}</p>
            <div class="mt-3 flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-emerald-200">
              <span class="select-all font-mono-num text-base font-bold">{{ createdPasswordInfo.password }}</span>
              <button type="button" class="btn-secondary px-3 py-1 text-xs" @click="copyCreatedPwd">
                <Copy class="h-3.5 w-3.5" />
                Copy
              </button>
            </div>
          </div>
          <div class="flex justify-end">
            <button type="button" class="btn-primary" @click="showUserModal = false; createdPasswordInfo = null">Selesai</button>
          </div>
        </div>
      </div>
    </div>

    <SingleResetModal
      :open="showSingleReset"
      :user="resetTarget"
      @close="showSingleReset = false"
      @reset-done="loadUsers(page)"
    />

    <BulkResetModal
      :open="showBulkReset"
      :roles="roles"
      :selected-user-ids="selectedIds"
      @close="showBulkReset = false"
      @reset-done="onBulkDone"
    />
  </div>
</template>

<script setup lang="ts">
import { Copy, Eye, KeyRound, Pencil, RefreshCw, Search, Trash2, UserPlus, X } from 'lucide-vue-next'

const { request } = useApi()
const { formatBytes } = useFormat()

const users = ref<any[]>([])
const roles = ref<any[]>([])
const loading = ref(false)
const search = ref('')
const filterRoleId = ref('')
const filterStatus = ref('')
const page = ref(1)
const total = ref(0)
const totalPages = ref(1)
const selectedIds = ref<number[]>([])

const showUserModal = ref(false)
const editingUser = ref<any>(null)
const saving = ref(false)
const formError = ref('')
const createdPasswordInfo = ref<{ email: string; password: string } | null>(null)

const showSingleReset = ref(false)
const resetTarget = ref<any>(null)
const showBulkReset = ref(false)

const form = reactive({
  full_name: '',
  email: '',
  department: '',
  role_id: 0,
  password: '',
  auto_generate_password: true,
  status: 'active',
  static_ip: '',
  notes: '',
})

const allVisibleSelected = computed(
  () => users.value.length > 0 && users.value.every((u) => selectedIds.value.includes(u.id)),
)

function toggleSelectAll() {
  if (allVisibleSelected.value) {
    selectedIds.value = []
  } else {
    selectedIds.value = users.value.map((u) => u.id)
  }
}

async function loadRoles() {
  const res = await request('/api/roles')
  roles.value = res.roles || []
  if (!form.role_id && roles.value.length > 0) form.role_id = roles.value[0].id
}

async function loadUsers(targetPage = 1) {
  loading.value = true
  page.value = targetPage
  try {
    const res = await request('/api/users', {
      query: {
        search: search.value,
        roleId: filterRoleId.value,
        status: filterStatus.value,
        page: targetPage,
        limit: 25,
      },
    })
    users.value = res.users || []
    total.value = res.total || 0
    totalPages.value = res.totalPages || 1
  } finally {
    loading.value = false
  }
}

function openCreateModal() {
  editingUser.value = null
  createdPasswordInfo.value = null
  formError.value = ''
  form.full_name = ''
  form.email = ''
  form.department = ''
  form.role_id = roles.value[0]?.id || 0
  form.password = ''
  form.auto_generate_password = true
  form.status = 'active'
  form.static_ip = ''
  form.notes = ''
  showUserModal.value = true
}

function openEditModal(u: any) {
  editingUser.value = u
  createdPasswordInfo.value = null
  formError.value = ''
  form.full_name = u.fullName
  form.email = u.email
  form.department = u.department || ''
  form.role_id = u.roleId
  form.status = u.status
  form.static_ip = u.staticIp || ''
  form.notes = u.notes || ''
  showUserModal.value = true
}

async function submitUser() {
  formError.value = ''
  saving.value = true
  try {
    if (editingUser.value) {
      await request(`/api/users/${editingUser.value.id}`, {
        method: 'PUT',
        body: {
          full_name: form.full_name,
          email: form.email,
          department: form.department,
          role_id: form.role_id,
          status: form.status,
          static_ip: form.static_ip || null,
          notes: form.notes,
          disconnect_on_change: true,
        },
      })
      showUserModal.value = false
    } else {
      const res = await request('/api/users', {
        method: 'POST',
        body: {
          full_name: form.full_name,
          email: form.email,
          department: form.department,
          role_id: form.role_id,
          password: form.auto_generate_password ? undefined : form.password,
          auto_generate_password: form.auto_generate_password,
          static_ip: form.static_ip || null,
          notes: form.notes,
        },
      })
      if (res.generatedPassword) {
        createdPasswordInfo.value = { email: form.email, password: res.generatedPassword }
      } else {
        showUserModal.value = false
      }
    }
    await loadUsers(page.value)
  } catch (err: any) {
    formError.value = err.message
  } finally {
    saving.value = false
  }
}

async function copyCreatedPwd() {
  if (!createdPasswordInfo.value) return
  await navigator.clipboard.writeText(createdPasswordInfo.value.password)
}

function openSingleReset(u: any) {
  resetTarget.value = u
  showSingleReset.value = true
}

async function confirmDelete(u: any) {
  if (!confirm(`Hapus user "${u.email}" dari database & FreeRADIUS?`)) return
  await request(`/api/users/${u.id}`, { method: 'DELETE' })
  selectedIds.value = selectedIds.value.filter((id) => id !== u.id)
  await loadUsers(page.value)
}

function onBulkDone() {
  selectedIds.value = []
  loadUsers(page.value)
}

onMounted(async () => {
  await loadRoles()
  await loadUsers(1)
})
</script>
