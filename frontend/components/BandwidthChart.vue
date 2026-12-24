<template>
  <div class="relative w-full" :style="{ height: `${height}px` }">
    <Line v-if="series.length > 0" :data="chartData" :options="chartOptions" />
    <div v-else class="flex h-full items-center justify-center rounded-lg border border-dashed border-slate-200 text-sm text-slate-400">
      Belum ada data sampel bandwidth pada rentang waktu ini.
    </div>
  </div>
</template>

<script setup lang="ts">
import { Line } from 'vue-chartjs'
import {
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  type ChartOptions,
} from 'chart.js'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler)

interface BandwidthPoint {
  timestamp: string
  uploadBps: number
  downloadBps: number
}

const props = withDefaults(
  defineProps<{
    series: BandwidthPoint[]
    height?: number
  }>(),
  { height: 280 },
)

const labels = computed(() =>
  props.series.map((p) => {
    const d = new Date(p.timestamp)
    if (Number.isNaN(d.getTime())) return p.timestamp
    return d.toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  }),
)

const chartData = computed(() => ({
  labels: labels.value,
  datasets: [
    {
      label: 'Download (Mbps)',
      data: props.series.map((p) => Number((p.downloadBps / 1_000_000).toFixed(2))),
      borderColor: '#10b981',
      backgroundColor: 'rgba(16, 185, 129, 0.14)',
      borderWidth: 2,
      tension: 0.35,
      fill: true,
      pointRadius: 2,
      pointHoverRadius: 5,
    },
    {
      label: 'Upload (Mbps)',
      data: props.series.map((p) => Number((p.uploadBps / 1_000_000).toFixed(2))),
      borderColor: '#0ea5e9',
      backgroundColor: 'rgba(14, 165, 233, 0.12)',
      borderWidth: 2,
      tension: 0.35,
      fill: true,
      pointRadius: 2,
      pointHoverRadius: 5,
    },
  ],
}))

const chartOptions: ChartOptions<'line'> = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: {
      position: 'top',
      align: 'end',
      labels: { boxWidth: 10, usePointStyle: true, font: { size: 12 } },
    },
    tooltip: {
      callbacks: {
        label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y} Mbps`,
      },
    },
  },
  scales: {
    x: {
      grid: { display: false },
      ticks: { maxTicksLimit: 8, color: '#64748b', font: { size: 11 } },
    },
    y: {
      beginAtZero: true,
      grid: { color: '#e2e8f0' },
      ticks: {
        color: '#64748b',
        font: { size: 11 },
        callback: (val) => `${val} Mbps`,
      },
    },
  },
}
</script>
