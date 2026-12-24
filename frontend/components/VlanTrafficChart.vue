<template>
  <div class="relative w-full" :style="{ height: `${height}px` }">
    <Bar v-if="vlans.length > 0" :data="chartData" :options="chartOptions" />
    <div v-else class="flex h-full items-center justify-center rounded-lg border border-dashed border-slate-200 text-sm text-slate-400">
      Belum ada data trafik per VLAN.
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bar } from 'vue-chartjs'
import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LinearScale,
  Tooltip,
  type ChartOptions,
} from 'chart.js'

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip, Legend)

interface VlanTrafficItem {
  roleName: string
  vlanId: number
  uploadBytes: number
  downloadBytes: number
}

const props = withDefaults(
  defineProps<{
    vlans: VlanTrafficItem[]
    height?: number
  }>(),
  { height: 280 },
)

const GB = 1024 * 1024 * 1024

const chartData = computed(() => ({
  labels: props.vlans.map((v) => `VLAN ${v.vlanId} (${v.roleName.split(' ')[0]})`),
  datasets: [
    {
      label: 'Download (GB)',
      data: props.vlans.map((v) => Number((v.downloadBytes / GB).toFixed(2))),
      backgroundColor: '#10b981',
      borderRadius: 6,
    },
    {
      label: 'Upload (GB)',
      data: props.vlans.map((v) => Number((v.uploadBytes / GB).toFixed(2))),
      backgroundColor: '#0ea5e9',
      borderRadius: 6,
    },
  ],
}))

const chartOptions: ChartOptions<'bar'> = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: {
      position: 'top',
      align: 'end',
      labels: { boxWidth: 10, usePointStyle: true, font: { size: 12 } },
    },
    tooltip: {
      callbacks: {
        label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y} GB`,
      },
    },
  },
  scales: {
    x: { grid: { display: false }, ticks: { color: '#475569', font: { size: 11 } } },
    y: {
      beginAtZero: true,
      grid: { color: '#e2e8f0' },
      ticks: { color: '#64748b', font: { size: 11 }, callback: (val) => `${val} GB` },
    },
  },
}
</script>
