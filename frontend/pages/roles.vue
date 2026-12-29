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
        <strong>Mode Hotspot Terpadu (Opsi 3 — <code class="font-mono-num">vlan50-access</code>):</strong>
        Pada topologi 2 VLAN (<code class="font-mono-num">vlan10-mgmt</code> ID <code class="font-mono-num">10</code> &amp;
        <code class="font-mono-num">vlan50-access</code> ID <code class="font-mono-num">50</code>),
        <strong>VLAN ID (<code class="font-mono-num">10</code>, <code class="font-mono-num">20</code>, <code class="font-mono-num">99</code>) tidak perlu diubah ke <code class="font-mono-num">50</code>.</strong>
        Yang wajib cocok dengan MikroTik RB3011 adalah <strong>MikroTik IP Pool (<code class="font-mono-num">Framed-Pool</code>)</strong>
        (<code class="font-mono-num">pool-vlan10</code>, <code class="font-mono-num">pool-vlan20</code>, <code class="font-mono-num">pool-vlan99</code>)
        dan <strong>MikroTik Address-List</strong> (<code class="font-mono-num">vlan-mgmt</code>, <code class="font-mono-num">vlan-bod</code>, <code class="font-mono-num">vlan-guest</code>).
      </p>
      <p class="mt-1 text-[11px] text-indigo-800/90">
        Catatan: jika memakai mode 802.1X murni (<code class="font-mono-num">dot1x</code>) tanpa Hotspot, barulah VLAN ID setiap Role wajib cocok dengan VLAN + DHCP Server aktif di RB3011.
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
              slug: {{ r.slug }} • subnet: {{ r.subnet_cidr || '-' }} • pool: {{ r.mikrotik_ip_pool || '-' }}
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
              <input v-model="form.slug" required type="text" class="input-field font-mono-num" placeholder="engineering" />
            </div>
          </div>

          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label class="label-text">VLAN ID (1–4094) *</label>
              <input v-model.number="form.vlan_id" required type="number" min="1" max="4094" class="input-field font-mono-num" />
            </div>
            <div>
              <label class="label-text">Nama VLAN</label>
              <input v-model="form.vlan_name" type="text" class="input-field font-mono-num" placeholder="VLAN40-ENG" />
            </div>
            <div>
              <label class="label-text">Warna Badge</label>
              <input v-model="form.color" type="color" class="h-10 w-full cursor-pointer rounded-lg border border-slate-300 bg-white p-1" />
            </div>
          </div>

          <div>
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label class="label-text">Subnet CIDR</label>
                <input v-model="form.subnet_cidr" type="text" class="input-field font-mono-num" placeholder="10.50.40.0/24" />
              </div>
              <div>
                <label class="label-text">MikroTik Address-List</label>
                <input v-model="form.mikrotik_address_list" type="text" class="input-field font-mono-num" placeholder="vlan-eng" />
              </div>
              <div>
                <label class="label-text">MikroTik IP Pool (Framed-Pool)</label>
                <input v-model="form.mikrotik_ip_pool" type="text" class="input-field font-mono-num" placeholder="pool-vlan40" />
              </div>
            </div>
            <p class="mt-1.5 text-[11px] text-slate-500">
              Pada mode Hotspot terpadu, MikroTik memakai <code class="font-mono-num">Framed-Pool</code> +
              <code class="font-mono-num">Mikrotik-Address-List</code> agar user otomatis ditempatkan ke subnet &amp; kebijakan firewall sesuai Role tanpa memilih VLAN sendiri.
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
import { Pencil, Plus, Trash2, X } from 'lucide-vue-next'

const { request } = useApi()
const roles = ref<any[]>([])
const showModal = ref(false)
const editing = ref<any>(null)
const saving = ref(false)
const errorMsg = ref('')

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
  interim_interval: 60,
  session_timeout: 0,
  color: '#6366f1',
  description: '',
})

async function loadRoles() {
  const res = await request('/api/roles')
  roles.value = res.roles || []
}

function openCreate() {
  editing.value = null
  errorMsg.value = ''
  Object.assign(form, {
    name: '',
    slug: '',
    vlan_id: 40,
    vlan_name: '',
    subnet_cidr: '10.50.40.0/24',
    rate_limit_up: '20M',
    rate_limit_down: '50M',
    mikrotik_address_list: 'vlan-new',
    mikrotik_ip_pool: 'pool-vlan40',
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
    if (editing.value) {
      await request(`/api/roles/${editing.value.id}`, { method: 'PUT', body: { ...form } })
    } else {
      await request('/api/roles', { method: 'POST', body: { ...form } })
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
