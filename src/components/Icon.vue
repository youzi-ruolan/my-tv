<script setup lang="ts">
defineOptions({ name: 'RemoteIcon' })
defineProps<{ name: string; size?: number; tint?: string }>()
</script>

<template>
  <image class="icon" :src="'/static/icons/' + name + '.svg'" mode="aspectFit"
    :style="{ width: (size || 22) + 'px', height: (size || 22) + 'px', filter: tint }" aria-hidden="true" />
</template>

<style scoped>
.icon { display: inline-block; flex-shrink: 0; vertical-align: middle; }
</style>
