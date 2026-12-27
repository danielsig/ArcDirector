<script setup lang="ts">
import type { HudModel } from './hud-model';
import MindMenu from './MindMenu.vue';
import { usePrefs } from './use-prefs';

defineProps<{
	hud:HudModel;
}>();

const live = usePrefs();
</script>

<template>
	<div v-if="live.ai" class="hud-model-name">
		<MindMenu compact :active="hud.activeModel" />
	</div>
</template>

<style scoped>
/* Along the bottom edge, under the pickup messages: on the world with no panel, like the gold count. */
.hud-model-name {
	position: absolute;
	left: 50%;
	bottom: 4px;
	transform: translateX(-50%);
	pointer-events: auto;
}
</style>
