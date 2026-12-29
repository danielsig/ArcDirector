<script setup lang="ts">
import { computed } from 'vue';
import { ArcFormat, type HttpLoadConfig } from 'arc-director';
import { BROWSER_AUTO } from '../director/inference';
import {
	AUTO,
	LOAD_PREFS,
	MAX_PARALLEL_THINKERS,
	REASONING_PREFS,
	REASONING_BUDGETS,
	loadLabel,
	nudgeLoad,
	nudgeReasoningBudget,
	reasoningLabel,
	type InferenceKind,
	type LoadPref,
	type Prefs,
	type ReasoningPref,
} from '../prefs';
import AutoReset from './AutoReset.vue';
import type { HudModelOption, SettingsDraft } from './hud-model';
import HudSwitch from './HudSwitch.vue';
import { usePrefs } from './use-prefs';

/**
 * The settings of the model NPCs think with: how it reasons, or how it is loaded. A change is a draft, marked gold,
 * until the picker's button applies it.
 */
const props = defineProps<{
	page:'reasoning' | 'loading';
	/** Where NPCs think, as picked. */
	inference:InferenceKind;
	/** The model NPCs think with, as LM Studio lists it; undefined in the browser, or until it has. */
	model?:HudModelOption;
}>();

/** Settings changed here and not applied yet. */
const draft = defineModel<SettingsDraft>('draft', { required: true });

const live = usePrefs();
const onLMStudio = computed(() => props.inference === 'lmstudio');

type Drafted = keyof SettingsDraft;

/** A setting as it will be: changed here, else as the menu has it. */
function value<K extends Drafted>(key:K):Prefs[K] {
	return (draft.value[key] ?? live[key]) as Prefs[K];
}

function set<K extends Drafted>(key:K, n:Prefs[K]):void {
	draft.value = { ...draft.value, [key]: n };
}

function isChanged(key:Drafted):boolean {
	return value(key) !== live[key];
}

/** The levels its model has: every one until LM Studio says. */
const efforts = computed(() => REASONING_PREFS.filter((effort) => effort && (!props.model || props.model.reasoning?.includes(effort))));
/** Reasoning cannot be turned off: the model would reason as it does by default, and be cut short. */
const isAlwaysReasoning = computed(() => !!props.model?.reasoning && !props.model.reasoning.includes('off'));
/** The level picked, where the model has it; it reasons on Auto without. */
const effort = computed(() => (efforts.value.includes(value('reasoningEffort')) ? value('reasoningEffort') : ''));

const EFFORT_LABELS:{ readonly [effort in ReasoningPref]:string } = { '': 'Auto', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' };

/** `start`: what stepping off Auto starts from with no loaded model to say. */
const ROWS:{ readonly [loadPref in LoadPref]:{ name:string; title:string; loaded:keyof HttpLoadConfig; start:number } } = {
	contextLength: { name: 'Context window', title: 'How many tokens the model holds', loaded: 'contextLength', start: 8192 },
	maxParallel: { name: 'Parallel thinkers', title: 'How many NPCs think at once', loaded: 'parallel', start: 4 },
	numExperts: { name: 'Experts', title: 'How many of the model’s experts run on each token', loaded: 'numExperts', start: 8 },
	evalBatchSize: { name: 'Evaluation batch', title: 'Prompt tokens taken in at a time', loaded: 'evalBatchSize', start: 512 },
	physicalBatchSize: { name: 'Physical batch', title: 'Prompt tokens the GPU computes at a time', loaded: 'physicalBatchSize', start: 512 },
	contextCheckpoints: { name: 'Context checkpoints', title: 'Points in a prompt LM Studio keeps the state of, to go back to', loaded: 'contextCheckpoints', start: 32 },
};

/** What sharing the context means: LM Studio's slots share one pool, the browser's an even part each. */
const SHARED_POOL = "The prompts and replies of all NPCs thinking at the same time must fit in it together. If they don't, all of those thoughts fail: raise the limit, or lower parallel thinkers. With Unified KV Cache off in LM Studio, each thinker instead gets the whole limit to itself, for more memory.";
const SHARED_EVENLY = 'Each parallel thinker gets an even part of it, so its prompt and reply must fit in that part: raise the limit, or lower parallel thinkers.';

/** The settings this model takes. */
const rows = computed(() => LOAD_PREFS.filter((key) => {
	if (key === 'contextLength' || key === 'maxParallel') {
		return true;
	}
	return onLMStudio.value && props.model?.isLlamaCPP !== false && (key !== 'numExperts' || !!props.model?.isMixtureOfExperts);
}));

/** What a setting on Auto is loaded as, when that is known. */
function loadedValue(key:LoadPref):number | undefined {
	const n = onLMStudio.value ? props.model?.loadedConfig?.[ROWS[key].loaded] : BROWSER_AUTO[key];
	return typeof n === 'number' ? n : undefined;
}

function label(key:LoadPref):string {
	const n = value(key);
	const loaded = loadedValue(key);
	return n === AUTO && loaded !== undefined ? `Auto · ${loadLabel(key, loaded)}` : loadLabel(key, n);
}

function most(key:LoadPref):number {
	return key === 'contextLength' ? props.model?.maxContextLength ?? Infinity
		: key === 'maxParallel' ? MAX_PARALLEL_THINKERS[props.inference] ?? MAX_PARALLEL_THINKERS.llama ?? Infinity : Infinity;
}

/** What it is a step up or down; from Auto, a step from what it is loaded as. */
function stepped(key:LoadPref, up:boolean):number {
	return nudgeLoad(key, value(key) || loadedValue(key) || ROWS[key].start, up, most(key));
}

function onRange(ev:Event):number {
	return Number((ev.target as HTMLInputElement).value);
}
</script>

<template>
	<div class="mind-settings">
		<template v-if="page === 'reasoning'">
			<div class="set">
				<span class="name" title="How many tokens an NPC may reason before it must answer from its reasoning so far">Reasoning budget</span>
				<div class="stepper">
					<button type="button" aria-label="Less" :disabled="value('reasoningBudget') === REASONING_BUDGETS[0]" @click="set('reasoningBudget', nudgeReasoningBudget(value('reasoningBudget'), -1))">−</button>
					<span :class="{ changed: isChanged('reasoningBudget') }">{{ reasoningLabel(value('reasoningBudget')) }}</span>
					<button type="button" aria-label="More" :disabled="value('reasoningBudget') === REASONING_BUDGETS[REASONING_BUDGETS.length - 1]" @click="set('reasoningBudget', nudgeReasoningBudget(value('reasoningBudget'), 1))">+</button>
				</div>
			</div>
			<p v-if="value('reasoningBudget') === 0 && isAlwaysReasoning" class="tip">This model cannot turn its reasoning off. Give it a small budget instead.</p>
			<div v-if="onLMStudio" class="set" :class="{ dim: !efforts.length || value('reasoningBudget') === 0 }">
				<span class="name" title="How hard the model reasons. Auto is low, where it has that">Reasoning level</span>
				<AutoReset v-if="efforts.length" :auto="!effort || value('reasoningBudget') === 0" @reset="set('reasoningEffort', '')" />
				<select
					v-if="efforts.length"
					aria-label="Reasoning level"
					:class="{ changed: isChanged('reasoningEffort') }"
					:value="effort"
					:disabled="value('reasoningBudget') === 0"
					@change="set('reasoningEffort', ($event.target as HTMLSelectElement).value as ReasoningPref)"
				>
					<option v-for="level in (['', ...efforts] as const)" :key="level" :value="level">{{ EFFORT_LABELS[level] }}</option>
				</select>
				<span v-else class="readout">This model has no levels</span>
			</div>
			<label class="set">
				<span class="name" title="How freely NPCs pick each word. 0 always takes the likeliest, which can repeat itself forever. Gemma is made for 1 and Qwen for 0.6; past 1, replies get wild.">Temperature</span>
				<input :value="value('temperature')" type="range" min="0" max="2" step="0.05" @input="set('temperature', onRange($event))">
				<span class="readout" :class="{ changed: isChanged('temperature') }">{{ value('temperature').toFixed(2) }}</span>
			</label>
			<label class="set">
				<span class="name">Arc format</span>
				<select
					:value="value('arcFormat')"
					:class="{ changed: isChanged('arcFormat') }"
					title="How NPCs write their Arc: as text held to its form where the server can (else as ArcJSON), as JSON held to its form, or as text nothing holds"
					@change="set('arcFormat', ($event.target as HTMLSelectElement).value as Prefs['arcFormat'])"
				>
					<option :value="ArcFormat.ArcText">ArcText</option>
					<option :value="ArcFormat.ArcJSON">ArcJSON</option>
					<option :value="ArcFormat.Unconstrained">Unconstrained</option>
				</select>
			</label>
			<p v-if="value('arcFormat') !== ArcFormat.ArcText" class="tip">
				&ldquo;ArcText&rdquo; is the recommended Arc format. It keeps NPCs from writing plans the game can't read, so they don't waste time correcting their mistakes.
			</p>
			<div class="set" :class="{ dim: value('maxParallel') === 1 }">
				<span class="name" :title="value('maxParallel') === 1 ? 'Only matters with more than one parallel thinker' : 'Start NPCs’ thoughts together once the model is free'">Wait for idle</span>
				<HudSwitch :on="value('batchThoughts')" :disabled="value('maxParallel') === 1" @toggle="set('batchThoughts', !value('batchThoughts'))" />
			</div>
			<p v-if="!value('batchThoughts') && value('maxParallel') !== 1" class="tip">
				We recommend keeping this on. When it's off, NPCs pause their thinking every time a new NPC starts thinking.
			</p>
			<p v-else-if="onLMStudio && value('reasoningBudget') !== 0" class="tip boxed">
				Set LM Studio's own <i>Reasoning Budget</i> too (the model's settings, <i>Inference</i>), so its reasoning ends on its own instead of being cut off.
			</p>
		</template>
		<template v-else>
			<div v-for="key in rows" :key="key" class="cell">
				<div class="set">
					<span class="name" :title="ROWS[key].title">{{ ROWS[key].name }}</span>
					<AutoReset :auto="value(key) === AUTO" @reset="set(key, AUTO)" />
					<div class="stepper">
						<button type="button" aria-label="Less" :disabled="stepped(key, false) === value(key)" @click="set(key, stepped(key, false))">−</button>
						<span :class="{ changed: isChanged(key) }">{{ label(key) }}</span>
						<button type="button" aria-label="More" :disabled="stepped(key, true) === value(key)" @click="set(key, stepped(key, true))">+</button>
					</div>
				</div>
				<p v-if="key === 'maxParallel' && value(key) > 1" class="tip explained">
					<span>Parallel thinkers share the context window.</span>
					<button type="button" class="why" aria-label="What sharing it means" aria-describedby="shared-context">?</button>
					<span id="shared-context" class="bubble" role="tooltip">{{ onLMStudio ? SHARED_POOL : SHARED_EVENLY }}</span>
				</p>
			</div>
			<p class="tip boxed">
				{{ onLMStudio ? 'Auto keeps a model as it is loaded, or loads it as its settings are saved in LM Studio. ' : '' }}Applying a change here reloads the model.
			</p>
		</template>
	</div>
</template>

<style scoped src="./settings.css"></style>

<style scoped>
.set {
	min-height: var(--row-height, 44px);
	padding: 2px 0;
	gap: 12px;
}

.name {
	font-size: var(--row-font, 16px);
	white-space: nowrap;
}

.set:has(+ .tip:not(.boxed)) {
	border-bottom: 0;
}

/* Advice under a row: small, and part of it. */
.tip {
	margin: -2px 0 0;
	padding: 0 0 8px;
	font-size: 12.5px;
	line-height: 1.35;
	opacity: 0.75;
	border-bottom: 1px solid var(--ink-soft);
}

/* Advice for the whole page: a parchment box at its foot. */
.tip.boxed {
	margin: 12px 0 0;
	padding: 8px 12px;
	opacity: 1;
	border: 0;
	border-radius: var(--radius-small);
	background: var(--parchment-deep);
}

.stepper {
	flex: 0 0 auto;
	height: 34px;
}

.stepper button {
	min-width: 34px;
	padding: 0 10px;
}

.stepper button:first-child {
	border-right: var(--line-thin) solid var(--ink);
}

.stepper span {
	min-width: 5.6em;
	padding: 0 8px;
	white-space: nowrap;
	display: flex;
	align-items: center;
	justify-content: center;
	font-size: 15px;
	font-weight: 700;
	font-variant-numeric: tabular-nums;
}

.set select {
	padding: 4px 10px;
	border-radius: var(--radius-small);
}

/* A slider between its name and its value. */
.set input[type="range"] {
	flex: 1 1 auto;
	min-width: 60px;
	width: auto;
}

.set .readout {
	flex: 0 0 auto;
	min-width: 2.6em;
	text-align: right;
}

/* Changed, and not applied yet. */
.changed,
select.changed {
	background: var(--gold);
	opacity: 1;
}

/* Short of room, the advice for the whole page goes. */
@container inspector (max-height: 480px) {
	.tip.boxed {
		display: none;
	}
}

/* A setting with what is said of it, over one line, however tall its neighbor is. */
.cell {
	border-bottom: 1px solid var(--ink-soft);
}

.cell > * {
	border-bottom: 0;
}

/* A tip with a button whose bubble, over what is under it, says more. */
.tip.explained {
	position: relative;
	opacity: 1;
}

.why {
	width: 20px;
	height: 20px;
	margin-left: 4px;
	padding: 0;
	font-size: 13px;
	font-weight: 700;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: 50%;
}

.why:hover,
.why:focus {
	background: var(--gold);
}

.bubble {
	position: absolute;
	top: 100%;
	left: 0;
	right: 0;
	z-index: 1;
	padding: 8px 12px;
	background: var(--parchment-deep);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	box-shadow: var(--shadow);
	visibility: hidden;
}

.why:hover + .bubble,
.why:focus + .bubble {
	visibility: visible;
}
</style>
