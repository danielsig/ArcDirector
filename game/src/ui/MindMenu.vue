<script setup lang="ts">
import { computed, ref } from 'vue';
import { decisionModelName, inferenceSetup, thinksWith } from '../director/inference';
import ModelCard from './ModelCard.vue';
import ModelPopover from './ModelPopover.vue';
import { usePrefs } from './use-prefs';

/**
 * The mind behind every NPC: what they think with and what makes their quick decisions, a row on the main menu, or
 * `compact`, a small pill along the bottom of the game. It opens the model picker's card over the game.
 */
const props = withDefaults(defineProps<{
	/** The model NPCs think with, as the director resolved it; empty until it has, or with no scene running. */
	active?:string;
	compact?:boolean;
}>(), { active: '' });

const open = ref(false);
const live = usePrefs();

const name = computed(() => thinksWith(props.active || live.model));
const decider = computed(() => decisionModelName(live));
/** The browser model NPCs think with, while it downloads or loads: how far, as the picker shows it. */
const preparing = computed(() => {
	const state = live.inference === 'browser' ? inferenceSetup.models[live.browserModel] : undefined;
	return state?.progress == null ? '' : `${state.cached ? 'Loading' : 'Downloading'} ${Math.round(state.progress * 100)}%`;
});
</script>

<template>
	<div class="mind-menu" :class="{ compact, open }">
		<ModelPopover :open="open" label="The mind behind every NPC" @close="open = false">
			<ModelCard :active="active" @chosen="open = false" />
		</ModelPopover>

		<button type="button" class="trigger" :aria-expanded="open" aria-haspopup="dialog" @click="open = !open">
			<svg class="spark" viewBox="0 0 24 24" aria-hidden="true">
				<path d="M10 2.5l1.9 5.6 5.6 1.9-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9z" />
				<path d="M18.5 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" />
			</svg>
			<span class="what">
				<span v-if="!compact" class="eyebrow">The mind behind every NPC</span>
				<span class="name">
					<b>{{ name }}</b>
					<span v-if="decider" class="chip">+ {{ decider }}</span>
					<span v-if="preparing" class="chip preparing">{{ preparing }}</span>
				</span>
			</span>
			<span class="caret" aria-hidden="true">
				<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6" /></svg>
			</span>
		</button>
	</div>
</template>

<style scoped>
.mind-menu {
	font-family: var(--font);
	color: var(--ink);
}

button {
	font: inherit;
	color: inherit;
	cursor: pointer;
}

button:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

/* The main menu's row: a quiet parchment bar, as the menu's own. */
.trigger {
	width: 100%;
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 10px 16px;
	text-align: left;
	background: var(--parchment);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow);
	transition: transform var(--quick) var(--ease-out);
}

.trigger:hover,
.open .trigger {
	background: var(--parchment-deep);
	transform: translateY(-2px);
}

.trigger:active {
	transform: translateY(1px);
}

.spark {
	flex: 0 0 auto;
	width: 26px;
	height: 26px;
	fill: var(--gold-deep);
	transition: transform var(--slow) var(--ease-pop);
}

.trigger:hover .spark,
.open .spark {
	transform: rotate(18deg) scale(1.12);
}

.what {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	flex-direction: column;
	gap: 1px;
}

.eyebrow {
	font-size: 12px;
	font-weight: 700;
	letter-spacing: 0.08em;
	text-transform: uppercase;
	opacity: 0.7;
}

/* The model's name in full; the chip goes to the next line before the name is cut. */
.name {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 2px 8px;
}

.what b {
	font-size: 17px;
}

/* What makes the quick decisions, when it is not the main model: a gold chip. */
.chip {
	flex: 0 0 auto;
	padding: 2px 8px;
	font-size: 11px;
	font-weight: 700;
	letter-spacing: 0.08em;
	text-transform: uppercase;
	white-space: nowrap;
	color: var(--ink);
	background: var(--gold);
	border-radius: 999px;
}

/* A download or load under way: an ink chip, so it reads apart from the gold one. */
.chip.preparing {
	color: var(--parchment);
	background: var(--ink);
	font-variant-numeric: tabular-nums;
}

/* Points up to the panel, and flips while it is open. */
.caret {
	flex: 0 0 auto;
	display: grid;
	place-items: center;
	width: 30px;
	height: 30px;
	border: var(--line-thin) solid var(--ink);
	border-radius: 50%;
	background: var(--gold);
}

.caret svg {
	width: 18px;
	height: 18px;
	fill: none;
	stroke: var(--ink);
	stroke-width: 3;
	stroke-linecap: round;
	stroke-linejoin: round;
	transition: transform var(--slow) var(--ease-pop);
}

.open .caret svg {
	transform: rotate(180deg);
}

/* In the game: words on the world along the bottom edge, which become a parchment pill to the touch. */
.compact .trigger {
	width: auto;
	gap: 6px;
	padding: 3px 6px 3px 10px;
	color: var(--on-world);
	text-shadow: var(--on-world-edge);
	background: transparent;
	border: var(--line-thin) solid transparent;
	border-radius: 999px;
	box-shadow: none;
	opacity: 0.85;
	transition: background var(--quick) var(--ease-out), opacity var(--quick) var(--ease-out), transform var(--quick) var(--ease-out);
}

.compact .trigger:hover,
.compact.open .trigger {
	color: var(--ink);
	text-shadow: none;
	background: var(--parchment);
	border-color: var(--ink);
	box-shadow: var(--shadow);
	opacity: 1;
}

.compact .spark {
	width: 16px;
	height: 16px;
	fill: var(--gold);
	filter: drop-shadow(0 1px 0 #2a1a0c);
}

.compact .trigger:hover .spark,
.compact.open .spark {
	fill: var(--gold-deep);
	filter: none;
}

.compact .what b {
	font-size: 13px;
	white-space: nowrap;
}

.compact .name {
	flex-wrap: nowrap;
}

.compact .chip {
	padding: 1px 6px;
	font-size: 10px;
	text-shadow: none;
}

.compact .caret {
	width: 20px;
	height: 20px;
	border-width: 0;
	background: transparent;
}

.compact .caret svg {
	width: 14px;
	height: 14px;
	stroke: currentColor;
}

@media (prefers-reduced-motion: reduce) {
	.trigger,
	.spark,
	.caret svg {
		transition: none;
	}
}
</style>
