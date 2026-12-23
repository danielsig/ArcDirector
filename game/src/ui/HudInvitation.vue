<script setup lang="ts">
import { inject } from 'vue';
import type { HudModel } from './hud-model';
import { sessionKey } from './session-key';

defineProps<{
	hud:HudModel;
}>();

const session = inject(sessionKey);
</script>

<template>
	<section class="hud-invitation" aria-labelledby="hud-invitation-title" @keydown.stop @keydown.esc="hud.sayOpen = false">
		<h2 id="hud-invitation-title">What shall we build?</h2>
		<p>Say it below, or begin with one of these.</p>
		<ul>
			<li v-for="text in hud.starters" :key="text">
				<button type="button" class="glass-btn" @click="session?.say(text)">{{ text }}</button>
			</li>
		</ul>
	</section>
</template>

<style scoped>
/* What a scene with `starters` opens with: a large line in the middle of the world, and requests to click, in the glass of the talk (HudAgent). */
.hud-invitation {
	position: absolute;
	z-index: var(--z-overlay);
	top: calc(50% - 60px);
	left: 50%;
	transform: translate(-50%, -50%);
	/* The padding is room for the buttons' shadows, which a scrolling box clips at its edge. */
	width: min(calc((min(748px, 92vw) + 80px) * 1.15), 98vw);
	max-height: calc(100% - 140px);
	padding: 40px;
	overflow-y: auto;
	font-family: var(--font);
	text-align: center;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
	pointer-events: auto;
	animation: appear 420ms var(--ease-out);
}

h2 {
	margin: 0;
	font-size: clamp(30px, 6vw, 54px);
	font-weight: 700;
	line-height: 1.1;
}

p {
	margin: 8px 0 20px;
	font-size: 16px;
}

ul {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(322px, 100%), 1fr));
	gap: 10px;
	margin: 0;
	padding: 2px;
	list-style: none;
}

button {
	width: 100%;
	height: 100%;
	min-height: 52px;
	padding: 11px 16px;
	font-size: 15px;
	line-height: 1.35;
	text-align: left;
	border-radius: 16px;
	box-shadow: 0 10px 34px rgba(10, 6, 14, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08);
	transition: border-color var(--quick), transform var(--quick);
}

button:hover,
button:focus-visible {
	transform: translateY(-1px);
}

@keyframes appear {
	from {
		opacity: 0;
	}
}

@media (prefers-reduced-motion: reduce) {
	.hud-invitation {
		animation: none;
	}
}
</style>
