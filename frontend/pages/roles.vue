<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p class="text-sm text-slate-500">
          Setiap Role otomatis memetakan atribut FreeRADIUS <code class="font-mono-num">radgroupreply</code>
          untuk penugasan Dynamic VLAN &amp; limit bandwidth di MikroTik RB3011.
        </p>
      </div>
      <button class="btn-primary" @click="openCreate">
        <Plus class="h-4 w-4" />
        Tambah Role / VLAN
      </button>
    </div>

    <div class="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs text-indigo-900">
      <p>
        <strong>Mode Hotspot Terpadu (<code class="font-mono-num">vlan50-access</code>) dengan Segmen IP per Role (<code class="font-mono-num">Framed-Pool</code>) &amp; Firewall Ringkas:</strong>
        Setiap Role mendapat segmen IP berbeda via <strong>MikroTik IP Pool</strong> (<code class="font-mono-num">pool-vlan10</code> → <code class="font-mono-num">10.71.33.x</code>,
        <code class="font-mono-num">pool-vlan20</code> → <code class="font-mono-num">10.50.22.x</code>,
        <code class="font-mono-num">pool-vlan99</code> → <code class="font-mono-num">192.168.22.x</code>) dan kebijakan akses via
        <strong>MikroTik Address-List</strong> (<code class="font-mono-num">vlan-mgmt</code> → akses VLAN 10 Infra; role lain otomatis terisolasi ke Internet saja).
      </p>
      <p class="mt-1 text-[11px] text-indigo-800/90">
        Saat menambah Role baru cukup masukkan <strong>VLAN ID</strong> — <code class="font-mono-num">Nama VLAN</code>, <code class="font-mono-num">pool-vlan&lt;ID&gt;</code>, dan <code class="font-mono-num">vlan-&lt;slug&gt;</code> terisi otomatis.
        Di RB3011 cukup tambahkan <code class="font-mono-num">/ip/pool</code> + IP gateway sekunder di <code class="font-mono-num">vlan50-access</code> —
        <strong>tanpa perlu menambah rule firewall maupun <code class="font-mono-num">INTERNAL-NETS</code>.</strong>
      </p>
    </div>

    <div class="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <div v-for="r in roles" :key="r.id" class="card p-5">
        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <h3 class="text-base font-bold text-slate-900">{{ r.name }}</h3>
              <VlanBadge :vlan-id="r.vlan_id" :color="r.color" />
            </div>
            <p class="mt-0.5 font-mono-num text-xs text-slate-500">
              slug: {{ r.slug }} • pool: {{ r.mikrotik_ip_pool || 'default Hotspot' }} • list: {{ r.mikrotik_address_list || '-' }}<template v-if="r.subnet_cidr"> • subnet: {{ r.subnet_cidr }}</template>
            </p>
          </div>
          <div class="flex gap-1">
            <button class="rounded-lg p-1.5 text-slate-500 hover:bg-sky-50 hover:text-sky-600" @click="openEdit(r)">
              <Pencil class="h-4 w-4" />
            </button>
            <button class="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600" @click="removeRole(r)">
              <Trash2 class="h-4 w-4" />
            </button>
          </div>
        </div>

        <p class="mt-2 text-xs text-slate-600">{{ r.description || 'Tidak ada deskripsi.' }}</p>

        <div class="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-3 text-xs">
          <div>
            <p class="text-[10px] font-semibold uppercase text-slate-400">User</p>
            <p class="font-mono-num font-bold text-slate-800">{{ r.userCount }} ({{ r.onlineCount }} online)</p>
          </div>
          <div>
            <p class="text-[10px] font-semibold uppercase text-slate-400">Limit Up/Down</p>
            <p class="font-mono-num font-bold text-slate-800">{{ r.rate_limit_up || '∞' }} / {{ r.rate_limit_down || '∞' }}</p>
          </div>
          <div>
            <p class="text-[10px] font-semibold uppercase text-slate-400">Interim / Timeout</p>
            <p class="font-mono-num font-bold text-slate-800">{{ r.interim_interval }}s / {{ r.session_timeout || '∞' }}</p>
          </div>
        </div>

        <div class="mt-4">
          <p class="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Atribut FreeRADIUS (radgroupreply)
          </p>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="a in r.radiusAttributes"
              :key="a.attribute"
              class="rounded border border-slate-200 bg-slate-900 px-2 py-0.5 font-mono-num text-[10px] text-slate-100"
            >
              {{ a.attribute }} {{ a.op }} {{ a.value }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- Modal Role -->
    <div v-if="showModal" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div class="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h3 class="text-base font-bold text-slate-900">{{ editing ? 'Edit Role & VLAN' : 'Tambah Role / VLAN Baru' }}</h3>
          <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100" @click="showModal = false">
            <X class="h-5 w-5" />
          </button>
        </div>

        <form class="space-y-4 p-6" @submit.prevent="submitRole">
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label class="label-text">Nama Role *</label>
              <input v-model="form.name" required type="text" class="input-field" placeholder="Divisi Engineering" />
            </div>
            <div>
              <label class="label-text">Slug FreeRADIUS Group *</label>
              <input
                v-model="form.slug"
                required
                type="text"
                class="input-field font-mono-num"
                placeholder="engineering"
                @input="slugManuallyEdited = true"
              />
            </div>
          </div>

          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label class="label-text">VLAN ID (1–4094) *</label>
              <input v-model.number="form.vlan_id" required type="number" min="1" max="4094" class="input-field font-mono-num" />
            </div>
            <div>
              <label class="label-text">Warna Badge</label>
              <input v-model="form.color" type="color" class="h-10 w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1" />
            </div>
          </div>

          <div class="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div class="mb-2 flex items-center justify-between gap-2">
              <p class="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Pemetaan Otomatis ke FreeRADIUS &amp; MikroTik
              </p>
              <span
                class="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                :class="useCustomAdvanced ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'"
              >
                {{ useCustomAdvanced ? 'Override Manual' : 'Otomatis' }}
              </span>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <span class="rounded border border-slate-200 bg-white px-2 py-1 font-mono-num text-[11px] text-slate-700">
                <span class="text-slate-400">Nama VLAN:</span> {{ effectiveVlanName }}
              </span>
              <span class="rounded border border-slate-200 bg-white px-2 py-1 font-mono-num text-[11px] text-slate-700">
                <span class="text-slate-400">IP Pool:</span> {{ effectiveIpPool || 'default Hotspot' }}
              </span>
              <span class="rounded border border-slate-200 bg-white px-2 py-1 font-mono-num text-[11px] text-slate-700">
                <span class="text-slate-400">Address-List:</span> {{ effectiveAddressList }}
              </span>
            </div>
            <p class="mt-2 text-[11px] text-slate-500">
              <template v-if="useCustomAdvanced && form.disable_ip_pool">
                Nilai di atas mengikuti mode manual tanpa IP Pool (<code class="font-mono-num">172.16.50.0/24</code> default Hotspot).
              </template>
              <template v-else>
                Otomatis diturunkan dari <strong>VLAN ID</strong> &amp; <strong>Slug</strong>. Pastikan <code class="font-mono-num">/ip/pool</code>
                <strong class="font-mono-num">{{ effectiveIpPool }}</strong> &amp; gateway sekunder <code class="font-mono-num">.1/24</code> sudah dibuat di <code class="font-mono-num">vlan50-access</code> RB3011.
              </template>
            </p>
          </div>

          <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <label class="label-text">Limit Upload</label>
              <input v-model="form.rate_limit_up" type="text" class="input-field font-mono-num" placeholder="25M" />
            </div>
            <div>
              <label class="label-text">Limit Download</label>
              <input v-model="form.rate_limit_down" type="text" class="input-field font-mono-num" placeholder="50M" />
            </div>
            <div>
              <label class="label-text">Interim (dtk)</label>
              <input v-model.number="form.interim_interval" type="number" min="30" class="input-field font-mono-num" />
            </div>
            <div>
              <label class="label-text">Timeout (dtk)</label>
              <input v-model.number="form.session_timeout" type="number" min="0" class="input-field font-mono-num" />
            </div>
          </div>

          <div>
            <label class="label-text">Deskripsi</label>
            <input v-model="form.description" type="text" class="input-field" placeholder="Keterangan peruntukan VLAN..." />
          </div>

          <div class="rounded-xl border border-slate-200 bg-white">
            <button
              type="button"
              class="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-semibold text-slate-600 hover:bg-slate-50"
              @click="showAdvanced = !showAdvanced"
            >
              <span>Pengaturan Lanjutan (Opsional)</span>
              <ChevronDown
                class="h-4 w-4 text-slate-400 transition-transform"
                :class="showAdvanced ? 'rotate-180' : ''"
              />
            </button>

            <div v-if="showAdvanced" class="space-y-3 border-t border-slate-100 p-4">
              <div
                v-if="hasExistingMismatch"
                class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900"
              >
                Role ini memiliki nama Pool / Address-List berbeda dari pola otomatis <code class="font-mono-num">pool-vlan&lt;ID&gt;</code> / <code class="font-mono-num">vlan-&lt;slug&gt;</code>.
                Override manual diaktifkan otomatis agar pemetaan RB3011 tidak berubah. Ubah <strong>VLAN ID</strong> agar sesuai pool lalu matikan override jika ingin kembali ke mode otomatis.
              </div>

              <label class="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  v-model="useCustomAdvanced"
                  type="checkbox"
                  class="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  @change="onToggleCustomAdvanced"
                />
                Override manual Nama VLAN / IP Pool / Address-List
              </label>

              <div v-if="useCustomAdvanced" class="space-y-3">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label class="label-text">Nama VLAN</label>
                    <input v-model="form.vlan_name" type="text" class="input-field font-mono-num" :placeholder="autoVlanName" />
                  </div>
                  <div>
                    <label class="label-text">MikroTik Address-List</label>
                    <input v-model="form.mikrotik_address_list" type="text" class="input-field font-mono-num" :placeholder="autoAddressList" />
                  </div>
                  <div>
                    <label class="label-text">MikroTik IP Pool</label>
                    <input
                      v-model="form.mikrotik_ip_pool"
                      type="text"
                      class="input-field font-mono-num disabled:bg-slate-100 disabled:text-slate-400"
                      :disabled="form.disable_ip_pool"
                      :placeholder="autoIpPool"
                    />
                  </div>
                </div>

                <label class="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                  <input
                    v-model="form.disable_ip_pool"
                    type="checkbox"
                    class="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Tanpa IP Pool (pakai subnet utama Hotspot <code class="font-mono-num">172.16.50.0/24</code>)
                </label>
              </div>

              <div>
                <label class="label-text">Subnet CIDR (Catatan UI, opsional)</label>
                <input v-model="form.subnet_cidr" type="text" class="input-field font-mono-num" placeholder="10.50.40.0/24" />
              </div>
            </div>
          </div>

          <p v-if="errorMsg" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{{ errorMsg }}</p>

          <div class="flex justify-end gap-2 pt-2">
            <button type="button" class="btn-secondary" @click="showModal = false">Batal</button>
            <button type="submit" class="btn-primary" :disabled="saving">
              {{ saving ? 'Menyimpan...' : 'Simpan & Sinkronkan' }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronDown, Pencil, Plus, Trash2, X } from 'lucide-vue-next'

const { request } = useApi()
const roles = ref<any[]>([])
const showModal = ref(false)
const editing = ref<any>(null)
const saving = ref(false)
const errorMsg = ref('')
const slugManuallyEdited = ref(false)
const showAdvanced = ref(false)
const useCustomAdvanced = ref(false)
const hasExistingMismatch = ref(false)

const form = reactive({
  name: '',
  slug: '',
  vlan_id: 40,
  vlan_name: '',
  subnet_cidr: '',
  rate_limit_up: '20M',
  rate_limit_down: '50M',
  mikrotik_address_list: '',
  mikrotik_ip_pool: '',
  disable_ip_pool: false,
  interim_interval: 60,
  session_timeout: 0,
  color: '#6366f1',
  description: '',
})

const normalizedSlug = computed(() => (form.slug || '').trim().toLowerCase() || 'role')
const autoVlanName = computed(() => `VLAN${form.vlan_id || '?'}-${normalizedSlug.value.toUpperCase()}`)
const autoIpPool = computed(() => `pool-vlan${form.vlan_id || '?'}`)
const autoAddressList = computed(() => `vlan-${normalizedSlug.value}`)

const effectiveVlanName = computed(() =>
  useCustomAdvanced.value ? (form.vlan_name.trim() || autoVlanName.value) : autoVlanName.value,
)
const effectiveIpPool = computed(() => {
  if (useCustomAdvanced.value && form.disable_ip_pool) return ''
  return useCustomAdvanced.value ? (form.mikrotik_ip_pool.trim() || autoIpPool.value) : autoIpPool.value
})
const effectiveAddressList = computed(() =>
  useCustomAdvanced.value ? (form.mikrotik_address_list.trim() || autoAddressList.value) : autoAddressList.value,
)

watch(
  () => form.name,
  (val) => {
    if (editing.value || slugManuallyEdited.value) return
    form.slug = val
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
  },
)

function onToggleCustomAdvanced() {
  if (useCustomAdvanced.value) {
    if (!form.vlan_name.trim()) form.vlan_name = autoVlanName.value
    if (!form.mikrotik_address_list.trim()) form.mikrotik_address_list = autoAddressList.value
    if (!form.disable_ip_pool && !form.mikrotik_ip_pool.trim()) form.mikrotik_ip_pool = autoIpPool.value
  } else {
    form.disable_ip_pool = false
  }
}

async function loadRoles() {
  const res = await request('/api/roles')
  roles.value = res.roles || []
}

function openCreate() {
  editing.value = null
  errorMsg.value = ''
  slugManuallyEdited.value = false
  showAdvanced.value = false
  useCustomAdvanced.value = false
  hasExistingMismatch.value = false
  Object.assign(form, {
    name: '',
    slug: '',
    vlan_id: 40,
    vlan_name: '',
    subnet_cidr: '',
    rate_limit_up: '20M',
    rate_limit_down: '50M',
    mikrotik_address_list: '',
    mikrotik_ip_pool: '',
    disable_ip_pool: false,
    interim_interval: 60,
    session_timeout: 0,
    color: '#8b5cf6',
    description: '',
  })
  showModal.value = true
}

function openEdit(r: any) {
  editing.value = r
  errorMsg.value = ''
  slugManuallyEdited.value = true
  const expectedVlanName = `VLAN${r.vlan_id}-${String(r.slug || '').toUpperCase()}`
  const expectedPool = `pool-vlan${r.vlan_id}`
  const expectedAddrList = `vlan-${r.slug}`
  const isNoPool = !(r.mikrotik_ip_pool || '').trim()
  const isCustomPool = Boolean(r.mikrotik_ip_pool) && r.mikrotik_ip_pool !== expectedPool
  const isCustomAddr = Boolean(r.mikrotik_address_list) && r.mikrotik_address_list !== expectedAddrList
  const isCustomVlanName = Boolean(r.vlan_name) && r.vlan_name !== expectedVlanName
  const custom = isNoPool || isCustomPool || isCustomAddr || isCustomVlanName
  useCustomAdvanced.value = custom
  showAdvanced.value = custom
  hasExistingMismatch.value = isCustomPool || isCustomAddr
  Object.assign(form, {
    name: r.name,
    slug: r.slug,
    vlan_id: r.vlan_id,
    vlan_name: r.vlan_name || '',
    subnet_cidr: r.subnet_cidr || '',
    rate_limit_up: r.rate_limit_up || '',
    rate_limit_down: r.rate_limit_down || '',
    mikrotik_address_list: r.mikrotik_address_list || '',
    mikrotik_ip_pool: r.mikrotik_ip_pool || '',
    disable_ip_pool: isNoPool,
    interim_interval: r.interim_interval || 60,
    session_timeout: r.session_timeout || 0,
    color: r.color || '#6366f1',
    description: r.description || '',
  })
  showModal.value = true
}

async function submitRole() {
  errorMsg.value = ''
  saving.value = true
  try {
    const payload = useCustomAdvanced.value
      ? {
          ...form,
          mikrotik_ip_pool: form.disable_ip_pool ? '' : form.mikrotik_ip_pool,
          disable_ip_pool: form.disable_ip_pool,
        }
      : {
          ...form,
          vlan_name: '',
          mikrotik_address_list: '',
          mikrotik_ip_pool: '',
          disable_ip_pool: false,
        }
    if (editing.value) {
      await request(`/api/roles/${editing.value.id}`, { method: 'PUT', body: payload })
    } else {
      await request('/api/roles', { method: 'POST', body: payload })
    }
    showModal.value = false
    await loadRoles()
  } catch (err: any) {
    errorMsg.value = err.message
  } finally {
    saving.value = false
  }
}

async function removeRole(r: any) {
  if (!confirm(`Hapus role "${r.name}" (VLAN ${r.vlan_id})?`)) return
  try {
    await request(`/api/roles/${r.id}`, { method: 'DELETE' })
    await loadRoles()
  } catch (err: any) {
    alert(err.message)
  }
}

onMounted(loadRoles)
</script>
