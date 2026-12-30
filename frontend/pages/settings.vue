<template>
  <div class="mx-auto max-w-4xl space-y-6">
    <!-- Status Runtime -->
    <div class="card flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <h2 class="text-sm font-bold text-slate-900">Status Sistem Backend</h2>
        <p class="mt-0.5 text-xs text-slate-500">
          Database Driver: <strong class="font-mono-num uppercase text-slate-800">{{ form.dbDriver }}</strong> •
          Mode Demo: <strong class="uppercase" :class="form.demoMode ? 'text-amber-600' : 'text-emerald-600'">{{ form.demoMode ? 'AKTIF' : 'PRODUKSI' }}</strong>
        </p>
      </div>
      <button v-if="form.demoMode" class="btn-secondary text-xs" :disabled="tickLoading" @click="runDemoTick">
        <Zap class="h-3.5 w-3.5 text-amber-500" />
        {{ tickLoading ? 'Menjalankan...' : 'Simulasikan Trafik & DNS Baru' }}
      </button>
    </div>

    <!-- AdGuard Home API -->
    <div class="card p-6">
      <div class="mb-4 flex items-center justify-between">
        <div>
          <h2 class="text-base font-bold text-slate-900">Integrasi AdGuard Home API</h2>
          <p class="text-xs text-slate-500">Backend melakukan polling querylog untuk dikorelasikan dengan IP sesi FreeRADIUS.</p>
        </div>
        <button class="btn-secondary text-xs" :disabled="testingAdguard" @click="testAdguard">
          {{ testingAdguard ? 'Menguji...' : 'Test Koneksi AdGuard' }}
        </button>
      </div>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div class="sm:col-span-2">
          <label class="label-text">URL AdGuard Home</label>
          <input v-model="form.adguardUrl" type="url" class="input-field font-mono-num" placeholder="http://adguard:80" />
        </div>
        <div>
          <label class="label-text">Username Admin AdGuard</label>
          <input v-model="form.adguardUsername" type="text" class="input-field" />
        </div>
        <div>
          <label class="label-text">Password AdGuard {{ form.hasAdguardPassword ? '(terisi — kosongkan jika tetap)' : '' }}</label>
          <input v-model="form.adguardPassword" type="password" class="input-field" placeholder="••••••••" />
        </div>
        <div>
          <label class="label-text">Interval Sinkronisasi (detik)</label>
          <input v-model.number="form.adguardSyncIntervalSec" type="number" min="10" max="600" class="input-field font-mono-num" />
        </div>
      </div>

      <p
        v-if="adguardTestMsg"
        :class="[
          'mt-3 rounded-lg border px-3 py-2 text-xs',
          adguardTestOk ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700',
        ]"
      >
        {{ adguardTestMsg }}
      </p>
    </div>

    <!-- MikroTik CoA -->
    <div class="card p-6">
      <div class="mb-4 flex items-center justify-between">
        <div>
          <h2 class="text-base font-bold text-slate-900">MikroTik RB3011UiAS-RM — RADIUS CoA (UDP 3799)</h2>
          <p class="text-xs text-slate-500">Digunakan untuk memutus sesi user seketika saat password direset atau role/VLAN berubah.</p>
        </div>
        <button class="btn-secondary text-xs" @click="testCoa">Test Paket CoA</button>
      </div>

      <label class="mb-4 flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
        <input v-model="form.mikrotikCoaEnabled" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-indigo-600" />
        Aktifkan pengiriman CoA Disconnect ke MikroTik
      </label>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label class="label-text">IP NAS MikroTik</label>
          <input v-model="form.mikrotikNasIp" type="text" class="input-field font-mono-num" placeholder="10.71.32.1" />
        </div>
        <div>
          <label class="label-text">Port CoA Incoming</label>
          <input v-model.number="form.mikrotikCoaPort" type="number" class="input-field font-mono-num" placeholder="3799" />
        </div>
        <div>
          <label class="label-text">RADIUS Secret {{ form.hasRadiusSecret ? '(terisi)' : '' }}</label>
          <input v-model="form.mikrotikRadiusSecret" type="password" class="input-field font-mono-num" placeholder="Kosongkan jika tetap" />
        </div>
      </div>

      <p v-if="coaTestMsg" class="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
        {{ coaTestMsg }}
      </p>
    </div>

    <!-- MikroTik REST API -->
    <div class="card p-6">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-base font-bold text-slate-900">MikroTik RouterOS v7 REST API (Diagnosa, Pembersihan IP/Firewall &amp; Force Disconnect)</h2>
          <p class="text-xs text-slate-500">
            Mendeteksi serta menghapus IP gateway sekunder, IP Pool, rule firewall, dan config 802.1X yang tidak terpakai
            di RB3011, sekaligus memutus sesi Hotspot &amp; connection tracking secara paksa.
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button class="btn-secondary text-xs" :disabled="testingMikrotik" @click="testMikrotik">
            {{ testingMikrotik ? 'Menguji...' : 'Test Koneksi API' }}
          </button>
          <button class="btn-secondary text-xs" :disabled="syncingLeases" @click="syncLeases">
            {{ syncingLeases ? 'Sinkron...' : 'Sync DHCP/ARP Sekarang' }}
          </button>
          <button class="btn-secondary text-xs" :disabled="diagnosingDot1x" @click="diagnoseDot1x">
            {{ diagnosingDot1x ? 'Mendiagnosa...' : 'Diagnosa & Audit RB3011' }}
          </button>
          <button class="btn-secondary text-xs" :disabled="resyncingRoles" @click="resyncRadiusRoles(false)">
            {{ resyncingRoles ? 'Menyinkron...' : 'Resync Role → RADIUS' }}
          </button>
        </div>
      </div>

      <label class="mb-4 flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
        <input v-model="form.mikrotikApiEnabled" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-indigo-600" />
        Aktifkan integrasi REST API MikroTik RouterOS v7
      </label>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label class="label-text">URL REST API MikroTik</label>
          <input v-model="form.mikrotikApiUrl" type="url" class="input-field font-mono-num" placeholder="http://10.71.32.1 atau https://10.71.32.1" />
        </div>
        <div>
          <label class="label-text">Username API</label>
          <input v-model="form.mikrotikApiUsername" type="text" class="input-field font-mono-num" placeholder="netmonitor" />
        </div>
        <div>
          <label class="label-text">Password API {{ form.hasMikrotikApiPassword ? '(terisi — kosongkan jika tetap)' : '' }}</label>
          <input v-model="form.mikrotikApiPassword" type="password" class="input-field font-mono-num" placeholder="••••••••" />
        </div>
        <div class="flex items-end pb-2">
          <label class="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
            <input v-model="form.mikrotikApiInsecureTls" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-indigo-600" />
            Izinkan sertifikat TLS self-signed (HTTPS RB3011)
          </label>
        </div>
      </div>

      <p
        v-if="mikrotikTestMsg"
        :class="[
          'mt-3 rounded-lg border px-3 py-2 text-xs',
          mikrotikTestOk ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700',
        ]"
      >
        {{ mikrotikTestMsg }}
      </p>

      <p v-if="leaseSyncMsg" class="mt-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-800">
        {{ leaseSyncMsg }}
      </p>

      <p
        v-if="resyncRolesMsg"
        :class="[
          'mt-2 rounded-lg border px-3 py-2 text-xs',
          resyncRolesOk ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700',
        ]"
      >
        {{ resyncRolesMsg }}
      </p>

      <p
        v-if="cleanupMsg"
        :class="[
          'mt-2 rounded-lg border px-3 py-2 text-xs',
          cleanupOk ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700',
        ]"
      >
        {{ cleanupMsg }}
      </p>

      <div v-if="dot1xDiag" class="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <p class="font-semibold text-slate-900">Hasil Diagnosa &amp; Audit MikroTik RB3011</p>
            <span
              :class="[
                'rounded-full px-2 py-0.5 text-[10px] font-semibold',
                diagModeMeta.className,
              ]"
            >
              {{ diagModeMeta.label }}
            </span>
          </div>
          <span
            v-if="(dot1xDiag.mode === 'hotspot' || dot1xDiag.mode === 'mixed') && dot1xDiag.summary?.ipPools?.length"
            class="font-mono-num text-[11px] text-slate-600"
          >
            IP Pool RB3011: {{ dot1xDiag.summary.ipPools.map((p: any) => p.name).join(', ') }}
          </span>
        </div>

        <div v-if="dot1xDiag.summary?.stats" class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <div class="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
            <p class="text-[10px] font-semibold uppercase text-slate-400">IP Address</p>
            <p class="font-mono-num text-sm font-bold text-slate-800">{{ dot1xDiag.summary.stats.ipAddresses }}</p>
          </div>
          <div class="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
            <p class="text-[10px] font-semibold uppercase text-slate-400">IP Pool</p>
            <p class="font-mono-num text-sm font-bold text-slate-800">{{ dot1xDiag.summary.stats.ipPools }}</p>
          </div>
          <div class="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
            <p class="text-[10px] font-semibold uppercase text-slate-400">Firewall Filter</p>
            <p class="font-mono-num text-sm font-bold text-slate-800">{{ dot1xDiag.summary.stats.firewallFilters }}</p>
          </div>
          <div class="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
            <p class="text-[10px] font-semibold uppercase text-slate-400">Firewall NAT</p>
            <p class="font-mono-num text-sm font-bold text-slate-800">{{ dot1xDiag.summary.stats.firewallNats }}</p>
          </div>
          <div class="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
            <p class="text-[10px] font-semibold uppercase text-slate-400">Addr-List Statis</p>
            <p class="font-mono-num text-sm font-bold text-slate-800">{{ dot1xDiag.summary.stats.staticAddressLists }}</p>
          </div>
          <div
            :class="[
              'rounded-lg border px-2.5 py-2',
              dot1xDiag.summary.stats.unusedCount > 0 ? 'border-amber-300 bg-amber-50' : 'border-emerald-200 bg-emerald-50',
            ]"
          >
            <p class="text-[10px] font-semibold uppercase text-slate-500">Tak Terpakai</p>
            <p
              :class="[
                'font-mono-num text-sm font-bold',
                dot1xDiag.summary.stats.unusedCount > 0 ? 'text-amber-800' : 'text-emerald-700',
              ]"
            >
              {{ dot1xDiag.summary.stats.unusedCount }}
            </p>
          </div>
        </div>

        <div
          v-if="dot1xDiag.summary?.legacyRolePools?.length"
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-amber-900"
        >
          <div>
            <p class="font-semibold">
              {{ dot1xDiag.summary.legacyRolePools.length }} Role masih menyimpan Framed-Pool lama:
              <span class="font-mono-num">{{ dot1xDiag.summary.legacyRolePools.map((r: any) => `${r.slug}→${r.ipPool}`).join(', ') }}</span>
            </p>
            <p class="mt-0.5 text-[11px] opacity-90">
              Hapus Framed-Pool lama agar Hotspot memakai 1 subnet tunggal (172.16.50.0/24) tanpa 1:1 NAT, dan pool/IP sekunder lama bisa dihapus dari RB3011.
            </p>
          </div>
          <button
            class="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
            :disabled="resyncingRoles"
            @click="resyncRadiusRoles(true)"
          >
            Hapus Framed-Pool Lama &amp; Resync Role → RADIUS
          </button>
        </div>

        <div class="space-y-2">
          <div
            v-for="(item, idx) in dot1xDiag.issues"
            :key="idx"
            :class="[
              'rounded-lg border px-3 py-2',
              item.severity === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : item.severity === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800',
            ]"
          >
            <p class="font-semibold">{{ item.title }}</p>
            <p class="mt-0.5 text-[11px] opacity-90">{{ item.detail }}</p>
            <pre
              v-if="item.fix"
              class="mt-1.5 overflow-x-auto rounded bg-slate-900 px-2.5 py-1.5 font-mono-num text-[11px] text-slate-100"
            >{{ item.fix }}</pre>
          </div>
        </div>

        <div v-if="dot1xDiag.cleanupCandidates?.length" class="space-y-2 rounded-lg border border-amber-200 bg-white p-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="font-semibold text-slate-900">
                Item Tidak Terpakai / Redundan di RB3011 ({{ dot1xDiag.cleanupCandidates.length }})
              </p>
              <p class="text-[11px] text-slate-500">
                IP utama, VLAN 10 Infra, ether10, WAN, dan rule keamanan aktif dilindungi secara otomatis.
              </p>
            </div>
            <button
              class="btn-danger text-xs"
              :disabled="cleaningMikrotik"
              @click="cleanupUnusedMikrotik"
            >
              {{ cleaningMikrotik ? 'Membersihkan...' : 'Bersihkan Semua Item Tak Terpakai di RB3011' }}
            </button>
          </div>

          <div class="max-h-80 space-y-2 overflow-y-auto pr-1">
            <div
              v-for="cand in dot1xDiag.cleanupCandidates"
              :key="`${cand.path}-${cand.id}`"
              class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span class="rounded bg-slate-800 px-1.5 py-0.5 font-mono-num text-[10px] font-semibold uppercase text-white">
                  {{ cand.category }}
                </span>
                <span class="font-mono-num font-semibold text-slate-900">{{ cand.label }}</span>
              </div>
              <p class="mt-0.5 text-[11px] text-slate-600">{{ cand.reason }}</p>
              <pre class="mt-1 overflow-x-auto rounded bg-slate-900 px-2 py-1 font-mono-num text-[10px] text-slate-100">{{ cand.command }}</pre>
            </div>
          </div>
        </div>

        <div class="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] text-indigo-900">
          <strong>Catatan UFW Ubuntu saat migrasi dari 3 pool lama ke single-subnet:</strong>
          pastikan subnet Hotspot <code class="font-mono-num">172.16.50.0/24</code> diizinkan pada port
          <code class="font-mono-num">53</code> (DNS) dan <code class="font-mono-num">3000,4000,8080/tcp</code> (akses dashboard Role MGMT).
        </div>

        <div v-if="dot1xDiag.summary?.hotspotActive?.length" class="border-t border-slate-200 pt-2">
          <p class="mb-1 font-semibold text-slate-800">Sesi Hotspot Aktif di RB3011:</p>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="(a, idx) in dot1xDiag.summary.hotspotActive"
              :key="`hs-${idx}`"
              class="rounded border border-emerald-200 bg-white px-2 py-1 font-mono-num text-[11px] text-slate-700"
            >
              {{ a.user }} • {{ a.address }} • {{ a.server }} • {{ a.uptime }}
            </span>
          </div>
        </div>
      </div>

      <p v-if="dot1xDiagError" class="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
        {{ dot1xDiagError }}
      </p>

      <details class="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
        <summary class="cursor-pointer font-semibold text-slate-900">
          Lihat snippet RouterOS v7 (User khusus REST API)
        </summary>
        <div class="mt-3">
          <p class="mb-1 font-semibold">User khusus REST API (ganti password &amp; IP server):</p>
          <pre class="overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono-num text-[11px] text-slate-100">{{ routerRestSnippet }}</pre>
        </div>
      </details>

      <div class="mt-5 flex justify-end gap-3">
        <span v-if="saveMsg" class="self-center text-xs font-medium text-emerald-600">{{ saveMsg }}</span>
        <button class="btn-primary" :disabled="saving" @click="saveSettings">
          <Save class="h-4 w-4" />
          {{ saving ? 'Menyimpan...' : 'Simpan Pengaturan' }}
        </button>
      </div>
    </div>

    <!-- Ganti Password Admin -->
    <div class="card p-6">
      <h2 class="mb-4 text-base font-bold text-slate-900">Keamanan Akun Admin Dashboard</h2>
      <form class="grid grid-cols-1 gap-4 sm:grid-cols-3" @submit.prevent="changeAdminPassword">
        <div>
          <label class="label-text">Password Saat Ini</label>
          <input v-model="pwdForm.currentPassword" required type="password" class="input-field" />
        </div>
        <div>
          <label class="label-text">Password Baru (min. 8)</label>
          <input v-model="pwdForm.newPassword" required minlength="8" type="password" class="input-field" />
        </div>
        <div class="flex items-end">
          <button type="submit" class="btn-secondary w-full">Ubah Password Admin</button>
        </div>
      </form>
      <p v-if="pwdMsg" class="mt-3 text-xs font-medium" :class="pwdOk ? 'text-emerald-600' : 'text-rose-600'">
        {{ pwdMsg }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Save, Zap } from 'lucide-vue-next'

const { request } = useApi()

const form = reactive({
  adguardUrl: '',
  adguardUsername: '',
  adguardPassword: '',
  hasAdguardPassword: false,
  adguardSyncIntervalSec: 30,
  mikrotikCoaEnabled: false,
  mikrotikNasIp: '10.71.32.1',
  mikrotikCoaPort: 3799,
  mikrotikRadiusSecret: '',
  hasRadiusSecret: false,
  mikrotikApiEnabled: false,
  mikrotikApiUrl: '',
  mikrotikApiUsername: 'netmonitor',
  mikrotikApiPassword: '',
  hasMikrotikApiPassword: false,
  mikrotikApiInsecureTls: true,
  demoMode: false,
  dbDriver: 'sqlite',
})

const saving = ref(false)
const saveMsg = ref('')
const testingAdguard = ref(false)
const adguardTestMsg = ref('')
const adguardTestOk = ref(false)
const coaTestMsg = ref('')
const testingMikrotik = ref(false)
const mikrotikTestMsg = ref('')
const mikrotikTestOk = ref(false)
const syncingLeases = ref(false)
const leaseSyncMsg = ref('')
const diagnosingDot1x = ref(false)
const dot1xDiag = ref<any>(null)
const dot1xDiagError = ref('')
const resyncingRoles = ref(false)
const resyncRolesMsg = ref('')
const resyncRolesOk = ref(false)
const cleaningMikrotik = ref(false)
const cleanupMsg = ref('')
const cleanupOk = ref(false)
const tickLoading = ref(false)

const routerRestSnippet = `/user/group add name=netmonitor-rest policy=read,write,api,rest-api
/user add name=netmonitor group=netmonitor-rest password=GantiPasswordKuat address=10.71.32.10/32`

const pwdForm = reactive({ currentPassword: '', newPassword: '' })
const pwdMsg = ref('')
const pwdOk = ref(false)

async function loadSettings() {
  const res = await request('/api/settings')
  Object.assign(form, {
    ...res.settings,
    adguardPassword: '',
    mikrotikRadiusSecret: '',
    mikrotikApiPassword: '',
  })
}

async function saveSettings() {
  saving.value = true
  saveMsg.value = ''
  try {
    const res = await request('/api/settings', {
      method: 'PUT',
      body: {
        adguardUrl: form.adguardUrl,
        adguardUsername: form.adguardUsername,
        adguardPassword: form.adguardPassword || undefined,
        adguardSyncIntervalSec: form.adguardSyncIntervalSec,
        mikrotikCoaEnabled: form.mikrotikCoaEnabled,
        mikrotikNasIp: form.mikrotikNasIp,
        mikrotikCoaPort: form.mikrotikCoaPort,
        mikrotikRadiusSecret: form.mikrotikRadiusSecret || undefined,
        mikrotikApiEnabled: form.mikrotikApiEnabled,
        mikrotikApiUrl: form.mikrotikApiUrl,
        mikrotikApiUsername: form.mikrotikApiUsername,
        mikrotikApiPassword: form.mikrotikApiPassword || undefined,
        mikrotikApiInsecureTls: form.mikrotikApiInsecureTls,
      },
    })
    saveMsg.value = res.message
    await loadSettings()
  } catch (err: any) {
    saveMsg.value = err.message
  } finally {
    saving.value = false
  }
}

async function testMikrotik() {
  testingMikrotik.value = true
  mikrotikTestMsg.value = ''
  try {
    const res = await request('/api/settings/test-mikrotik', {
      method: 'POST',
      body: {
        mikrotikApiUrl: form.mikrotikApiUrl || undefined,
        mikrotikApiUsername: form.mikrotikApiUsername || undefined,
        mikrotikApiPassword: form.mikrotikApiPassword || undefined,
        mikrotikApiInsecureTls: form.mikrotikApiInsecureTls,
      },
    })
    mikrotikTestOk.value = true
    mikrotikTestMsg.value = `Terhubung ke ${res.identity || 'MikroTik'} (${res.boardName || ''} RouterOS ${res.version || ''}).`
  } catch (err: any) {
    mikrotikTestOk.value = false
    mikrotikTestMsg.value = err.message
  } finally {
    testingMikrotik.value = false
  }
}

async function syncLeases() {
  syncingLeases.value = true
  leaseSyncMsg.value = ''
  try {
    const res = await request('/api/settings/sync-mikrotik-leases', { method: 'POST' })
    leaseSyncMsg.value = res.message
  } catch (err: any) {
    leaseSyncMsg.value = err.message
  } finally {
    syncingLeases.value = false
  }
}

const diagModeMeta = computed(() => {
  const mode = dot1xDiag.value?.mode
  if (mode === 'hotspot') return { label: 'Mode Hotspot Terpadu', className: 'bg-emerald-100 text-emerald-800' }
  if (mode === 'dot1x') return { label: 'Mode 802.1X', className: 'bg-indigo-100 text-indigo-800' }
  if (mode === 'mixed') return { label: 'Konflik: Hotspot + 802.1X', className: 'bg-rose-100 text-rose-800' }
  return { label: 'Belum Aktif', className: 'bg-amber-100 text-amber-800' }
})

async function diagnoseDot1x() {
  diagnosingDot1x.value = true
  dot1xDiag.value = null
  dot1xDiagError.value = ''
  try {
    const res = await request('/api/settings/diagnose-mikrotik', { method: 'POST' })
    dot1xDiag.value = res
  } catch (err: any) {
    dot1xDiagError.value = err.message
  } finally {
    diagnosingDot1x.value = false
  }
}

async function resyncRadiusRoles(clearLegacyPools = false) {
  if (clearLegacyPools && !confirm('Hapus Framed-Pool lama dari seluruh Role di DB & radgroupreply lalu resync ke mode single-subnet 172.16.50.0/24?')) {
    return
  }
  resyncingRoles.value = true
  resyncRolesMsg.value = ''
  try {
    const res = await request('/api/settings/resync-radius-roles', {
      method: 'POST',
      body: { clearLegacyPools },
    })
    resyncRolesOk.value = true
    resyncRolesMsg.value = res.message
    if (dot1xDiag.value) {
      await diagnoseDot1x()
    }
  } catch (err: any) {
    resyncRolesOk.value = false
    resyncRolesMsg.value = err.message
  } finally {
    resyncingRoles.value = false
  }
}

async function cleanupUnusedMikrotik() {
  const count = dot1xDiag.value?.cleanupCandidates?.length || 0
  if (count === 0) return
  if (!confirm(`Hapus ${count} item IP / Pool / Firewall / Config yang tidak terpakai dari RB3011? (Pastikan backup konfigurasi router sudah dibuat)`)) {
    return
  }
  cleaningMikrotik.value = true
  cleanupMsg.value = ''
  try {
    const res = await request('/api/settings/cleanup-mikrotik', {
      method: 'POST',
      body: {
        items: dot1xDiag.value.cleanupCandidates.map((c: any) => ({ path: c.path, id: c.id })),
      },
    })
    cleanupOk.value = !res.errors?.length
    cleanupMsg.value = res.message
    if (res.diagnosis) {
      dot1xDiag.value = res.diagnosis
    }
  } catch (err: any) {
    cleanupOk.value = false
    cleanupMsg.value = err.message
  } finally {
    cleaningMikrotik.value = false
  }
}

async function testAdguard() {
  testingAdguard.value = true
  adguardTestMsg.value = ''
  try {
    const res = await request('/api/settings/test-adguard', {
      method: 'POST',
      body: {
        adguardUrl: form.adguardUrl,
        adguardUsername: form.adguardUsername,
        adguardPassword: form.adguardPassword || undefined,
      },
    })
    adguardTestOk.value = true
    adguardTestMsg.value = `Terhubung ke AdGuard Home ${res.version || ''} (proteksi: ${res.protectionEnabled ? 'ON' : 'OFF'}).`
  } catch (err: any) {
    adguardTestOk.value = false
    adguardTestMsg.value = err.message
  } finally {
    testingAdguard.value = false
  }
}

async function testCoa() {
  coaTestMsg.value = 'Mengirim paket probe CoA...'
  try {
    const res = await request('/api/settings/test-coa', { method: 'POST' })
    coaTestMsg.value = res.note || res.message
  } catch (err: any) {
    coaTestMsg.value = err.message
  }
}

async function runDemoTick() {
  tickLoading.value = true
  try {
    const res = await request('/api/settings/demo-tick', { method: 'POST' })
    saveMsg.value = res.message
  } finally {
    tickLoading.value = false
  }
}

async function changeAdminPassword() {
  pwdMsg.value = ''
  try {
    const res = await request('/api/auth/change-password', {
      method: 'POST',
      body: { ...pwdForm },
    })
    pwdOk.value = true
    pwdMsg.value = res.message
    pwdForm.currentPassword = ''
    pwdForm.newPassword = ''
  } catch (err: any) {
    pwdOk.value = false
    pwdMsg.value = err.message
  }
}

onMounted(loadSettings)
</script>
