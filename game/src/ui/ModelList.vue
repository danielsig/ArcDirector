<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { upperFirst } from 'arc-director/utils';
import { HOSTED } from '../director/hosted';
import {
	SKALDIC_LAYA,
	SPEECH_JOBS,
	cancelDownload,
	deleteBrowserModel,
	inferenceSetup,
	askServer,
	MODEL_SERVERS,
	llamaModelOf,
	llamaServer,
	speechSourceOf,
	type ModelJob,
	type ServerKind,
	type SpeechJob,
} from '../director/inference';
import { quickBench, quickBenchCurrent } from '../director/quick-bench';
import { isCustomServerID, type SpeechSource } from '../prefs';
import JobMedallion from './JobMedallion.vue';
import ModelFilter from './ModelFilter.vue';
import { storedMark, type DecideSource, type ModelPicks, type PickRow } from './model-picks';
import QuickRank from './QuickRank.vue';
import QuickScoreBadge from './QuickScoreBadge.vue';

/**
 * A job's models, the left of the model picker's page: where the job runs, asking the server again and ranking its
 * models, a box to find one among many, and the list, the one part of the picker that scrolls. A job that is off says so
 * instead, with the ways to turn it on.
 */
const props = defineProps<{
	picks:ModelPicks;
	job:ModelJob;
}>();

const emit = defineEmits<{
	/** The steps to set up a model server, asked for. */
	setup: [kind:ServerKind];
}>();

/** A list longer than this gets a box to find a model in. */
const FILTER_PAST = 6;

/** Where speech may run, as the switch offers it: the Llama app, each server the player added, this browser, nowhere. */
const speechSources = computed(():{ id:Exclude<SpeechSource, 'auto'>; label:string }[] => [
	{ id: 'llama', label: llamaServer.name },
	...inferenceSetup.customServers.map((s) => ({ id: s.id, label: MODEL_SERVERS[s.id].name })),
	{ id: 'browser', label: 'In this browser' },
	{ id: 'off', label: 'Off' },
]);

/** What the job is when off, and the two ways to turn it on. */
const OFF:{ readonly [job in ModelJob]?:{ title:string; says:string } } = {
	decides: { title: 'Deciding is off', says: 'Minds make their own choices, with no quick decisions.' },
	hears: { title: 'Hearing is off', says: 'No microphone button: you type.' },
	speaks: { title: 'Speaking is off', says: 'Characters babble in their own pitch.' },
};

const query = ref('');
const list = ref<HTMLElement | null>(null);

const rows = computed(() => props.picks.rowsOf(props.job));

/** The rows whose names have every word typed into the filter. */
const shown = computed(() => {
	const words = query.value.toLowerCase().split(/\s+/).filter(Boolean);
	return rows.value.filter((row) => row.pinned || words.every((w) => `${row.label} ${row.by ?? ''}`.toLowerCase().includes(w)));
});

const speechJob = computed(():SpeechJob | undefined => (props.job === 'hears' || props.job === 'speaks' ? props.job : undefined));

/** The server the job's models are on: the one the minds think on, or the one speech runs on. */
const server = computed(() => {
	if (props.job === 'decides') {
		return props.picks.decideSource === 'server' ? props.picks.thinkServer : undefined;
	}
	if (!speechJob.value) {
		return props.picks.thinkServer;
	}
	const source = speechSourceOf(props.picks.draft, speechJob.value);
	return source === 'llama' || isCustomServerID(source) ? MODEL_SERVERS[source] : undefined;
});

/** What the job is when off, if it is. */
const off = computed(() => (props.picks.states[props.job].status === 'off' ? OFF[props.job] : undefined));

/** The quick bench that ranks the list: LM Studio's lists alone. */
const rankKind = computed(() => {
	if (server.value?.kind !== 'lmstudio') {
		return undefined;
	}
	return props.job === 'thinks' ? 'arc' : 'decision';
});

/** How the server stands, over its list, while that is news: loading, failed, or still being asked. */
const serverLine = computed(() => {
	const s = server.value;
	if (!s) {
		return '';
	}
	if (s.error) {
		return `Could not load it: ${s.error}`;
	}
	if (s.loading) {
		return 'Loading…';
	}
	return s.listing && !s.listed ? 'Looking…' : '';
});

/** Whether any of the list is ranked: only then do its rows show their bars. */
const isRanked = computed(() => !!rankKind.value && Object.keys(quickBench.scores[rankKind.value]).length > 0);

const filterCount = computed(() => rows.value.filter((row) => !row.pinned).length);

/** The browser model whose bin was clicked once: a second click deletes it. */
const armed = ref<string | undefined>();

async function remove(model:string):Promise<void> {
	if (armed.value !== model) {
		armed.value = model;
		return;
	}
	armed.value = undefined;
	await deleteBrowserModel(model);
}

function lists():HTMLElement[] {
	return list.value ? [list.value] : [];
}

/** Marks the list while it scrolls, which alone fades at its foot. */
function markScrolling():void {
	list.value?.toggleAttribute('data-scrolls', list.value.scrollHeight > list.value.clientHeight);
}

/** Scrolls the list to its picked row, which may sit far down a long one, without moving anything around it. */
function reveal():void {
	const el = list.value;
	const row = el?.querySelector<HTMLElement>('.row.on');
	if (el && row) {
		const top = row.offsetTop - el.offsetTop;
		if (top < el.scrollTop || top + row.offsetHeight > el.scrollTop + el.clientHeight) {
			el.scrollTop = top - (el.clientHeight - row.offsetHeight) / 2;
		}
	}
	markScrolling();
}

/** A ranked row's bar: how full says how good, gold for the best and faded for poor. */
function barOf(row:PickRow):{ width:string; tier:'high' | 'mid' | 'low' } | undefined {
	const score = row.rank && quickBench.scores[row.rank][row.key]?.score;
	if (score === undefined) {
		return undefined;
	}
	return { width: `${Math.max(8, score * 100)}%`, tier: score >= 0.7 ? 'high' : score >= 0.4 ? 'mid' : 'low' };
}

watch(() => props.job, () => {
	query.value = '';
	void nextTick(reveal);
});
watch(() => shown.value.length, () => nextTick(markScrolling));
onMounted(reveal);

/** Where quick decisions may be made, as the switch offers them: the server the minds think on, this browser, Jev where it is hosted, nowhere. */
const decideSources = computed(():{ id:DecideSource; label:string }[] => [
	...props.picks.thinkServer ? [{ id: 'server' as const, label: props.picks.thinkServer.name }] : [],
	{ id: 'browser', label: 'In this browser' },
	...HOSTED.jev ? [{ id: 'jev' as const, label: 'Jev (hosted)' }] : [],
	{ id: 'off', label: 'Off' },
]);

function setSpeech(job:SpeechJob, source:Exclude<SpeechSource, 'auto'>):void {
	// A model picked on one server is not one of another's.
	const model = speechSourceOf(props.picks.draft, job) === source ? {} : { [SPEECH_JOBS[job].modelPref]: '' };
	props.picks.pick({ [job]: source, ...model } as { [speechJob in SpeechJob]?:SpeechSource });
}
</script>

<template>
	<div class="model-list">
		<div class="top">
			<div v-if="job === 'thinks'" class="seg" role="radiogroup" aria-label="Where it thinks">
				<button
					v-for="s in picks.servers"
					:key="s.kind"
					type="button"
					role="radio"
					:aria-checked="picks.draft.inference === s.kind"
					:class="{ on: picks.draft.inference === s.kind }"
					@click="picks.setThinkSource(s.kind)"
				>
					{{ s.name }}
				</button>
				<button
					type="button"
					role="radio"
					:aria-checked="picks.draft.inference === 'browser'"
					:class="{ on: picks.draft.inference === 'browser' }"
					:disabled="!!inferenceSetup.unsupported"
					:title="inferenceSetup.unsupported || undefined"
					@click="picks.setThinkSource('browser')"
				>
					In this browser
				</button>
			</div>
			<div v-else-if="job === 'decides'" class="seg" role="radiogroup" aria-label="What makes quick decisions">
				<button
					v-for="source in decideSources"
					:key="source.id"
					type="button"
					role="radio"
					:aria-checked="picks.decideSource === source.id"
					:class="{ on: picks.decideSource === source.id }"
					:disabled="source.id === 'browser' && !!inferenceSetup.unsupported"
					@click="picks.setDecideSource(source.id)"
				>
					{{ source.label }}
				</button>
			</div>
			<div v-else-if="speechJob" class="seg" role="radiogroup" :aria-label="job === 'hears' ? 'Where you are heard' : 'Where lines are said'">
				<button
					v-for="source in speechSources"
					:key="source.id"
					type="button"
					role="radio"
					:aria-checked="speechSourceOf(picks.draft, speechJob) === source.id"
					:class="{ on: speechSourceOf(picks.draft, speechJob) === source.id }"
					:disabled="source.id === 'browser' && !!inferenceSetup.unsupported"
					@click="setSpeech(speechJob, source.id)"
				>
					{{ source.label }}
				</button>
			</div>
			<span v-if="server && !off && serverLine" class="server-line" :class="{ failed: server.error }" :title="server.error || undefined">{{ serverLine }}</span>
			<button
				v-if="server && !off"
				type="button"
				class="refresh"
				:class="{ spinning: server.listing }"
				:title="`Ask ${server.inSentence} again`"
				:aria-label="`Ask ${server.inSentence} again`"
				@click="askServer(server.kind)"
			>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5" /></svg>
			</button>
			<QuickRank v-if="rankKind && !off" :key="rankKind" class="rank" :kind="rankKind" />
			<ModelFilter
				v-if="!off && rows.length > FILTER_PAST"
				v-model="query"
				class="filter"
				:lists="lists"
				:placeholder="`Find among ${filterCount} models`"
				@filtered="markScrolling"
			/>
		</div>

		<div v-if="off" class="off">
			<JobMedallion :job="job" status="off" class="big" />
			<h3>{{ off.title }}</h3>
			<p>{{ off.says }}</p>
			<div v-if="speechJob" class="turn-on">
				<button type="button" :disabled="!!inferenceSetup.unsupported" @click="setSpeech(speechJob, 'browser')">
					<b>In this browser</b>
					<span>
						<svg v-if="inferenceSetup.models[SPEECH_JOBS[speechJob].browser.model].cached" class="stored" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12.4l2.8 2.8 5.2-5.6" /></svg>
						<svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></svg>
						{{ SPEECH_JOBS[speechJob].browser.label }} · {{ inferenceSetup.models[SPEECH_JOBS[speechJob].browser.model].cached ? 'downloaded' : `${SPEECH_JOBS[speechJob].browser.downloadGB} GB to download` }}
					</span>
				</button>
				<button type="button" @click="setSpeech(speechJob, 'llama')">
					<b>In {{ llamaServer.inSentence }}</b>
					<span>
						<svg v-if="llamaServer.answering" class="stored" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12.4l2.8 2.8 5.2-5.6" /></svg>
						{{ SPEECH_JOBS[speechJob].serverModel }} · {{ llamaServer.answering ? 'answering' : 'not answering' }}
					</span>
				</button>
			</div>
			<div v-else class="turn-on">
				<button type="button" :disabled="!!inferenceSetup.unsupported" @click="picks.pick({ systemOne: 'local', decisionModel: SKALDIC_LAYA.model })">
					<b>{{ SKALDIC_LAYA.label }}</b>
					<span>In this browser · {{ inferenceSetup.models[SKALDIC_LAYA.model].cached ? 'downloaded' : `${SKALDIC_LAYA.sizeGB} GB to download` }}</span>
				</button>
				<button type="button" @click="picks.pick({ systemOne: 'local', decisionModel: '' })">
					<b>Same as thinking</b>
					<span>The main model scores its own choices</span>
				</button>
			</div>
		</div>

		<template v-else-if="job !== 'decides' || picks.decideSource === 'server' || picks.decideSource === 'browser'">
			<p v-if="server && server.listed && !server.listing && !server.answering" class="empty">
				<template v-if="server.refusesPage">{{ upperFirst(server.inSentence) }} refuses this page: turn on its CORS.</template>
				<template v-else-if="isCustomServerID(server.kind)">{{ upperFirst(server.inSentence) }} isn't answering.</template>
				<template v-else>{{ upperFirst(server.inSentence) }} isn't answering on port {{ server.kind === 'lmstudio' ? 1234 : 9931 }}.</template>
				<button v-if="!isCustomServerID(server.kind)" type="button" class="link" @click="emit('setup', server.kind)">Set it up ›</button>
			</p>
			<div ref="list" class="list" role="radiogroup" :aria-label="job === 'decides' ? 'What makes quick decisions' : 'Models'" @scroll.passive="markScrolling">
				<div v-for="row in shown" :key="row.key" class="row-slot">
					<button
						type="button"
						class="row"
						role="radio"
						:aria-checked="row.on"
						:class="{ on: row.on, skaldic: row.skaldic, laya: row.laya && row.skaldic, recommended: row.recommended, missing: storedMark(row) === 'missing', testing: row.rank && quickBenchCurrent(row.rank) === row.key }"
						:disabled="row.disabled"
						:title="(row.file && inferenceSetup.models[row.file.model].error) || row.key || undefined"
						@click="row.pick()"
					>
						<i
							v-if="row.file && inferenceSetup.models[row.file.model].progress !== null"
							class="fill"
							:style="{ width: `${(inferenceSetup.models[row.file.model].progress ?? 0) * 100}%` }"
						/>
						<span class="radio" aria-hidden="true"><i /></span>
						<span class="id">
							<span v-if="row.eyebrow" class="eyebrow">{{ row.eyebrow }}</span>
							<b>
								{{ row.label }}
								<span v-if="row.recommended" class="star" title="Recommended for this device"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.2 1.3-6.6L2.5 9.3l6.6-.8z" /></svg></span>
							</b>
							<span v-if="row.by" class="by">{{ row.by }}</span>
						</span>
						<span v-if="row.devices && row.devices > 1" class="tag">×{{ row.devices }}</span>
						<span v-if="row.loaded" class="loaded" :title="row.file ? 'Running in this browser' : 'Loaded on its server: answers at once'"><i /><span>{{ row.file ? 'Running' : 'Loaded' }}</span></span>
						<span v-if="row.note && !(row.loaded && row.file)" class="note">
							<svg v-if="storedMark(row) === 'stored'" class="stored" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12.4l2.8 2.8 5.2-5.6" /></svg>
							<svg v-else-if="storedMark(row) === 'missing'" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></svg>
							{{ row.note }}
						</span>
						<span v-if="row.rank && !row.pinned && isRanked" class="rank-bar" aria-hidden="true"><i v-if="barOf(row)" :class="barOf(row)?.tier" :style="{ width: barOf(row)?.width }" /></span>
						<QuickScoreBadge v-if="row.rank" :id="row.key" :kind="row.rank" />
					</button>
					<template v-if="row.file">
						<button
							v-if="inferenceSetup.models[row.file.model].progress !== null && !row.on"
							type="button"
							class="cancel"
							:title="`Stop downloading ${row.label}`"
							@click="cancelDownload(row.file.model)"
						>
							Cancel
						</button>
						<button
							v-else-if="inferenceSetup.models[row.file.model].progress === null && (inferenceSetup.models[row.file.model].cached || inferenceSetup.models[row.file.model].error) && !llamaModelOf(row.file.model)"
							type="button"
							class="delete"
							:class="{ armed: armed === row.file.model }"
							:aria-label="armed === row.file.model ? `Confirm deleting ${row.label}` : `Delete ${row.label}`"
							:title="`Delete ${row.label} (${row.file.gb} GB) from this browser`"
							@click="remove(row.file.model)"
							@blur="armed = undefined"
						>
							<template v-if="armed === row.file.model">Delete?</template>
							<svg v-else viewBox="0 0 24 24" aria-hidden="true">
								<path fill="currentColor" d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
							</svg>
						</button>
					</template>
				</div>
				<p v-if="query && shown.every((row) => row.pinned)" class="empty">No model by that name.</p>
				<p v-else-if="job === 'thinks' && server?.answering && !server.models.some((m) => !m.decision)" class="empty">No chat models yet. Add one to {{ server.inSentence }}.</p>
			</div>
		</template>
		<p v-else class="empty">
			{{ picks.draft.systemOne === 'jev' ? 'TypeSafe’s Jev makes the quick decisions, on its own servers.' : '' }}
		</p>
	</div>
</template>

<style scoped>
.model-list {
	/* Skaldic models' cards under their gold: midnight blue for the main model, crimson for Laya. */
	--skaldic-bg: linear-gradient(135deg, #24345a, #0f1626);
	--laya-bg: linear-gradient(135deg, #5c1d26, #24090e);
	min-width: 0;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 10px;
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

/* Over the list: where it runs, how that server stands, asking it again, its quick ranking, and the box to find one. */
.top {
	flex: 0 0 auto;
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 10px;
	min-height: 34px;
}

.filter {
	order: 1;
	flex: 1 1 100%;
}

.seg {
	flex: 0 0 auto;
	display: flex;
	border: var(--line-thin) solid var(--ink);
	border-radius: 999px;
	overflow: hidden;
}

.seg button {
	padding: 5px 16px;
	font-size: 15px;
	font-weight: 700;
	background: none;
	border: 0;
}

.seg button + button {
	border-left: var(--line-thin) solid var(--ink-soft);
}

.seg button:hover:not(.on):not(:disabled) {
	background: var(--parchment-deep);
}

.seg button.on {
	background: var(--gold);
}

.server-line {
	flex: 1 1 0;
	min-width: 0;
	font-size: 13px;
	opacity: 0.8;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.server-line.failed {
	color: var(--health);
	opacity: 1;
}

.refresh {
	flex: 0 0 auto;
	width: 30px;
	height: 30px;
	margin-left: auto;
	display: grid;
	place-items: center;
	padding: 0;
	background: none;
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: 50%;
}

.server-line + .refresh {
	margin-left: 0;
}

.refresh:hover {
	border-color: var(--ink);
	background: var(--parchment-deep);
}

.refresh svg {
	width: 16px;
	height: 16px;
	fill: none;
	stroke: var(--ink);
	stroke-width: 2.6;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.refresh.spinning svg {
	animation: spin 0.8s linear infinite;
}

@keyframes spin {
	to {
		transform: rotate(360deg);
	}
}

/* The one scroller of the picker. */
.list {
	flex: 1 1 auto;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 6px;
	margin: 0 -6px;
	padding: 4px 6px 8px;
	overflow-y: auto;
	overscroll-behavior: contain;
}

.list::-webkit-scrollbar {
	width: 12px;
}

.list::-webkit-scrollbar-track {
	background: rgba(90, 58, 32, 0.1);
	border-radius: 6px;
}

.list::-webkit-scrollbar-thumb {
	background: var(--gold);
	border: var(--line-thin) solid var(--ink);
	border-radius: 6px;
}

.list[data-scrolls] {
	mask-image: linear-gradient(#000 calc(100% - 22px), transparent);
}

.row-slot {
	position: relative;
	display: flex;
	flex: 0 0 auto;
}

/* A model: a radio for whether it is picked, its name over its maker, and how it stands. */
.row {
	flex: 1 1 auto;
	position: relative;
	overflow: hidden;
	display: flex;
	align-items: center;
	gap: 10px;
	min-height: 52px;
	padding: 5px 12px;
	text-align: left;
	background: transparent;
	border: var(--line-thin) solid var(--ink-soft);
	border-radius: var(--radius-small);
	transition: background var(--quick) var(--ease-out), border-color var(--quick) var(--ease-out);
}

.row > :not(.fill) {
	position: relative;
}

.row.missing {
	border-style: dashed;
}

.row-slot:has(> .delete) .row,
.row-slot:has(> .cancel) .row {
	padding-right: 64px;
}

.row:hover:not(:disabled) {
	background: var(--parchment-deep);
	border-color: var(--ink);
}

.row.recommended {
	background: color-mix(in srgb, var(--gold) 14%, var(--parchment));
}

/* Picked: on a gold pad, outlined in ink. */
.row.on {
	background: #f1dcaa;
	border-color: var(--ink);
	box-shadow: 0 0 0 3px var(--gold), 0 5px 0 rgba(58, 36, 18, 0.35);
}

/* How far its download has come, behind its name. */
.fill {
	position: absolute;
	inset: 0 auto 0 0;
	background: var(--fetch-line);
	opacity: 0.28;
	transition: width var(--slow) linear;
}

.radio {
	flex: 0 0 auto;
	width: 22px;
	height: 22px;
	display: grid;
	place-items: center;
	border: var(--line-thin) solid var(--ink);
	border-radius: 50%;
	background: var(--parchment);
}

.radio i {
	width: 12px;
	height: 12px;
	border-radius: 50%;
	background: var(--ink);
	transform: scale(0);
	transition: transform var(--quick) var(--ease-pop);
}

.row.on .radio i {
	transform: scale(1);
}

.id {
	flex: 1 1 auto;
	min-width: 0;
	display: flex;
	flex-direction: column;
}

.id b {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 16px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.by {
	font-size: 12.5px;
	opacity: 0.65;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.eyebrow {
	font-size: 10px;
	font-weight: 700;
	letter-spacing: 0.12em;
	text-transform: uppercase;
	opacity: 0.8;
}

.star svg {
	display: block;
	width: 14px;
	height: 14px;
	fill: var(--gold-deep);
	stroke: var(--ink);
	stroke-width: 1.5;
	stroke-linejoin: round;
}

.tag {
	flex: 0 0 auto;
	font-size: 12px;
	font-weight: 700;
	opacity: 0.7;
}

.note {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	gap: 4px;
	font-size: 12.5px;
	font-weight: 700;
	opacity: 0.85;
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.note svg,
.turn-on svg {
	width: 16px;
	height: 16px;
	fill: none;
	stroke: currentColor;
	stroke-width: 2.2;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.stored {
	color: var(--ink-good);
}

.loaded {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 11.5px;
	font-weight: 700;
	letter-spacing: 0.06em;
	text-transform: uppercase;
	color: var(--ink-good);
}

/* Loaded: a green light that breathes. */
.loaded i {
	width: 8px;
	height: 8px;
	border-radius: 50%;
	background: #5fd35a;
	box-shadow: 0 0 0 0 rgba(95, 211, 90, 0.7);
	animation: breathe 2s ease-out infinite;
}

@keyframes breathe {
	70%,
	100% {
		box-shadow: 0 0 0 7px rgba(95, 211, 90, 0);
	}
}

/* A ranked model's score as a bar: gold for the best, faded for poor. */
.rank-bar {
	flex: 0 0 var(--rank-bar, 96px);
	height: 8px;
	overflow: hidden;
	background: var(--ink-soft);
	border-radius: 999px;
}

.rank-bar i {
	display: block;
	height: 100%;
	background: var(--gold-deep);
	border-radius: 999px;
}

.rank-bar i.high {
	background: linear-gradient(90deg, var(--gold-deep), var(--gold));
}

.rank-bar i.low {
	opacity: 0.55;
}

/* The model a quick bench tests now: its outline marches, gold. */
.row.testing {
	border-color: transparent;
	background:
		linear-gradient(var(--parchment), var(--parchment)) padding-box,
		repeating-linear-gradient(45deg, var(--gold-deep) 0 6px, var(--gold) 6px 12px) border-box;
	background-size: auto, 34px 34px;
	animation: march 0.8s linear infinite;
}

.row.skaldic.testing {
	background:
		var(--skaldic-bg) padding-box,
		repeating-linear-gradient(45deg, var(--gold-deep) 0 6px, var(--gold) 6px 12px) border-box;
	background-size: auto, 34px 34px;
}

@keyframes march {
	to {
		background-position: 0 0, 34px 0;
	}
}

/* Trained for ArcDirector: dark and gilded. */
.row.skaldic {
	color: var(--parchment);
	background: var(--skaldic-bg);
	border: var(--line-thin) solid var(--gold);
}

.row.skaldic.laya {
	background: var(--laya-bg);
}

.row.skaldic.missing {
	border-style: dashed;
}

.row.skaldic.on {
	box-shadow: 0 0 0 3px var(--gold), 0 0 18px rgba(255, 196, 80, 0.45);
}

.row.skaldic .eyebrow,
.row.skaldic .by,
.row.skaldic .note {
	color: var(--gold);
}

.row.skaldic .radio {
	border-color: var(--gold);
	background: transparent;
}

.row.skaldic .radio i {
	background: var(--gold);
}

.row.skaldic .rank-bar {
	background: rgba(244, 231, 197, 0.25);
}

.row.skaldic .loaded,
.row.skaldic .stored {
	color: #8fe88a;
}

.empty {
	margin: 0 4px;
	font-size: 13px;
	opacity: 0.75;
}

/* A downloaded model's bin, inside its row on the right; once clicked, it asks again in red. */
.delete,
.cancel {
	position: absolute;
	top: 50%;
	right: 8px;
	transform: translateY(-50%);
	z-index: 1;
}

.delete {
	min-width: 40px;
	height: 36px;
	padding: 0 8px;
	display: grid;
	place-items: center;
	font-size: 14px;
	font-weight: 700;
	color: var(--health);
	background: none;
	border: 0;
	border-radius: var(--radius-small);
}

.delete svg {
	width: 22px;
	height: 22px;
}

.delete:hover {
	background: var(--ink-soft);
}

.delete.armed {
	color: var(--parchment);
	background: var(--health);
}

.cancel {
	padding: 4px 10px;
	font-size: 13px;
	font-weight: 700;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

.link {
	padding: 0;
	margin-left: 6px;
	background: none;
	border: 0;
	font-weight: 700;
	text-decoration: underline;
}

/* A job that is off: one statement in the middle, and the two ways to turn it on. */
.off {
	flex: 1 1 auto;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 6px;
	padding-bottom: 24px;
	text-align: center;
}

.off .big {
	--medallion: 96px;
	margin-bottom: 6px;
}

.off h3 {
	margin: 0;
	font-size: 26px;
}

.off p {
	margin: 0 0 18px;
	font-size: 16px;
	opacity: 0.75;
}

.turn-on {
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	gap: 16px;
}

.turn-on button {
	width: min(250px, 42cqw);
	display: flex;
	flex-direction: column;
	gap: 4px;
	padding: 10px 14px;
	text-align: left;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: 12px;
	box-shadow: var(--shadow);
	transition: transform var(--quick) var(--ease-out);
}

.turn-on button:hover:not(:disabled) {
	transform: translateY(-2px);
	background: var(--parchment-deep);
}

.turn-on b {
	font-size: 16px;
}

.turn-on span {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 12.5px;
	opacity: 0.8;
}

@container card (max-width: 880px) {
	.model-list {
		--rank-bar: 56px;
	}

	.seg button {
		padding: 5px 12px;
		font-size: 14px;
	}

	/* Its ranking goes beside the box to find a model. */
	.filter {
		flex: 1 1 200px;
	}

	.rank {
		order: 2;
	}
}

@media (prefers-reduced-motion: reduce) {
	.loaded i,
	.refresh.spinning svg,
	.row.testing {
		animation: none;
	}
}
</style>
