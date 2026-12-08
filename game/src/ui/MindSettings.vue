<script setup lang="ts">
import { computed, ref } from 'vue';
import type { HttpLoadConfig } from 'arc-director';
import { BROWSER_AUTO, lmStudio, loadMenuModel } from '../director/inference';
import {
	AUTO,
	LOAD_PREFS,
	MAX_PARALLEL_THINKERS,
	REASONING_PREFS,
	REASONING_BUDGETS,
	loadLabel,
	nudgeLoad,
	nudgeReasoningBudget,
	setPrefs,
	reasoningLabel,
	type LoadPref,
	type ReasoningPref,
} from '../prefs';
import AutoReset from './AutoReset.vue';
import type { HudModelOption, LoadDraft } from './hud-model';
import HudSwitch from './HudSwitch.vue';
import { usePref, usePrefs } from './use-prefs';

/** The settings of the model NPCs think with: how it reasons, applied at once, or how it is loaded, applied together. */
const props = defineProps<{
	page:'reasoning' | 'loading';
	/** The model NPCs think with, as LM Studio lists it; undefined in the browser, or until it has. */
	model?:HudModelOption;
}>();

/** Load settings changed here and not applied yet. */
const draft = defineModel<LoadDraft>('draft', { required: true });

const live = usePrefs();
const arcFormat = usePref('arcFormat');
const onLMStudio = computed(() => live.inference === 'lmstudio');

/** The temperature while its slider is held: it applies on release, since a change re-adds the models. */
const temperatureDraft = ref<number | null>(null);

/** The levels its model has: every one until LM Studio says. */
const efforts = computed(() => REASONING_PREFS.filter((effort) => effort && (!props.model || props.model.reasoning?.includes(effort))));
/** Reasoning cannot be turned off: the model would reason as it does by default, and be cut short. */
const isAlwaysReasoning = computed(() => !!props.model?.reasoning && !props.model.reasoning.includes('off'));
/** The level picked, where the model has it; it reasons on Auto without. */
const effort = computed(() => (efforts.value.includes(live.reasoningEffort) ? live.reasoningEffort : ''));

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
	return onLMStudio.value && props.model?.isLlamaCpp !== false && (key !== 'numExperts' || !!props.model?.isMixtureOfExperts);
}));

const isDirty = computed(() => LOAD_PREFS.some((key) => value(key) !== live[key]));

function value(key:LoadPref):number {
	return draft.value[key] ?? live[key];
}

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
		: key === 'maxParallel' ? MAX_PARALLEL_THINKERS[live.inference] : Infinity;
}

function set(key:LoadPref, n:number):void {
	draft.value = { ...draft.value, [key]: n };
}

/** What it is a step up or down; from Auto, a step from what it is loaded as. */
function stepped(key:LoadPref, up:boolean):number {
	return nudgeLoad(key, value(key) || loadedValue(key) || ROWS[key].start, up, most(key));
}

function apply():void {
	setPrefs(draft.value);
	draft.value = {};
	loadMenuModel();
}

function setEffort(ev:Event):void {
	setPrefs({ reasoningEffort: (ev.target as HTMLSelectElement).value as ReasoningPref });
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
					<button type="button" aria-label="Less" :disabled="live.reasoningBudget === REASONING_BUDGETS[0]" @click="setPrefs({ reasoningBudget: nudgeReasoningBudget(live.reasoningBudget, -1) })">−</button>
					<span>{{ reasoningLabel(live.reasoningBudget) }}</span>
					<button type="button" aria-label="More" :disabled="live.reasoningBudget === REASONING_BUDGETS[REASONING_BUDGETS.length - 1]" @click="setPrefs({ reasoningBudget: nudgeReasoningBudget(live.reasoningBudget, 1) })">+</button>
				</div>
			</div>
			<p v-if="live.reasoningBudget === 0 && isAlwaysReasoning" class="tip">This model cannot turn its reasoning off. Give it a small budget instead.</p>
			<p v-else-if="onLMStudio && live.reasoningBudget !== 0" class="tip">
				Set LM Studio's own <i>Reasoning Budget</i> too (the model's settings, <i>Inference</i>), so its reasoning ends on its own instead of being cut off.
			</p>
			<div v-if="onLMStudio" class="set" :class="{ dim: !efforts.length || live.reasoningBudget === 0 }">
				<span class="name" title="How hard the model reasons. Auto is low, where it has that">Reasoning level</span>
				<AutoReset v-if="efforts.length" :auto="!effort || live.reasoningBudget === 0" @reset="setPrefs({ reasoningEffort: '' })" />
				<select v-if="efforts.length" aria-label="Reasoning level" :value="effort" :disabled="live.reasoningBudget === 0" @change="setEffort">
					<option v-for="level in (['', ...efforts] as const)" :key="level" :value="level">{{ EFFORT_LABELS[level] }}</option>
				</select>
				<span v-else class="readout">This model has no levels</span>
			</div>
			<label class="set stack">
				<span class="name" title="How freely NPCs pick each word. 0 always takes the likeliest, which can repeat itself forever. Gemma is made for 1 and Qwen for 0.6; past 1, replies get wild.">
					Temperature
					<span class="readout">{{ (temperatureDraft ?? live.temperature).toFixed(2) }}</span>
				</span>
				<input
					:value="temperatureDraft ?? live.temperature"
					type="range"
					min="0"
					max="2"
					step="0.05"
					@input="temperatureDraft = onRange($event)"
					@change="setPrefs({ temperature: onRange($event) }); temperatureDraft = null"
				>
			</label>
			<label class="set">
				<span class="name">Arc format</span>
				<select v-model="arcFormat" title="How NPCs write their Arc: text, JSON, or JSON the server must follow (schema)">
					<option value="text">Text</option>
					<option value="json">JSON</option>
					<option value="schema">Schema</option>
				</select>
			</label>
			<p v-if="live.arcFormat !== 'schema'" class="tip">
				&ldquo;Schema&rdquo; is the recommended Arc format. It keeps NPCs from writing plans the game can't read, so they don't waste time correcting their mistakes.
			</p>
			<div class="set" :class="{ dim: live.maxParallel === 1 }">
				<span class="name" :title="live.maxParallel === 1 ? 'Only matters with more than one parallel thinker' : 'Start NPCs’ thoughts together once the model is free'">Wait for idle</span>
				<HudSwitch :on="live.batchThoughts" :disabled="live.maxParallel === 1" @toggle="setPrefs({ batchThoughts: !live.batchThoughts })" />
			</div>
			<p v-if="!live.batchThoughts && live.maxParallel !== 1" class="tip">
				We recommend keeping this on. When it's off, NPCs pause their thinking every time a new NPC starts thinking.
			</p>
		</template>
		<template v-else>
			<p v-if="onLMStudio" class="tip intro">Auto keeps a model as it is loaded, or loads it as its settings are saved in LM Studio.</p>
			<div class="rows">
				<div v-for="key in rows" :key="key" class="cell">
					<div class="set">
						<span class="name" :title="ROWS[key].title">{{ ROWS[key].name }}</span>
						<AutoReset :auto="value(key) === AUTO" @reset="set(key, AUTO)" />
						<div class="stepper">
							<button type="button" aria-label="Less" :disabled="stepped(key, false) === value(key)" @click="set(key, stepped(key, false))">−</button>
							<span :class="{ changed: value(key) !== live[key] }">{{ label(key) }}</span>
							<button type="button" aria-label="More" :disabled="stepped(key, true) === value(key)" @click="set(key, stepped(key, true))">+</button>
						</div>
					</div>
					<p v-if="key === 'maxParallel' && value(key) > 1" class="tip explained">
						<span>Parallel thinkers share the context window limit.</span>
						<button type="button" class="why" aria-label="What sharing it means" aria-describedby="shared-context">?</button>
						<span id="shared-context" class="bubble" role="tooltip">{{ onLMStudio ? SHARED_POOL : SHARED_EVENLY }}</span>
					</p>
				</div>
			</div>
			<div class="apply">
				<span v-if="lmStudio.loading" class="readout">Loading…</span>
				<span v-else-if="onLMStudio && lmStudio.error" class="readout failed" :title="lmStudio.error">{{ lmStudio.error }}</span>
				<button v-if="isDirty" type="button" @click="draft = {}">Undo</button>
				<button type="button" class="go" :disabled="!isDirty" @click="apply">{{ !onLMStudio ? 'Apply' : model?.loaded ? 'Apply and reload' : 'Apply and load' }}</button>
			</div>
		</template>
	</div>
</template>

<style scoped src="./settings.css"></style>

<style scoped>
.mind-settings {
	container-type: inline-size;
	padding: 0 8px;
	overflow-y: auto;
	overscroll-behavior: contain;
	scrollbar-width: thin;
	scrollbar-color: var(--ink-soft) transparent;
}

.set:has(+ .tip) {
	border-bottom: 0;
}

/* Advice under a row: small, and part of it. */
.tip {
	margin: -2px 0 0;
	padding: 0 0 10px;
	font-size: 13px;
	line-height: 1.35;
	opacity: 0.75;
	border-bottom: 1px solid var(--ink-soft);
}

.stepper button:first-child {
	border-right: var(--line-thin) solid var(--ink);
}

.stepper span {
	min-width: 6.4em;
	padding: 0 8px;
	white-space: nowrap;
	display: flex;
	align-items: center;
	justify-content: center;
	font-size: 15px;
	font-weight: 700;
	font-variant-numeric: tabular-nums;
}

/* Changed, and not applied yet. */
.changed {
	background: var(--gold);
}

/* Two settings a line where the panel is wide enough. */
@container (min-width: 720px) {
	.rows {
		display: grid;
		grid-template-columns: 1fr 1fr;
		column-gap: 32px;
	}
}

.rows .set {
	gap: 8px;
}

/* A setting with what is said of it, over one line, however tall its neighbor is. */
.cell {
	border-bottom: 1px solid var(--ink-soft);
}

.cell > * {
	border-bottom: 0;
}

.tip.intro {
	margin-top: 0;
	padding-top: 4px;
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

.stepper {
	flex: 0 0 auto;
}

.apply {
	position: sticky;
	bottom: 0;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 10px;
	padding: 10px 0 4px;
	background: var(--parchment);
}

.apply .readout {
	flex: 1 1 auto;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.apply .failed {
	color: var(--ink-bad);
	opacity: 1;
}

.apply button {
	padding: 6px 18px;
	font-size: 16px;
	font-weight: 700;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	box-shadow: var(--shadow);
}

.apply .go:not(:disabled) {
	background: var(--gold);
}
</style>
