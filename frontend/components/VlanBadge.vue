<template>
  <span
    class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium"
    :style="{
      backgroundColor: `${color || '#6366f1'}18`,
      borderColor: `${color || '#6366f1'}40`,
      color: color || '#4f46e5',
    }"
  >
    <span class="h-1.5 w-1.5 rounded-full" :style="{ backgroundColor: color || '#6366f1' }" />
    <span v-if="label">{{ label }}</span>
    <span v-if="vlanId" class="font-mono-num font-semibold">VLAN {{ vlanId }}</span>
  </span>
</template>

<script setup lang="ts">
defineProps<{
  label?: string
  vlanId?: number | null
  color?: string | null
}>()
</script>
