<template>
  <div class="card flex items-start justify-between p-5">
    <div class="min-w-0">
      <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">{{ title }}</p>
      <p class="mt-2 truncate font-mono-num text-2xl font-bold text-slate-900">{{ value }}</p>
      <p v-if="subtitle" class="mt-1 truncate text-xs text-slate-500">{{ subtitle }}</p>
    </div>
    <div
      class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
      :class="iconBgClass"
    >
      <slot name="icon" />
    </div>
  </div>
</template>

<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    title: string
    value: string | number
    subtitle?: string
    tone?: 'indigo' | 'emerald' | 'sky' | 'rose' | 'amber' | 'slate'
  }>(),
  { tone: 'indigo', subtitle: '' },
)

const iconBgClass = computed(() => {
  const map: Record<string, string> = {
    indigo: 'bg-indigo-50 text-indigo-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    sky: 'bg-sky-50 text-sky-600',
    rose: 'bg-rose-50 text-rose-600',
    amber: 'bg-amber-50 text-amber-600',
    slate: 'bg-slate-100 text-slate-600',
  }
  return map[props.tone] || map.indigo
})
</script>
