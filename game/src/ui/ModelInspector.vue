<script setup lang="ts">
import { computed, ref } from 'vue';
import {
	MODEL_SERVERS,
	cancelDownload,
	inferenceSetup,
	lmStudio,
	modelName,
	type ModelJob,
} from '../director/inference';
import { quickBench } from '../director/quick-bench';
import { DEMO_LANGUAGES } from '../director/speech-voices';
import { usePrefs } from './use-prefs';
import MindSettings from './MindSettings.vue';
import { JOB_NAMES, type ModelPicks } from './model-picks';
import QuickScoreBadge from './QuickScoreBadge.vue';

/**
 * The chosen model of a job, right of its list: what it is, how it stands (loaded, downloading with its Cancel), how it
 * ranked, and the job's settings as real controls, drafted until the picker's button applies them.
 */
const props = defineProps<{
	picks:ModelPicks;
	job:ModelJob;
}>();

const SETTINGS_PAGES:{ id:'reasoning' | 'loading'; label:string }[] = [{ id: 'reasoning', label: 'Reasoning' }, { id: 'loading', label: 'Loading' }];
const page = ref<'reasoning' | 'loading'>('reasoning');

const live = usePrefs();

/** The row picked in the job's list. */
const row = computed(() => props.picks.rowsOf(props.job).find((r) => r.on));

/** The server the job's model runs on; none in the browser, or for speech. */
const server = computed(() => ((props.job === 'thinks' || props.job === 'decides') && !row.value?.file && props.picks.draft.inference !== 'browser' ? MODEL_SERVERS[props.picks.draft.inference] : undefined));

const name = computed(() => {
	const r = row.value;
	if (!r) {
		return props.picks.states[props.job].label;
	}
	// A server's own pick is shown as the model it has loaded.
	return r.key === '' && r.option ? modelName(r.option.id) : r.label;
});

/** The browser model's download, while it downloads or loads. */
const download = computed(() => {
	const file = row.value?.file;
	const state = file && inferenceSetup.models[file.model];
	if (!file || !state || state.progress === null) {
		return undefined;
	}
	const isLoading = state.cached || state.progress >= 1;
	return { model: file.model, isLoading, progress: state.progress, of: `${(state.progress * file.gb).toFixed(2)} of ${file.gb} GB` };
});

/** Loaded on its server, or running in the browser: a server's own pick is the model it has loaded. */
const isLoaded = computed(() => !!row.value?.loaded || !!row.value?.option?.loaded);

/** What it is, as chips: its parameters, its size, and downloaded where that is so. */
const chips = computed(() => {
	const r = row.value;
	const option = r?.option;
	const params = option?.params;
	const gb = option?.gb ?? r?.file?.gb;
	return [
		...params ? [params.active < params.total - 0.05 ? `${round(params.total)}B · ${round(params.active)}B active` : `${round(params.total)}B`] : [],
		...gb ? [`${gb < 1 ? gb.toFixed(2) : gb.toFixed(1)} GB`] : [],
		...r?.file && inferenceSetup.models[r.file.model].cached && !r.loaded ? ['Downloaded'] : [],
	];
});

function round(billions:number):string {
	return billions < 1 ? `${Math.round(billions * 1000)}M` : `${Math.round(billions * 10) / 10}`;
}

/** How the model ranked on its quick bench: place among those ranked, how often right, and how fast. */
const rank = computed(() => {
	const r = row.value;
	const id = r?.key === '' ? r.option?.id : r?.key;
	const kind = r?.rank ?? (r?.key === '' && server.value === lmStudio ? 'arc' : undefined);
	const scores = kind && quickBench.scores[kind];
	const score = id && scores ? scores[id] : undefined;
	if (!kind || !id || !scores || !score) {
		return undefined;
	}
	const place = Object.values(scores).filter((s) => s.score > score.score).length + 1;
	const time = score.ms < 1000 ? `${Math.round(score.ms)} ms` : `${(score.ms / 1000).toFixed(1)} s`;
	return {
		kind,
		id,
		place: `${ordinal(place)} of ${Object.keys(scores).length} ranked`,
		how: `${Math.round(score.precision * 100)}% right · ${time} a ${kind === 'arc' ? 'plan' : 'decision'}`,
		bar: `${Math.max(8, score.score * 100)}%`,
	};
});

function ordinal(n:number):string {
	const tens = n % 100;
	const suffix = tens > 10 && tens < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
	return `${n}${suffix}`;
}

/** The language, as it will be once applied. */
const language = computed(() => props.picks.settings.language ?? live.language);

function setLanguage(ev:Event):void {
	props.picks.setSettings({ ...props.picks.settings, language: (ev.target as HTMLSelectElement).value });
}
</script>

<template>
	<div class="model-inspector" :class="{ tight: job === 'thinks' && page === 'loading' }">
		<p class="eyebrow">{{ JOB_NAMES[job] }} with</p>
		<div class="title">
			<div class="named">
				<h3 :title="row?.option?.id ?? row?.key">{{ name }}</h3>
			</div>
			<span v-if="rank" class="seal-top">
				<QuickScoreBadge :id="rank.id" :kind="rank.kind" />
				<span>{{ rank.place.replace(' ranked', '') }}</span>
			</span>
		</div>
		<div v-if="isLoaded || chips.length" class="chips">
			<span v-if="isLoaded" class="chip loaded"><i />{{ row?.file ? 'Running' : 'Loaded' }}</span>
			<span v-for="chip in chips" :key="chip" class="chip">{{ chip }}</span>
		</div>
		<div v-if="rank" class="rank-line">
			<QuickScoreBadge :id="rank.id" :kind="rank.kind" />
			<span class="rank-words">
				<b>{{ rank.place }}</b>
				<span>{{ rank.how }}</span>
			</span>
			<span class="rank-bar" aria-hidden="true"><i :style="{ width: rank.bar }" /></span>
		</div>

		<div v-if="download" class="download">
			<svg class="donut" :class="{ loading: download.isLoading }" viewBox="0 0 100 100" role="img" :aria-label="download.isLoading ? 'Loading' : `${Math.round(download.progress * 100)}%`">
				<circle class="track" cx="50" cy="50" r="44" />
				<circle class="arc" cx="50" cy="50" r="44" pathLength="100" :stroke-dasharray="download.isLoading ? '28 100' : `${Math.max(3, download.progress * 100)} 100`" transform="rotate(-90 50 50)" />
				<text v-if="!download.isLoading" x="50" y="51">{{ Math.round(download.progress * 100) }}%</text>
			</svg>
			<div class="download-words">
				<b>{{ download.isLoading ? 'Loading' : 'Downloading' }}</b>
				<span v-if="!download.isLoading">{{ download.of }}</span>
				<button type="button" class="cancel" @click="cancelDownload(download.model)">Cancel</button>
			</div>
		</div>
		<p v-else-if="server?.loading && (job === 'thinks' || job === 'decides')" class="status">Loading in {{ server.inSentence }}…</p>
		<p v-else-if="server?.error && (job === 'thinks' || job === 'decides')" class="status failed" :title="server.error">{{ server.error }}</p>
		<p v-else-if="row?.file && inferenceSetup.models[row.file.model].error" class="status failed">{{ inferenceSetup.models[row.file.model].error }}</p>

		<template v-if="job === 'thinks'">
			<div class="pages" role="tablist" aria-label="Model settings">
				<button
					v-for="p in SETTINGS_PAGES"
					:key="p.id"
					type="button"
					role="tab"
					:aria-selected="page === p.id"
					:class="{ on: page === p.id }"
					@click="page = p.id"
				>
					{{ p.label }}
				</button>
			</div>
			<MindSettings :draft="picks.settings" :page="page" :inference="picks.draft.inference" :model="row?.option" @update:draft="picks.setSettings" />
		</template>
		<p v-else-if="job === 'decides'" class="tip">
			When an Arc leaves a choice open (whom to follow, which door), this model picks it, in a moment, so a mind need not stop to think.
		</p>
		<template v-else>
			<label class="set">
				<span class="name">Language</span>
				<select :value="language" :class="{ changed: language !== live.language }" @change="setLanguage">
					<option v-for="lang in DEMO_LANGUAGES" :key="lang" :value="lang">{{ lang }}</option>
				</select>
			</label>
		</template>
	</div>
</template>

<style scoped src="./settings.css"></style>

<style scoped>
.model-inspector {
	container: inspector / size;
	min-width: 0;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 8px;
	overflow: hidden auto;
	scrollbar-width: none;
}

.model-inspector > * {
	flex: 0 0 auto;
}

.eyebrow {
	margin: 0;
	font-size: 12px;
	font-weight: 700;
	letter-spacing: 0.12em;
	text-transform: uppercase;
	opacity: 0.7;
}

.title {
	display: flex;
	align-items: flex-start;
	gap: 10px;
}

.named {
	flex: 1 1 auto;
	min-width: 0;
}

h3 {
	margin: 0;
	font-size: 24px;
	line-height: 1.15;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

/* Ranked, where room is short: its seal by the name, its place under it. */
.seal-top {
	display: none;
	flex: 0 0 auto;
	flex-direction: column;
	align-items: flex-end;
	gap: 2px;
	font-size: 12px;
	opacity: 0.85;
}

.chips {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}

.chip {
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 2px 11px;
	font-size: 13px;
	font-weight: 700;
	background: var(--parchment-deep);
	border-radius: 999px;
	white-space: nowrap;
}

.chip.loaded {
	color: var(--ink-good);
	background: rgba(95, 211, 90, 0.2);
	letter-spacing: 0.06em;
	text-transform: uppercase;
	font-size: 12px;
}

.chip.loaded i {
	width: 8px;
	height: 8px;
	border-radius: 50%;
	background: #5fd35a;
	box-shadow: 0 0 0 3px rgba(95, 211, 90, 0.25);
}

/* How it ranked: its seal, the words, and the bar. */
.rank-line {
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 8px 12px;
	background: var(--parchment-deep);
	border-radius: var(--radius-small);
}

.rank-words {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	flex-direction: column;
	line-height: 1.25;
}

.rank-words b {
	font-size: 14px;
}

.rank-words span {
	font-size: 13px;
	opacity: 0.8;
}

.rank-bar {
	flex: 0 0 100px;
	height: 8px;
	overflow: hidden;
	background: var(--ink-soft);
	border-radius: 999px;
}

.rank-bar i {
	display: block;
	height: 100%;
	background: linear-gradient(90deg, var(--gold-deep), var(--gold));
	border-radius: 999px;
}

/* The loading page wants the room: the rank goes up beside the name. */
.tight .rank-line {
	display: none;
}

.tight .seal-top {
	display: flex;
}

/* A download: a big ring with its percent, how much of how much, and Cancel. */
.download {
	display: flex;
	align-items: center;
	gap: 22px;
	padding: 10px 0 14px;
	border-bottom: 1px solid var(--ink-soft);
}

.donut {
	flex: 0 0 auto;
	width: 116px;
	height: 116px;
	fill: none;
	stroke-linecap: round;
}

.donut .track {
	fill: var(--model-face);
	stroke: var(--model-track);
	stroke-width: 10;
}

/* Downloading in blue, loading in green, as the medallions show them. */
.donut .arc {
	stroke: var(--fetch-line);
	stroke-width: 10;
	transition: stroke-dasharray var(--slow) linear;
}

.donut.loading .arc {
	stroke: var(--ready-line);
	transform-origin: 50px 50px;
	animation: spin 1s linear infinite;
}

.donut text {
	fill: var(--fetch-ink);
	font-size: 28px;
	font-weight: 700;
	text-anchor: middle;
	dominant-baseline: middle;
}

@keyframes spin {
	from {
		transform: rotate(-90deg);
	}

	to {
		transform: rotate(270deg);
	}
}

.download-words {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: 4px;
}

.download-words b {
	font-size: 20px;
}

.download-words span {
	font-size: 15px;
	opacity: 0.8;
	font-variant-numeric: tabular-nums;
}

.cancel {
	margin-top: 6px;
	padding: 4px 14px;
	font-size: 15px;
	font-weight: 700;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

.status {
	margin: 0;
	font-size: 13px;
	opacity: 0.8;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.status.failed {
	color: var(--health);
	opacity: 1;
}

/* Reasoning or loading: a small strip of two. */
.pages {
	align-self: flex-start;
	display: flex;
	margin-top: 4px;
	border: var(--line-thin) solid var(--ink);
	border-radius: 999px;
	overflow: hidden;
}

.pages button {
	padding: 3px 16px;
	font-size: 15px;
	font-weight: 700;
	background: none;
	border: 0;
}

.pages button + button {
	border-left: var(--line-thin) solid var(--ink-soft);
}

.pages button.on {
	background: var(--gold);
}

.set {
	min-height: 52px;
}

.set select.changed {
	background: var(--gold);
}

.tip {
	margin: 4px 0 0;
	padding: 10px 14px;
	font-size: 13.5px;
	line-height: 1.4;
	background: var(--parchment-deep);
	border-radius: var(--radius-small);
}

@container card (max-width: 880px) {
	.model-inspector {
		--row-height: 38px;
		--row-font: 14.5px;
		gap: 6px;
	}

	h3 {
		font-size: 20px;
	}

	.rank-line {
		display: none;
	}

	.seal-top {
		display: flex;
	}
}

@media (prefers-reduced-motion: reduce) {
	.donut.loading .arc {
		animation: none;
	}
}
</style>
