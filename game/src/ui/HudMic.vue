<script setup lang="ts">
import { computed } from 'vue';
import type { HudModel } from './hud-model';

const props = defineProps<{
	hud:HudModel;
}>();

/** What the banner says in each phase of speaking aloud. */
const WORDS = { opening: 'Wait…', listening: 'Speak now', hearing: 'Hearing…' } as const;

/** The loudness bar's width: a quiet voice already moves it well, a shout fills it. */
const bar = computed(() => `${Math.min(100, Math.sqrt(props.hud.micLevel * 8) * 100)}%`);
</script>

<template>
	<div v-if="hud.micPhase" class="hud-mic" :class="hud.micPhase" role="status" aria-live="assertive">
		<span class="dot" />
		<span class="words">{{ WORDS[hud.micPhase] }}</span>
		<span v-if="hud.micPhase === 'listening'" class="meter"><span class="fill" :style="{ width: bar }" /></span>
	</div>
</template>

<style scoped>
.hud-mic {
	position: absolute;
	left: 50%;
	/* Over the say box, which sits above the AI log drawer. */
	bottom: max(150px, calc(var(--ai-log-height, 0px) + 90px));
	transform: translateX(-50%);
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 10px 20px;
	font-family: var(--font);
	font-size: 22px;
	font-weight: 700;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: 999px;
	box-shadow: var(--shadow);
	pointer-events: none;
	z-index: 30;
}

/* A tap of the talk key opens the say box: it shows nothing unless the key is held. */
.hud-mic.opening {
	opacity: 0;
	animation: appear 0.12s 0.28s forwards;
}

.dot {
	width: 16px;
	height: 16px;
	border-radius: 50%;
	background: var(--ink-soft);
}

.opening .dot {
	background: #d8a020;
	animation: blink 0.5s infinite alternate;
}

.listening {
	border-color: #b8261e;
	background: #fff4ec;
}

.listening .dot {
	background: #d8261e;
	box-shadow: 0 0 0 0 rgb(216 38 30 / 60%);
	animation: pulse 1s infinite;
}

.hearing .dot {
	border: 3px solid var(--ink-soft);
	border-top-color: transparent;
	background: none;
	animation: spin 0.8s linear infinite;
}

.meter {
	width: 120px;
	height: 10px;
	border: var(--line-thin) solid var(--ink);
	border-radius: 5px;
	overflow: hidden;
	background: var(--parchment-deep);
}

.fill {
	display: block;
	height: 100%;
	background: #2f9a3a;
	transition: width 0.06s linear;
}

@keyframes appear {
	to { opacity: 1; }
}

@keyframes blink {
	to { opacity: 0.25; }
}

@keyframes pulse {
	to { box-shadow: 0 0 0 10px rgb(216 38 30 / 0%); }
}

@keyframes spin {
	to { transform: rotate(360deg); }
}
</style>
