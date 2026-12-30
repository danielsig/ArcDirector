<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { JOB_PREFS, MODEL_JOBS, MODEL_SERVERS, SKALDIC_LAYA, askServer, asksLlamaServer, decisionModelOf, inferenceSetup, speechSourceOf, type JobState, type ModelJob } from '../director/inference';
import { isCustomServerID, prefs, type CustomServerID, type InferenceKind } from '../prefs';
import HudDialog from './HudDialog.vue';
import JobMedallion from './JobMedallion.vue';
import LlamaAppIcon from './LlamaAppIcon.vue';
import ModelCard from './ModelCard.vue';
import ModelPopover from './ModelPopover.vue';
import RouteReady from './RouteReady.vue';
import { JOB_NAMES, useModelPicks } from './model-picks';
import ServerSetup from './ServerSetup.vue';

/**
 * The init screen: where NPCs think, as a wizard of two steps. First the route, one of three cards, the last one picked
 * already lit; then, in a dialog flying out of that card, what the route needs: its server's steps (none in the
 * browser), what it downloads, and the one button that downloads it and starts. Each route sets every job as recommended for it; the pause menu's picker
 * changes them one by one, as Advanced does here. Models picked and started with before stack under the card of
 * where each runs (a server the player added gets a column of its own), with the one button that starts with them.
 */
const emit = defineEmits<{
	/** NPCs think with what was picked from now on. */
	chosen: [];
}>();

/** Each route, by name. */
const ROUTES:{ id:InferenceKind; label:string }[] = [
	{ id: 'lmstudio', label: 'LM Studio' },
	{ id: 'llama', label: 'Llama app' },
	{ id: 'browser', label: 'In this browser' },
];

const picks = useModelPicks('start', () => '');
const route = ref<InferenceKind>(prefs().inference);
/** The picks as saved, which a route's dialog closed unused leaves as they were. */
const saved = { ...picks.draft };
const hasSaved = prefs().hasChosenModels;

/** The column `job`'s model stacks under: where it runs in the picks; none while it is off or hosted. */
function columnOf(job:ModelJob):InferenceKind | undefined {
	const d = picks.draft;
	switch (job) {
		case 'thinks': return d.inference;
		case 'decides': return d.systemOne !== 'local' ? undefined : decisionModelOf(d) === SKALDIC_LAYA.model ? 'browser' : d.inference;
	}
	const source = speechSourceOf(d, job);
	return source === 'off' ? undefined : source;
}

/**
 * The stacks as they stood when a route's dialog opened: picking a route changes the draft at once, and the stacks
 * behind the dialog stay put until Back, rather than moving under it.
 */
const frozen = shallowRef<{ columns:{ [job in ModelJob]?:InferenceKind }; states:{ [job in ModelJob]:JobState } } | undefined>();

/** The column `job` shows in: where it runs, or where it ran when a route's dialog opened. */
function stackColumnOf(job:ModelJob):InferenceKind | undefined {
	return frozen.value ? frozen.value.columns[job] : columnOf(job);
}

/** How `job` shows in its stack: as it stands, or as it stood when a route's dialog opened. */
function stackStateOf(job:ModelJob):JobState {
	return frozen.value?.states[job] ?? picks.states[job];
}

/** The jobs stacked under column `id`, once models were picked and started with. */
function stackOf(id:InferenceKind):ModelJob[] {
	return hasSaved ? MODEL_JOBS.filter((job) => stackColumnOf(job) === id) : [];
}

/** The servers the player added that a job runs on: a column each, after the cards. */
const addedColumns = computed(() => [...new Set(MODEL_JOBS.map(stackColumnOf).filter((id):id is CustomServerID => isCustomServerID(id)))].filter(() => hasSaved));

/** Every column: a card for each route, then each server the player added, by its name. */
const columns = computed(() => [
	...ROUTES.map((r) => ({ ...r, isRoute: true })),
	...addedColumns.value.map((id) => ({ id, label: MODEL_SERVERS[id].name, isRoute: false })),
]);

onMounted(() => {
	// The saved picks' servers are asked at once, so a reason they cannot start shows before Continue is pressed.
	if (hasSaved && picks.draft.inference === 'lmstudio') {
		void askServer('lmstudio');
	}
	if (hasSaved && asksLlamaServer(picks.draft)) {
		void askServer('llama');
	}
});
/** The route's dialog, open over the cards, and the card it flies out of. */
const dialog = ref<{ from:HTMLElement | undefined } | undefined>();
/** The whole picker, a job at a time, open over the cards. */
const advanced = ref(false);
/** The tab Advanced opens on: a job's line under the cards opens it on that job. */
const advancedTab = ref<ModelJob>('thinks');

/** Opens Advanced on `job`'s tab. */
function openJob(job:ModelJob):void {
	advancedTab.value = job;
	advanced.value = true;
}

// Advanced makes each pick the menu's at once: closed, the columns and Continue show where every job now runs.
watch(advanced, (open) => {
	if (open) {
		return;
	}
	const now = prefs();
	const fresh = { ...Object.fromEntries(MODEL_JOBS.flatMap((job) => JOB_PREFS[job].map((key) => [key, now[key]]))), browserModel: now.browserModel || picks.draft.browserModel };
	Object.assign(picks.draft, fresh);
	Object.assign(saved, fresh);
	route.value = now.inference;
});

/** The route's server, if it has one. */
const server = computed(() => (route.value === 'browser' ? undefined : MODEL_SERVERS[route.value]));

function pickRoute(kind:InferenceKind, ev:Event):void {
	frozen.value = {
		columns: Object.fromEntries(MODEL_JOBS.map((job) => [job, columnOf(job)])),
		states: Object.fromEntries(MODEL_JOBS.map((job) => [job, { ...picks.states[job] }])) as { [job in ModelJob]:JobState },
	};
	route.value = kind;
	picks.choose(kind);
	dialog.value = { from: ev.currentTarget instanceof HTMLElement ? ev.currentTarget : undefined };
}

function back():void {
	frozen.value = undefined;
	picks.cancelAll();
	Object.assign(picks.draft, saved);
	route.value = saved.inference;
	dialog.value = undefined;
}

async function go():Promise<void> {
	if ((await picks.apply()).isDone) {
		emit('chosen');
	}
}
</script>

<template>
	<div class="inference-picker">
		<div class="choices">
			<div v-for="c in columns" :key="c.id" class="column" :class="{ added: !c.isRoute }">
				<button
					v-if="c.isRoute"
					type="button"
					class="choice"
					:class="[c.id, { on: route === c.id }]"
					:disabled="c.id === 'browser' && !!inferenceSetup.unsupported"
					@click="pickRoute(c.id, $event)"
				>
					<img v-if="c.id === 'lmstudio'" src="/lmstudio/logo.png" alt="">
					<LlamaAppIcon v-else-if="c.id === 'llama'" class="glyph" />
					<svg v-else class="glyph window" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M3 9h18" /><circle class="dot" cx="6" cy="6.75" r="0.9" /><circle class="dot" cx="8.75" cy="6.75" r="0.9" /><circle class="dot" cx="11.5" cy="6.75" r="0.9" /></svg>
					<b>{{ c.label }}</b>
					<!-- Until models were first picked: the route that holds every reply to the Arc's grammar. -->
					<span v-if="c.id === 'llama' && !hasSaved" class="ribbon" title="Runs models fast on your own machine, and holds every reply to what NPCs can do">★ Recommended</span>
					<!-- Only why this browser cannot run models, where it cannot. -->
					<span v-if="c.id === 'browser' && inferenceSetup.unsupported" class="says">{{ inferenceSetup.unsupported.split('\n')[0] }}</span>
				</button>
				<b v-else class="added-name">{{ c.label }}</b>
				<ul v-if="stackOf(c.id).length" class="stack">
					<li v-for="job in stackOf(c.id)" :key="job">
						<button type="button" class="job" :title="stackStateOf(job).note || `Change ${JOB_NAMES[job].toLowerCase()}`" @click="openJob(job)">
							<JobMedallion :job="job" :status="stackStateOf(job).status" :progress="stackStateOf(job).progress" :note="stackStateOf(job).note" />
							<b>{{ JOB_NAMES[job] }}</b>
							<span>{{ stackStateOf(job).label }}</span>
						</button>
					</li>
				</ul>
			</div>
		</div>
		<div class="foot">
			<button type="button" class="advanced" @click="openJob('thinks')">Advanced ›</button>
			<template v-if="hasSaved">
				<p v-if="picks.blocker && !picks.isBusy && !dialog" class="blocker">{{ picks.blocker }}</p>
				<span v-if="picks.isBusy && !dialog" class="bar" role="progressbar" :aria-valuenow="Math.round(picks.overall * 100)" aria-valuemin="0" aria-valuemax="100">
					<i :style="{ width: `${picks.overall * 100}%` }" />
				</span>
				<button type="button" class="primary" :disabled="picks.isBusy || !!picks.blocker" @click="go">
					{{ picks.toDownloadGB && !picks.isBusy ? `Download ${Math.round(picks.toDownloadGB * 10) / 10} GB and continue ▶` : 'Continue ▶' }}
				</button>
			</template>
		</div>

		<ModelPopover :open="advanced" place="middle" label="Which model does each job" @close="advanced = false">
			<button type="button" class="back" @click="advanced = false">‹ Back</button>
			<ModelCard v-if="advanced" action="start" :startTab="advancedTab" @chosen="emit('chosen')" />
		</ModelPopover>
		<Teleport to="body">
			<HudDialog
				:open="!!dialog"
				:title="server ? `Set up ${server.inSentence}` : 'In this browser'"
				:width="760"
				:from="dialog?.from"
				close-label="Back"
				@close="back"
			>
				<div class="ready">
					<ServerSetup v-if="server" :route="server.kind" />
					<RouteReady :picks="picks" :server="server" :place-of="columnOf" @go="go" />
				</div>
			</HudDialog>
		</Teleport>
	</div>
</template>

<style scoped>
/* The three routes side by side. */
.inference-picker {
	font-family: var(--font);
	color: var(--ink);
	text-align: left;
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

/* A column a route: its card, and the jobs that run there stacked under it. */
.choices {
	display: flex;
	align-items: flex-start;
	gap: 12px;
}

.column {
	flex: 1 1 0;
	min-width: 0;
	display: flex;
	flex-direction: column;
	gap: 8px;
}

/* A server the player added that a job runs on: a slim column, its name for a card. */
.column.added {
	flex: 0.6 1 0;
}

.added-name {
	padding: 6px 4px 0;
	font-size: 15px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.stack {
	margin: 0;
	padding: 0;
	list-style: none;
	display: flex;
	flex-direction: column;
	gap: 6px;
}

/* Each job's line opens Advanced on its tab. */
.job {
	--medallion: 28px;
	width: 100%;
	display: grid;
	grid-template-columns: auto minmax(0, 1fr);
	column-gap: 8px;
	align-items: center;
	padding: 3px 6px 3px 0;
	font: inherit;
	font-size: 13px;
	line-height: 1.2;
	text-align: left;
	color: inherit;
	background: none;
	border: 0;
	border-radius: var(--radius-small);
	cursor: pointer;
	transition: background var(--quick) var(--ease-out);
}

.job:hover {
	background: var(--parchment-deep);
}

.job:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
}

.job > :first-child {
	grid-row: span 2;
}

.job span {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	opacity: 0.85;
}

/* Under the columns: Advanced on the left, and, with models picked before, Continue on the right. */
.foot {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px 12px;
	margin-top: 12px;
}

.foot .blocker {
	flex: 1 1 200px;
	text-align: right;
}

.foot .bar {
	flex: 0 1 160px;
	margin-left: auto;
}

.foot .primary {
	margin-left: auto;
}

.choice {
	position: relative;
	min-width: 0;
	min-height: 150px;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 6px;
	padding: 16px 12px;
	text-align: center;
	border: var(--line) solid var(--ink);
	border-radius: var(--radius);
	box-shadow: var(--shadow);
	transition: transform var(--quick) var(--ease-out);
}

.choice:hover:not(:disabled) {
	transform: translateY(-2px);
}

/* The route picked last: a gold ring. */
.choice.on {
	box-shadow: 0 0 0 var(--line) var(--gold), var(--shadow);
}

.choice img,
.glyph {
	width: 56px;
	height: 56px;
	border-radius: 14px;
}

.choice img {
	box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.5);
}

.glyph {
	padding: 9px;
	fill: none;
	stroke: currentColor;
	stroke-width: 1.6;
	stroke-linecap: round;
	stroke-linejoin: round;
	background: rgba(255, 255, 255, 0.12);
	box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.4);
}

.choice b {
	font-size: 21px;
}

.says {
	font-size: 14px;
	opacity: 0.85;
}

/* LM Studio's own blue, from its logo; the Llama app a warm dark brown. */
.choice.lmstudio {
	color: #fff;
	background: linear-gradient(135deg, #6b74ed, #5018c0);
}

.choice.llama {
	color: #f4ead2;
	background: linear-gradient(135deg, #3a3530, #15120f);
}

/* The route to start with: a gold chip astride the card's bottom edge. */
.ribbon {
	position: absolute;
	bottom: 0;
	left: 50%;
	transform: translate(-50%, 50%);
	/* A pixel more above than below: the font's capitals stand a pixel above the cap line it gives. */
	padding: 6px 12px 5px;
	font-size: 13px;
	font-weight: 700;
	letter-spacing: 0.04em;
	/* Trimmed to its capitals, so the padding alone places them: the font leaves more room above them than below. */
	text-box: trim-both cap alphabetic;
	white-space: nowrap;
	color: var(--ink);
	background: linear-gradient(180deg, #f6d77a, var(--gold));
	border: var(--line-thin) solid var(--ink);
	border-radius: 999px;
	box-shadow: var(--shadow);
}

.choice.browser {
	background: color-mix(in srgb, var(--gold) 22%, var(--parchment));
}

.choice.browser:hover:not(:disabled) {
	background: color-mix(in srgb, var(--gold) 34%, var(--parchment));
}

/* A browser window: its frame, title bar and three dots. */
.glyph.window {
	padding: 9px;
	stroke: var(--ink);
	stroke-width: 1.6;
	background: var(--parchment);
	box-shadow: 0 0 0 var(--line-thin) var(--ink);
}

.glyph.window .dot {
	fill: var(--gold-deep);
	stroke: none;
}

.advanced {
	/*
	 * No padding, and at the foot of its row rather than centered beside the taller Continue: its text sits as far from the
	 * card's left edge as from its bottom, as Continue lines up with the cards' right edge.
	 */
	align-self: flex-end;
	padding: 0;
	font-size: 14px;
	font-weight: 700;
	background: none;
	border: 0;
	opacity: 0.7;
}

.advanced:hover {
	opacity: 1;
	text-decoration: underline;
}

.back {
	align-self: flex-start;
	margin-bottom: 8px;
	padding: 4px 12px;
	font-size: 14px;
	font-weight: 700;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

.back:hover {
	background: var(--parchment-deep);
}

/* The route's dialog: its steps, what it downloads, and the button under them. */
.ready {
	display: flex;
	flex-direction: column;
	gap: 14px;
	font-family: var(--font);
	color: var(--ink);
	text-align: left;
}

.blocker {
	margin: 0;
	font-size: 15px;
}

.blocker {
	color: var(--health);
}

.bar {
	height: 8px;
	overflow: hidden;
	background: var(--ink-soft);
	border-radius: 999px;
}

.bar i {
	display: block;
	height: 100%;
	background: var(--gold-deep);
	border-radius: 999px;
	transition: width var(--slow) linear;
}

.primary {
	align-self: flex-end;
	min-height: 46px;
	padding: 8px 22px;
	font-size: 17px;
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

@media (max-width: 560px) {
	.choices {
		flex-direction: column;
		align-items: stretch;
	}

	.choice {
		min-height: 110px;
	}
}

@media (prefers-reduced-motion: reduce) {
	.choice,
	.primary {
		transition: none;
	}
}
</style>
