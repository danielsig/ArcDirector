<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { loadPreview, menuPreview } from './menu-preview';

/**
 * One scene's preview behind the main menu, circled by the camera ({@link menuPreview}): faded in once it has drawn
 * whole. Remount (a new `key`) to switch scenes; every scene shares the one canvas.
 */
const props = defineProps<{
	sceneID:string;
}>();

const host = ref<HTMLElement | null>(null);
const shown = ref(false);
let dead = false;

onMounted(async () => {
	const scene = await loadPreview(props.sceneID).catch((err:unknown) => {
		console.error(err);
	});
	if (dead || !host.value || !scene) {
		return;
	}
	const preview = menuPreview();
	preview.mount(host.value);
	preview.start();
	await preview.show(scene);
	if (!dead) {
		shown.value = true;
	}
});

onBeforeUnmount(() => {
	dead = true;
	const preview = menuPreview();
	if (host.value?.contains(preview.canvas ?? null)) {
		preview.stop();
		preview.canvas?.remove();
	}
});
</script>

<template>
	<div ref="host" class="backdrop" :class="{ shown }" aria-hidden="true" />
</template>

<style scoped>
.backdrop {
	position: absolute;
	inset: 0;
	pointer-events: none;
	opacity: 0;
	transition: opacity var(--slow) var(--ease-out);
}

.backdrop.shown {
	opacity: 1;
}

.backdrop :deep(canvas) {
	position: absolute;
	inset: 0;
	display: block;
	width: 100%;
	height: 100%;
}
</style>
