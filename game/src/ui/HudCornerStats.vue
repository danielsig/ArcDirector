<script setup lang="ts">
import { fmtMem, type HudModel } from './hud-model';
import { usePrefs } from './use-prefs';

defineProps<{
	hud:HudModel;
}>();

const live = usePrefs();
</script>

<template>
	<div v-if="live.cornerStats" class="hud-corner-stats">{{ hud.fps }} FPS · {{ fmtMem(hud.graphicsMemory) }}</div>
</template>

<style scoped>
/* In the strip above the Menu button, right edges aligned with it, over the pause menu's backdrop as the button is. */
.hud-corner-stats {
	position: absolute;
	z-index: var(--z-menu);
	top: 1px;
	right: 16px;
	font-family: ui-monospace, "Cascadia Code", monospace;
	font-size: 11px;
	line-height: 14px;
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
	color: #f0e6c8;
	text-shadow: 0 1px 0 #1a1208, 0 0 4px #000;
	pointer-events: none;
}
</style>
