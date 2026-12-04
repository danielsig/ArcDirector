<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { Showcase } from '../engine/Showcase';
import { preloadArt } from '../render/preload-art';

/**
 * One scene, live and circled by the camera, behind the main menu. Remount (a new `key`) to switch scenes. A scene that was shown
 * is parked in {@link Showcase.parked} when it unmounts.
 */
const props = defineProps<{
	sceneID:string;
}>();

const host = ref<HTMLElement | null>(null);
const shown = ref(false);
let game:Showcase | null = null;
let dead = false;

onMounted(async () => {
	game = Showcase.parked.get(props.sceneID) ?? null;
	Showcase.parked.delete(props.sceneID);
	if (!game) {
		try {
			await preloadArt();
		}
		catch (err) {
			console.error(err);
		}
		if (dead || !host.value) {
			return;
		}
		game = new Showcase(props.sceneID);
	}
	if (!host.value) {
		return;
	}
	game.mount(host.value);
	game.start();
	// Fade in once its art is in and shadows and lighting have settled, not mid-load.
	await game.ready;
	if (!dead) {
		shown.value = true;
	}
});

onUnmounted(() => {
	dead = true;
	if (game && shown.value) {
		game.stop();
		game.canvas?.remove();
		Showcase.parked.set(props.sceneID, game);
	}
	else {
		game?.dispose();
	}
	game = null;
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
