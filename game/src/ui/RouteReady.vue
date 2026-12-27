<script setup lang="ts">
import { computed, ref } from 'vue';
import { MODEL_JOBS, MODEL_SERVERS, isJobReady, prepareJob, type ModelJob, type ModelServer } from '../director/inference';
import type { InferenceKind } from '../prefs';
import JobMedallion from './JobMedallion.vue';
import { JOB_NAMES, type ModelPicks } from './model-picks';

/**
 * What a route gets ready, under its setup steps: a tile a job, its medallion live as its model downloads and loads, and
 * a tile still to download downloads its model alone when clicked; then what it all comes to (the gigabytes it downloads, or that all is set), the progress while it gets ready, and the
 * one button that does it and plays.
 */
const props = defineProps<{
	picks:ModelPicks;
	/** The route's server, if it has one: the button waits until it answers. */
	server?:ModelServer;
	/** Where each job runs; none while it is off. */
	placeOf:(job:ModelJob)=>InferenceKind | undefined;
}>();

const emit = defineEmits<{
	/** The button was pressed. */
	go: [];
}>();

/** The jobs that run, a tile each. */
const jobs = computed(() => MODEL_JOBS.filter((job) => props.placeOf(job) !== undefined && props.picks.states[job].status !== 'off'));

/** A tile's last line: what it downloads, how that goes, or where it already is. */
function detailOf(job:ModelJob):string {
	const state = props.picks.states[job];
	const place = props.placeOf(job);
	switch (state.status) {
		case 'downloading': return `Downloading ${Math.round(state.progress * 100)}%`;
		case 'loading': return 'Loading';
		case 'failed': return state.note || 'Failed';
		case 'missing':
		case 'queued': return state.downloadGB ? `${gbText(state.downloadGB)}` : state.note;
	}
	return place && place !== 'browser' ? `In ${MODEL_SERVERS[place].inSentence}` : 'Already here';
}

function gbText(gb:number):string {
	return `${gb < 1 ? gb.toFixed(2) : (Math.round(gb * 10) / 10).toFixed(1)} GB`;
}

const isAllSet = computed(() => jobs.value.every((job) => isJobReady(props.picks.states[job])));

/** The gigabytes the button set out to download, for how far it has come. */
const startedGB = ref(0);

function go():void {
	startedGB.value = props.picks.toDownloadGB;
	emit('go');
}

const isWaiting = computed(() => props.server?.answering === false);

/** The job whose model `job`'s tile downloads: its own, or the one it runs on (Deciding on the thinking model). */
function ownerOf(job:ModelJob):ModelJob {
	return props.picks.states[job].with ?? job;
}

/** Whether `job`'s tile downloads a model when clicked: its model, or the one it runs on, is still to download. */
function canFetch(job:ModelJob):boolean {
	const state = props.picks.states[ownerOf(job)];
	return (state.status === 'missing' || state.status === 'failed') && state.downloadGB > 0;
}

function fetchJob(job:ModelJob):void {
	if (canFetch(job)) {
		void prepareJob({ ...props.picks.draft }, ownerOf(job));
	}
}

/** A download under way, from a tile or the button. */
const isFetching = computed(() => props.picks.isBusy || props.picks.downloading.length > 0);
</script>

<template>
	<div class="route-ready">
		<ul class="tiles">
			<li v-for="(job, i) in jobs" :key="job" :style="{ '--i': i }">
				<button
					type="button"
					class="tile"
					:class="[picks.states[job].status, { ready: isJobReady(picks.states[job]), fetch: canFetch(job) }]"
					:disabled="!canFetch(job)"
					:title="canFetch(job) ? `Download ${picks.states[ownerOf(job)].label} (${gbText(picks.states[ownerOf(job)].downloadGB)})` : picks.states[job].note || undefined"
					@click="fetchJob(job)"
				>
					<JobMedallion :job="job" :status="picks.states[job].status" :progress="picks.states[job].progress" :note="picks.states[job].note" />
					<b>{{ JOB_NAMES[job] }}</b>
					<span class="model">{{ picks.states[job].label }}</span>
					<span class="detail">{{ detailOf(job) }}</span>
				</button>
			</li>
		</ul>

		<div class="total" :class="{ set: isAllSet && !picks.isBusy }">
			<template v-if="isFetching">
				<span class="bar" role="progressbar" :aria-valuenow="Math.round(picks.overall * 100)" aria-valuemin="0" aria-valuemax="100">
					<i :style="{ width: `${picks.overall * 100}%` }" />
				</span>
				<span class="caption">
					<template v-if="picks.isBusy && startedGB">{{ gbText(picks.overall * startedGB) }} of {{ gbText(startedGB) }}</template>
					<template v-else>{{ Math.round(picks.overall * 100) }}%</template>
				</span>
			</template>
			<template v-else-if="isAllSet">
				<strong>All set</strong>
				<span class="caption">Every model is here</span>
			</template>
			<template v-else-if="picks.toDownloadGB">
				<strong>{{ gbText(picks.toDownloadGB) }}</strong>
				<span class="caption">downloaded once, kept for next time</span>
			</template>
		</div>

		<p v-if="picks.blocker && !isFetching && !isWaiting" class="blocker">{{ picks.blocker }}</p>
		<button type="button" class="primary" :disabled="picks.isBusy || picks.isBlocked || isWaiting" @click="go">
			{{ picks.isBusy ? 'Getting ready…' : picks.toDownloadGB ? 'Download and play ▶' : 'Play ▶' }}
		</button>
	</div>
</template>

<style scoped>
.route-ready {
	display: flex;
	flex-direction: column;
	gap: 16px;
	font-family: var(--font);
	color: var(--ink);
}

/* A tile a job, side by side; two by two where room is short. They settle in one after another. */
.tiles {
	margin: 0;
	padding: 0;
	list-style: none;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
	gap: 10px;
}

.tiles li {
	min-width: 0;
	display: flex;
	animation: settle var(--slow) var(--ease-out) both;
	animation-delay: calc(var(--i) * 70ms);
}

.tile {
	--medallion: 64px;
	flex: 1 1 auto;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 3px;
	min-width: 0;
	padding: 14px 10px 12px;
	text-align: center;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: var(--radius);
	transition: border-color var(--slow) var(--ease-out), box-shadow var(--slow) var(--ease-out), transform var(--quick) var(--ease-out), background var(--quick) var(--ease-out);
}

/* Still to download: blue, and lifts under the pointer, as a click downloads it. */
.tile.fetch {
	border-color: color-mix(in srgb, var(--fetch-line) 45%, transparent);
}

.tile.fetch:hover {
	transform: translateY(-2px);
	background: var(--model-face);
}

/* A tile does nothing more once it is downloading or ready: it keeps its look. */
.tile:disabled {
	opacity: 1;
	cursor: default;
}

.tile > :first-child {
	margin-bottom: 6px;
}

/* Ready: a soft green glow round it. */
.tile.ready {
	border-color: var(--ready-line);
	box-shadow: 0 0 0 3px color-mix(in srgb, var(--ready-line) 18%, transparent);
}

.tile.failed {
	border-color: var(--health);
}

.tile b {
	font-size: 16px;
}

.model,
.detail {
	max-width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: 13px;
}

.model {
	opacity: 0.85;
}

.detail {
	font-weight: 700;
	font-variant-numeric: tabular-nums;
	color: var(--model-idle-ink);
}

.tile.ready .detail {
	color: var(--ready-ink);
}

.tile.missing .detail,
.tile.fetch .detail,
.tile.downloading .detail,
.tile.queued .detail {
	color: var(--fetch-ink);
}

.tile.failed .detail {
	color: var(--health);
}

/* What it comes to: a big figure and a small line under it, or the progress while it gets ready. */
.total {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 4px;
	min-height: 52px;
	justify-content: center;
}

.total strong {
	font-size: 30px;
	line-height: 1;
	font-variant-numeric: tabular-nums;
}

.total.set strong {
	color: var(--ready-ink);
}

.caption {
	font-size: 13px;
	opacity: 0.8;
	font-variant-numeric: tabular-nums;
}

.bar {
	display: block;
	width: min(420px, 100%);
	height: 10px;
	overflow: hidden;
	background: var(--model-track);
	border-radius: 999px;
}

.bar i {
	display: block;
	height: 100%;
	background: var(--fetch-line);
	border-radius: 999px;
	transition: width var(--slow) linear;
}

.blocker {
	margin: 0;
	font-size: 15px;
	text-align: center;
	color: var(--health);
}

button {
	font: inherit;
	color: inherit;
	cursor: pointer;
}

button:disabled {
	opacity: 0.5;
	cursor: default;
}

button:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

.primary {
	align-self: center;
	min-width: 220px;
	min-height: 48px;
	padding: 8px 26px;
	font-size: 18px;
	font-weight: 700;
	background: var(--gold);
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow);
	white-space: nowrap;
	transition: transform var(--quick) var(--ease-out);
}

.primary:hover:not(:disabled) {
	transform: translateY(-2px);
}

@keyframes settle {
	from {
		opacity: 0;
		transform: translateY(8px);
	}

	to {
		opacity: 1;
		transform: none;
	}
}

@media (max-width: 560px) {
	.tiles {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
}

@media (prefers-reduced-motion: reduce) {
	.tiles li {
		animation: none;
	}

	.tile {
		transition: none;
	}

	.primary {
		transition: none;
	}
}
</style>
