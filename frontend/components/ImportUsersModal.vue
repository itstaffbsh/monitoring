<template>
  <div v-if="open" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
    <div class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
      <div class="sticky top-0 flex items-center justify-between border-b border-slate-100 bg-white px-6 py-4">
        <div>
          <h3 class="text-base font-bold text-slate-900">Import User dari Excel / CSV</h3>
          <p class="text-xs text-slate-500">Tambahkan banyak user sekaligus dengan 1 pilihan Role/VLAN dan 1 password bersama.</p>
        </div>
        <button class="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" @click="close">
          <X class="h-5 w-5" />
        </button>
      </div>

      <form v-if="!importResult" class="space-y-4 p-6" @submit.prevent="submitImport">
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-900">
          <div>
            <p class="font-semibold">Format yang didukung: <code class="font-mono-num">.xlsx</code>, <code class="font-mono-num">.csv</code>, <code class="font-mono-num">.tsv</code> (maks. 5 MB / 1000 user)</p>
            <p class="mt-0.5 text-[11px] text-indigo-800/90">
              Kolom wajib: <strong>Email</strong> (dan <strong>Nama Lengkap</strong>). Opsional: Departemen, Catatan.
            </p>
          </div>
          <button
            type="button"
            class="btn-secondary shrink-0 px-3 py-1.5 text-xs"
            :disabled="downloadingTemplate"
            @click="downloadTemplate"
          >
            <Download class="h-3.5 w-3.5" />
            {{ downloadingTemplate ? 'Mengunduh...' : 'Download Template (.xlsx)' }}
          </button>
        </div>

        <div>
          <label class="label-text">File Excel / CSV *</label>
          <div
            class="mt-1 flex cursor-pointer items-center justify-between gap-3 rounded-xl border-2 border-dashed px-4 py-4 transition"
            :class="selectedFile ? 'border-emerald-300 bg-emerald-50/50' : 'border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/30'"
            @click="triggerFilePicker"
          >
            <input
              ref="fileInputRef"
              type="file"
              accept=".xlsx,.csv,.tsv"
              class="hidden"
              @change="onFileChange"
            />
            <div class="flex min-w-0 items-center gap-3">
              <div
                class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
                :class="selectedFile ? 'bg-emerald-100 text-emerald-700' : 'bg-white text-slate-500 ring-1 ring-slate-200'"
              >
                <FileSpreadsheet class="h-5 w-5" />
              </div>
              <div class="min-w-0">
                <p v-if="selectedFile" class="truncate text-sm font-semibold text-slate-900">{{ selectedFile.name }}</p>
                <p v-else class="text-sm font-semibold text-slate-700">Klik untuk memilih file Excel / CSV</p>
                <p class="text-[11px] text-slate-500">
                  {{ selectedFile ? formatFileSize(selectedFile.size) : 'File .xls (Excel 97-2003) harap simpan ulang sebagai .xlsx' }}
                </p>
              </div>
            </div>
            <button
              v-if="selectedFile"
              type="button"
              class="rounded-lg p-1.5 text-slate-400 hover:bg-white hover:text-rose-600"
              title="Hapus file terpilih"
              @click.stop="clearFile"
            >
              <X class="h-4 w-4" />
            </button>
          </div>
        </div>

        <div>
          <label class="label-text">Role &amp; Alokasi VLAN untuk Semua User *</label>
          <select v-model.number="roleId" required class="input-field">
            <option v-for="r in roles" :key="r.id" :value="r.id">
              {{ r.name }} → VLAN {{ r.vlan_id }} ({{ r.rate_limit_up || '-' }}/{{ r.rate_limit_down || '-' }})
            </option>
          </select>
        </div>

        <div>
          <label class="label-text">Password untuk Semua User *</label>
          <div class="flex gap-2">
            <input
              v-model="password"
              type="text"
              required
              minlength="6"
              maxlength="64"
              class="input-field font-mono-num"
              placeholder="Minimal 6 karakter..."
            />
            <button type="button" class="btn-secondary shrink-0 text-xs" @click="generateRandomPassword">
              <RefreshCw class="h-3.5 w-3.5" />
              Acak
            </button>
          </div>
          <p class="mt-1 text-[11px] text-slate-500">
            Role dan password di atas akan diterapkan ke seluruh user hasil import.
          </p>
        </div>

        <p v-if="errorMsg" class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {{ errorMsg }}
        </p>

        <div class="flex justify-end gap-2 pt-2">
          <button type="button" class="btn-secondary" @click="close">Batal</button>
          <button type="submit" class="btn-primary" :disabled="uploading || !selectedFile">
            <Upload class="h-4 w-4" />
            {{ uploading ? 'Mengimport...' : 'Import & Sinkronkan' }}
          </button>
        </div>
      </form>

      <div v-else class="space-y-4 p-6">
        <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p class="text-sm font-bold text-emerald-900">
            {{ importResult.createdCount }} User Berhasil Diimport
            <span v-if="importResult.skippedCount > 0" class="font-normal text-emerald-800">
              • {{ importResult.skippedCount }} baris dilewati
            </span>
          </p>
          <p class="mt-0.5 text-xs text-emerald-700">
            Role: <strong>{{ importResult.role.name }}</strong> (VLAN {{ importResult.role.vlanId }})
            • Total baris dibaca: {{ importResult.totalRows }}
          </p>
          <div class="mt-3 flex items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 ring-1 ring-emerald-200">
            <div class="min-w-0">
              <p class="text-[10px] font-semibold uppercase text-slate-400">Password Bersama</p>
              <span class="select-all font-mono-num text-sm font-bold text-slate-900">{{ importResult.sharedPassword }}</span>
            </div>
            <button type="button" class="btn-secondary shrink-0 px-3 py-1 text-xs" @click="copyPassword">
              <Copy class="h-3.5 w-3.5" />
              {{ copiedPwd ? 'Tersalin!' : 'Copy' }}
            </button>
          </div>
        </div>

        <div v-if="importResult.created?.length" class="max-h-56 overflow-y-auto rounded-xl border border-slate-200">
          <table class="min-w-full divide-y divide-slate-200 text-xs">
            <thead class="sticky top-0 bg-slate-50 text-left font-semibold uppercase text-slate-500">
              <tr>
                <th class="px-4 py-2">Nama</th>
                <th class="px-4 py-2">Email</th>
                <th class="px-4 py-2">Departemen</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="u in importResult.created" :key="u.id" class="hover:bg-slate-50">
                <td class="px-4 py-2 font-medium text-slate-900">{{ u.fullName }}</td>
                <td class="px-4 py-2 font-mono-num text-slate-600">{{ u.email }}</td>
                <td class="px-4 py-2 text-slate-500">{{ u.department || '-' }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="importResult.skipped?.length" class="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
          <p class="mb-2 text-xs font-bold text-amber-900">Baris Dilewati ({{ importResult.skipped.length }})</p>
          <div class="max-h-40 overflow-y-auto rounded-lg border border-amber-200 bg-white">
            <table class="min-w-full divide-y divide-amber-100 text-[11px]">
              <thead class="sticky top-0 bg-amber-50 text-left font-semibold uppercase text-amber-800">
                <tr>
                  <th class="px-3 py-1.5">Baris</th>
                  <th class="px-3 py-1.5">Email</th>
                  <th class="px-3 py-1.5">Alasan</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-amber-100">
                <tr v-for="(s, idx) in importResult.skipped" :key="`${s.rowNumber}-${idx}`">
                  <td class="px-3 py-1.5 font-mono-num text-slate-600">#{{ s.rowNumber }}</td>
                  <td class="px-3 py-1.5 font-mono-num text-slate-700">{{ s.email || s.fullName || '-' }}</td>
                  <td class="px-3 py-1.5 text-amber-800">{{ s.reason }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <button type="button" class="btn-secondary" @click="resetForm">Import Lagi</button>
          <button type="button" class="btn-primary" @click="close">Selesai</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Copy, Download, FileSpreadsheet, RefreshCw, Upload, X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  roles: any[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'imported'): void
}>()

const { request, downloadFile } = useApi()
const fileInputRef = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const roleId = ref(0)
const password = ref('')
const uploading = ref(false)
const downloadingTemplate = ref(false)
const errorMsg = ref('')
const copiedPwd = ref(false)
const importResult = ref<any>(null)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      resetForm()
      if (!roleId.value && props.roles.length > 0) {
        roleId.value = props.roles[0].id
      }
    }
  },
)

function resetForm() {
  selectedFile.value = null
  if (fileInputRef.value) fileInputRef.value.value = ''
  password.value = ''
  errorMsg.value = ''
  copiedPwd.value = false
  importResult.value = null
  if (props.roles.length > 0) {
    roleId.value = props.roles[0].id
  }
}

function triggerFilePicker() {
  fileInputRef.value?.click()
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] || null
  errorMsg.value = ''
  selectedFile.value = file
}

function clearFile() {
  selectedFile.value = null
  if (fileInputRef.value) fileInputRef.value.value = ''
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function generateRandomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const buf = new Uint8Array(10)
  crypto.getRandomValues(buf)
  password.value = Array.from(buf, (b) => chars[b % chars.length]).join('')
}

async function downloadTemplate() {
  downloadingTemplate.value = true
  errorMsg.value = ''
  try {
    await downloadFile('/api/users/import/template', {}, 'template-import-user.xlsx')
  } catch (err: any) {
    errorMsg.value = err.message || 'Gagal mengunduh template.'
  } finally {
    downloadingTemplate.value = false
  }
}

async function submitImport() {
  if (!selectedFile.value) {
    errorMsg.value = 'Pilih file Excel (.xlsx) atau CSV terlebih dahulu.'
    return
  }
  if (!roleId.value) {
    errorMsg.value = 'Pilih Role / VLAN terlebih dahulu.'
    return
  }
  if (password.value.length < 6) {
    errorMsg.value = 'Password minimal 6 karakter.'
    return
  }

  uploading.value = true
  errorMsg.value = ''
  try {
    const fd = new FormData()
    fd.append('file', selectedFile.value)
    fd.append('role_id', String(roleId.value))
    fd.append('password', password.value)

    const res = await request('/api/users/import', {
      method: 'POST',
      body: fd,
    })
    importResult.value = res
    if (res.createdCount > 0) {
      emit('imported')
    }
  } catch (err: any) {
    errorMsg.value = err.message || 'Gagal mengimport user.'
  } finally {
    uploading.value = false
  }
}

async function copyPassword() {
  if (!importResult.value?.sharedPassword) return
  await navigator.clipboard.writeText(importResult.value.sharedPassword)
  copiedPwd.value = true
  setTimeout(() => {
    copiedPwd.value = false
  }, 2000)
}

function close() {
  emit('close')
}
</script>
