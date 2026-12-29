<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { uniq } from 'arc-director/utils';
import { ArcFormat } from 'arc-director';
import { ARC_BENCH, ARC_BENCH_VERSION, ARC_FORMAT_WORDS, DECISION_BENCH, DECISION_BENCH_VERSION, GAMEMASTER_BENCH, GAMEMASTER_BENCH_VERSION, type BenchScore, type SkillScore } from 'arc-director/bench';
import { modelLabel, type HudModel } from './hud-model';
import HudDialog from './HudDialog.vue';
import HudSwitch from './HudSwitch.vue';
import { benchArcWriting, benchDecisions, candidateName, canResumeBench, dropStoppedBench, JEV_CANDIDATE, skipBenchModel, stopBench, xaiCandidates, type BenchKind, type BenchRow, type BenchRun } from '../director/bench';
import { HOSTED } from '../director/hosted';
import { clearURLBench, parseURLBool, setupHref, writeURLBench } from '../engine/url-view';
import { BROWSER_MODELS, SKALDIC_LAYA, inferenceSetup, listLMStudioModels, lmStudio, type BrowserModel } from '../director/inference';
import { usePrefs } from './use-prefs';

const props = defineProps<{
	hud:HudModel;
	kind:BenchKind;
}>();

/** What each bench asks, and of whom. */
const BENCHES = {
	decision: {
		title: 'ArcSelector Bench',
		version: DECISION_BENCH_VERSION,
		cases: DECISION_BENCH,
		hint: `How well each model picks the best option in ${DECISION_BENCH.length} game situations. Every option is rated: full points for the best, some for one that still helps, none for a bad one. Each situation is asked once with each option first (up to four times), and the worst answer counts, so always picking the first option doesn't pay. No menu settings change the result.`,
		run: (ids:string[], rows:BenchRow[], run:BenchRun) => benchDecisions(ids, lmStudio.models, rows, run),
		// Harm here is only a pick rated 0, which the score already counts as nothing, so no harm count.
		harm: false,
	},
	arc: {
		title: 'ArcDirector Bench',
		version: ARC_BENCH_VERSION,
		cases: ARC_BENCH,
		hint: `How well each model gets NPCs to their goals in ${ARC_BENCH.length} game situations, each played out like the game. Plays the Arc format picked here, and uses the Thinking and Context window settings from the Arc Director menu, with 16 cases at once on LM Studio (8 for a model over 12 GB), each with the context one parallel thinker gets (8k on Auto); each model samples as its makers recommend, at the Temperature set here when it is, as the Temp column shows. Each cell is the share of goals reached, ± how far another run would likely land from it, then (red) how many situations were left worse off than doing nothing, fails included. Doing nothing scores 0%.`,
		run: (ids:string[], rows:BenchRow[], run:BenchRun, title:string) => benchArcWriting(title, ARC_BENCH, ids, rows, run),
		harm: true,
	},
	gamemaster: {
		title: 'ArcMaster Bench',
		version: GAMEMASTER_BENCH_VERSION,
		cases: GAMEMASTER_BENCH,
		hint: `How well each model runs the game as its gamemaster in ${GAMEMASTER_BENCH.length} game situations, each played out like the game: a player asks, and the world the gamemaster leaves decides. Uses the same settings and shows the same numbers as the ArcDirector Bench.`,
		run: (ids:string[], rows:BenchRow[], run:BenchRun, title:string) => benchArcWriting(title, GAMEMASTER_BENCH, ids, rows, run),
		harm: true,
	},
};

/** The benches in the order the menus list them. */
const KINDS:readonly BenchKind[] = ['arc', 'decision', 'gamemaster'];

const LEVELS = [{ level: 1, label: 'Easy' }, { level: 2, label: 'Medium' }, { level: 3, label: 'Hard' }] as const;

const bench = computed(() => BENCHES[props.kind]);
const rows = computed(() => props.hud.benchRows[props.kind]);
/** The score columns: each skill, then each difficulty level, but for a quick check, which plays only some of the levels. */
const columns = computed(() => [
	...uniq(bench.value.cases.map((c) => c.skill)).map((skill) => ({ key: skill, label: skill, level: false, of: (s:BenchScore) => s.skills[skill] })),
	...rows.value.some((row) => row.quick) ? [] : LEVELS.map((l) => ({ key: l.label, label: l.label, level: true, of: (s:BenchScore) => s.levels[l.level] })),
]);
/** The link the page opened with: the bar starts at its settings, and at the defaults for those it lacks or does not know. */
const link = new URLSearchParams(window.location.search);
/** A quick check: per skill, its medium case, and more levels as the model's slots allow, once, all at once. The full run is the bench's score. */
const quick = ref(parseURLBool(link.get('quick')) ?? false);
const REPEATS = [1, 2, 3, 5, 10];
/**
 * Times each case runs in a full run, each time in another form (other names, the goal said another way, other
 * numbers): three play them all. More runs, less noise, and from two each score says how noisy it is.
 */
const repeats = ref(REPEATS.find((n) => String(n) === link.get('runs')) ?? 3);
/** Which forms the runs play: one seed plays the same forms, so only scores of one seed compare. */
const seed = ref(linkSeed(link.get('seed')) ?? 0);
/** The temperature every model of an arc bench samples at, over its makers' settings; undefined for their own. */
const temperature = ref(linkTemperature(link.get('temp')));

/** xAI's models, with its key on the dev server: they do both benches. */
const xai = ref<{ id:string; label:string }[]>([]);
onMounted(async () => {
	// Opened from the main menu, nothing may have listed LM Studio's models yet.
	void listLMStudioModels();
	xai.value = await xaiCandidates();
});

const live = usePrefs();
/** The Arc format an arc bench plays, whatever the menu's: its word in a link, and its name. */
const ARC_FORMATS:readonly { format:ArcFormat; label:string; word:string }[] = Object.entries(ARC_FORMAT_WORDS).map(([word, format]) => ({ format, word, label: Object.entries(ArcFormat).find(([, value]) => value === format)?.[0] ?? word }));
const arcFormat = ref<ArcFormat>(ARC_FORMATS.find((f) => f.word === link.get('format'))?.format ?? ArcFormat.ArcText);
const THINK_CAPS:readonly { cap:number | undefined; label:string; word:string }[] = [
	{ cap: 500, label: '500', word: '500' },
	{ cap: 1000, label: '1000', word: '1000' },
	{ cap: undefined, label: 'None', word: 'none' },
];
/** Most tokens an arc bench's thought may reason before its case fails; undefined for no cap. */
const thinkCap = ref<number | undefined>((THINK_CAPS.find((c) => c.word === link.get('think-cap')) ?? { cap: 1000 }).cap);
// The address bar links to the bench open and its bar as set; the ArcSelector Bench has no format or think cap.
watch([() => props.kind, seed, temperature, arcFormat, repeats, thinkCap, quick], () => writeURLBench(props.kind, {
	seed: String(seed.value),
	runs: String(repeats.value),
	quick: quick.value ? '1' : '0',
	...props.kind === 'decision' ? {} : {
		format: ARC_FORMATS.find((f) => f.format === arcFormat.value)?.word,
		'think-cap': THINK_CAPS.find((c) => c.cap === thinkCap.value)?.word,
		temp: temperature.value === undefined ? undefined : String(temperature.value),
	},
}), { immediate: true });
/** How the next run goes, as the options say. */
const runOpts = computed(():BenchRun => ({
	quick: quick.value,
	repeats: quick.value ? 1 : repeats.value,
	seed: seed.value,
	...props.kind === 'decision' ? {} : { arcFormat: arcFormat.value, thinkCap: thinkCap.value },
	...props.kind === 'decision' || temperature.value === undefined ? {} : { temperature: temperature.value },
}));
/** A stopped run of this bench can go on: the same models ticked, run alike, the menu's thinking settings as they were. */
const resumable = computed(() => !props.hud.benchRunning && rows.value.some((row) => row.stopped) && canResumeBench(rows.value, props.hud.benchPick[props.kind], runOpts.value, live));
/** Stop was pressed: the cases thinking end at their next answer. */
const stopping = ref(false);
/** The candidate whose Skip was pressed, while its cases thinking end. */
const skipping = ref<string>();

/**
 * Jev (with its key) and every server model pick; only chat models write arcs. The game's browser models do both,
 * where this browser runs them, as do xAI's (with its key).
 */
const candidates = computed(() => [
	...(props.kind === 'decision' && HOSTED.jev ? [{ id: JEV_CANDIDATE, label: JEV_CANDIDATE }] : []),
	...lmStudio.models.filter((m) => props.kind === 'decision' || !m.decision).map((m) => ({ id: m.id, label: modelLabel(m) })),
	...(inferenceSetup.unsupported ? [] : BROWSER_MODELS.map((m) => ({ id: m.model, label: `${candidateName(m.model)}${browserDownload(m)}` }))),
	...(props.kind === 'decision' && !inferenceSetup.unsupported
		? [{ id: SKALDIC_LAYA.model, label: `${candidateName(SKALDIC_LAYA.model)}${inferenceSetup.models[SKALDIC_LAYA.model].cached ? '' : ` · ${SKALDIC_LAYA.sizeGB} GB to download`}` }]
		: []),
	...xai.value,
]);

/** The hint's first sentence, always shown; the rest opens under it. */
const hintHead = computed(() => bench.value.hint.slice(0, bench.value.hint.indexOf('. ') + 1));
const hintRest = computed(() => bench.value.hint.slice(bench.value.hint.indexOf('. ') + 2));

/** What the search box holds; the models whose names hold it are shown. */
const search = ref('');
const shown = computed(() => {
	const words = search.value.trim().toLowerCase();
	return candidates.value.filter((c) => c.label.toLowerCase().includes(words));
});

/** What a browser model not downloaded yet costs to fetch; nothing once it is here. */
function browserDownload(m:BrowserModel):string {
	return inferenceSetup.models[m.model]?.cached ? '' : ` · ${m.downloadGB} GB to download`;
}

/** A seed a link gives: a whole number from 0. */
function linkSeed(raw:string | null):number | undefined {
	const n = raw === null || raw.trim() === '' ? NaN : Number(raw);
	return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** A temperature a link or the input gives: a number from 0 to 2; undefined, the makers' own, for anything else. */
function linkTemperature(raw:string | null):number | undefined {
	const t = raw === null || raw.trim() === '' ? NaN : Number(raw);
	return t >= 0 && t <= 2 ? t : undefined;
}

/** No model to pick: off to the init screen, which comes back to this bench, as it is set, once continued from. */
function setUp():void {
	window.location.assign(setupHref());
}

function close():void {
	clearURLBench();
	props.hud.bench = null;
}

/** Benches the models ticked, from the start. */
function test():Promise<void> {
	dropStoppedBench();
	return run();
}

/** Benches the models ticked, going on from the stopped run where it still can. */
async function run():Promise<void> {
	props.hud.benchRunning = true;
	try {
		await bench.value.run([...props.hud.benchPick[props.kind]], rows.value, runOpts.value, bench.value.title);
	}
	finally {
		props.hud.benchRunning = false;
		stopping.value = false;
		skipping.value = undefined;
	}
}

function stop():void {
	stopping.value = true;
	stopBench();
}

function skip(row:BenchRow):void {
	skipping.value = row.id;
	skipBenchModel();
}

/** Whether `row` is the candidate being benched now. */
function isRunning(row:BenchRow):boolean {
	return props.hud.benchRunning && row.started && !row.score;
}

/** Mean time to think per case, and how many cases thought at once while it was timed. */
function speed(score:BenchScore):string {
	const ms = score.msPerTrial;
	const time = ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
	return score.parallel > 1 ? `${time} ×${score.parallel}` : time;
}

function speedTitle(score:BenchScore | undefined):string | undefined {
	return score && score.parallel > 1 ? `Mean time to think per case, timed with ${score.parallel} cases at once` : undefined;
}

/** A share as a whole percent. */
function percent(share:number):string {
	return `${Math.round(100 * share)}%`;
}

/** A score's standard error, in percentage points, when its repeats tell it. */
function error(score:SkillScore):string {
	return score.se === undefined ? '' : `±${Math.round(100 * score.se)}`;
}

function cellTitle(score:SkillScore):string {
	return `${score.right} of ${score.total} reached${score.harmful ? `, ${score.harmful} left worse off` : ''}`;
}

/** The whole run's wall time. */
function wall(score:BenchScore):string {
	const s = score.wallMs / 1000;
	return s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`;
}

/** What a total is, each skill counted once, and what it compares with: other quick scores, or scores at its seed. */
function totalTitle(row:BenchRow):string {
	const format = ARC_FORMATS.find((f) => f.format === row.score?.arcFormat)?.label;
	const cap = row.score?.thinkCap;
	const temp = format ? row.score?.sampling?.temperature : undefined;
	const at = `${row.score?.seed === undefined ? '' : ` at seed ${row.score.seed}`}${format ? ` in the ${format} format` : ''}${cap === undefined ? '' : ` with a think cap of ${cap} tokens`}${temp === undefined ? '' : ` at temperature ${temp}`}`;
	return row.quick
		? `Quick score${at}: compare it only with other quick scores`
		: `The mean of the skills' scores${at}: compare it only with scores at the same seed${format ? ', format, think cap and temperature' : ''}`;
}

function totalCell(row:BenchRow):string {
	if (!row.score) {
		return !row.started ? 'waiting' : row.total ? `${row.done}/${row.total}…` : 'loading…';
	}
	if (row.stopped) {
		return `stopped at ${row.done}/${row.total}`;
	}
	if (row.skipped) {
		return `skipped at ${row.done}/${row.total}`;
	}
	return `${percent(row.score.total.mean)} ${error(row.score.total)}${row.quick ? ' quick' : ''}`;
}
</script>

<template>
	<HudDialog open :title="bench.title" :width="1700" :height="1400" @close="close">
		<template #title>
			<nav class="kinds" role="tablist" aria-label="Benches">
				<button
					v-for="k in KINDS"
					:key="k"
					type="button"
					role="tab"
					class="kind"
					:class="{ on: k === kind }"
					:aria-selected="k === kind"
					@click.stop="hud.bench = k"
				>
					<svg class="mark" viewBox="0 0 80 80" aria-hidden="true">
						<circle class="face" cx="40" cy="40" r="30" />
						<g class="glyph" transform="translate(22.4 22.4) scale(1.47)">
							<template v-if="k === 'arc'">
								<!-- The game's witch's hat, its tip curled round, a crease along its brim. -->
								<g transform="translate(.2 .3) scale(.0459)">
									<path class="fill" d="M62 72C90 58 140 55 175 70C215 88 250 130 280 175C300 210 320 240 360 255C400 265 440 262 478 268C470 300 430 330 380 365C320 405 250 430 170 442C120 448 80 448 52 446C75 410 110 360 135 310C155 260 150 200 138 150C130 120 115 105 95 100C78 96 66 104 66 118C66 128 74 132 80 128C70 142 40 136 34 116C28 96 42 78 62 72Z" />
									<path class="crease" d="M64 436C150 398 262 340 462 274" />
								</g>
							</template>
							<template v-else-if="k === 'decision'">
								<!-- One way forks into three; the one taken ends in a solid dot. -->
								<path d="M12 14.5C12 10.5 5 11 5 7.1M12 14.5V7.1" />
								<circle cx="5" cy="5" r="2.1" />
								<circle cx="12" cy="5" r="2.1" />
								<path d="M12 21v-6.5c0-4 7-3.5 7-7" />
								<circle class="chosen" cx="19" cy="5" r="2.6" />
							</template>
							<template v-else>
								<!-- A quill in its ink pot, the plume split in three tufts, its shaft cut through it. -->
								<path class="fill" d="M8.4 14.6C8.6 9.4 12.8 4.4 21.2 2.2c-.2 2.2-1 3.8-2.3 4.8l1.6-.2c-.7 1.8-1.8 3-3.1 3.8l1.6.1c-1 1.4-2.4 2.3-4 2.8l1.1.6c-2 1.1-4.2 1.3-6.4.6zM9.7 14C11.5 9.2 14.9 5.6 20.2 3.3l.2.4c-5.1 2.4-8.4 5.9-10.1 10.4z" />
								<path class="fill" d="M8 15.1l.8.3-.9 2.2-.7-.1z" />
								<path class="fill" d="M3.6 18.6c0-1.6 1.3-2.4 4.4-2.4s4.4.8 4.4 2.4v1.8c0 1-.8 1.6-1.8 1.6H5.4c-1 0-1.8-.6-1.8-1.6zM5 19.4h6v.6H5zM5.6 15.4h4.8v1.1H5.6z" />
							</template>
						</g>
					</svg>
					<span class="words">
						<b>{{ BENCHES[k].title }}</b>
						<span class="sub">v{{ BENCHES[k].version }} · {{ BENCHES[k].cases.length }} cases</span>
					</span>
				</button>
			</nav>
		</template>
		<details class="hint">
			<summary>{{ hintHead }}</summary>
			{{ hintRest }} A browser model downloads first if this browser does not have it yet.
		</details>
		<div class="find">
			<input v-model="search" class="search" type="search" placeholder="Search models…">
			<span class="count">{{ hud.benchPick[kind].length }} picked</span>
			<button type="button" class="clear" :disabled="hud.benchRunning || hud.benchPick[kind].length === 0" @click.stop="hud.benchPick[kind] = []">Clear</button>
		</div>
		<div class="models" :class="{ none: candidates.length === 0, short: rows.length > 0 }">
			<button v-if="candidates.length === 0" type="button" class="act setup" @click.stop="setUp">
				Set up where models run
			</button>
			<label v-for="c in shown" :key="c.id" class="model" :class="{ on: hud.benchPick[kind].includes(c.id) }">
				<input v-model="hud.benchPick[kind]" type="checkbox" :value="c.id" :disabled="hud.benchRunning">
				{{ c.label }}
			</label>
		</div>
		<div class="bar">
			<label class="option" title="Which names, wordings and numbers the runs play. Every seed is as fair as any other, so compare scores only at the same seed. A model that scores well at one seed and worse at another learned the bench by heart, not the skills.">
				Seed
				<input v-model.number="seed" class="seed" type="number" min="0" step="1" :disabled="hud.benchRunning">
			</label>
			<label class="option" :class="{ moot: kind === 'decision' }" :title="kind === 'decision' ? 'A pick is the likeliest option, never a sample, so this bench has no temperature to set.' : 'The temperature every model samples at, over the rest of its makers\' settings. Empty: each model\'s makers\' own. Compare scores only at the same temperature.'">
				Temperature
				<input class="seed" type="number" min="0" max="2" step="0.05" placeholder="Auto" :value="temperature ?? ''" :disabled="hud.benchRunning || kind === 'decision'" @change="temperature = linkTemperature(($event.target as HTMLInputElement).value)">
			</label>
			<label v-if="kind !== 'decision'" class="option" title="How the models write their Arcs: as text, or as JSON held to a schema. Compare scores only in the same format.">
				Arc format
				<select v-model="arcFormat" class="repeats" :disabled="hud.benchRunning">
					<option v-for="f in ARC_FORMATS" :key="f.format" :value="f.format">{{ f.label }}</option>
				</select>
			</label>
			<label class="option" :class="{ moot: quick }" title="How many times to run each case, each time with other names, wording and numbers; 3 runs play every form. More runs give steadier scores, and from 2 runs each score shows ± how much it could vary. Each run takes as long as another full test.">
				Runs per case
				<select v-model.number="repeats" class="repeats" :disabled="hud.benchRunning || quick">
					<option v-for="n in REPEATS" :key="n" :value="n">{{ n }}</option>
				</select>
			</label>
			<label class="option" :class="{ moot: kind === 'decision' }" :title="kind === 'decision' ? 'A pick is one answer with reasoning off, so this bench has no thinking to cap.' : 'Most tokens a thought may reason. A thought that goes past it is stopped there, and its case fails: these cases should never need to think that long. Compare scores only under the same cap.'">
				Think cap
				<select v-model="thinkCap" class="repeats" :disabled="hud.benchRunning || kind === 'decision'">
					<option v-for="c in THINK_CAPS" :key="c.label" :value="c.cap">{{ c.label }}</option>
				</select>
			</label>
			<label class="option" title="Tries a few cases per skill instead of all of them, all at once: its medium case, its hard one too when the model has room for twice as many cases at once as there are skills, and all three from three times as many. Each skill scores the mean of those. Quicker, but rougher. Runs per case is ignored. Compare quick scores only with other quick scores.">
				Quick
				<HudSwitch :on="quick" :disabled="hud.benchRunning" @toggle="quick = !quick" />
			</label>
			<div class="actions">
				<button v-if="hud.benchRunning" type="button" class="act" :disabled="stopping" @click.stop="stop">
					{{ stopping ? 'Stopping…' : 'Stop' }}
				</button>
				<template v-else>
					<button v-if="resumable" type="button" class="act" title="Goes on with the cases not scored yet" @click.stop="run">
						Resume
					</button>
					<button type="button" class="act" :disabled="hud.benchPick[kind].length === 0" @click.stop="test">
						Test
					</button>
				</template>
			</div>
		</div>
		<table v-if="rows.length > 0" class="stats">
			<thead>
				<tr>
					<th>Model</th>
					<th title="The sampling temperature the model ran at: its makers' own, or the Temperature set">Temp</th>
					<th>Speed</th>
					<th title="The whole run, warm-up included">Time</th>
					<th v-for="c in columns" :key="c.key" :class="{ level: c.level }">{{ c.label }}</th>
					<th>Fails</th>
					<th>Total</th>
				</tr>
			</thead>
			<tbody>
				<tr v-for="row in rows" :key="row.id" class="row">
					<td :title="row.score?.error">{{ candidateName(row.id) }}</td>
					<td>{{ row.score?.sampling?.temperature ?? '' }}</td>
					<td :title="speedTitle(row.score)">{{ row.score ? speed(row.score) : '' }}</td>
					<td>{{ row.score ? wall(row.score) : '' }}</td>
					<td v-for="c in columns" :key="c.key" :class="{ level: c.level }" :title="row.score && cellTitle(c.of(row.score))">
						<template v-if="row.score">
							<!-- One line, so no space falls between the share and its harm. -->
							<span class="right">{{ percent(c.of(row.score).mean) }}</span><span class="error">{{ error(c.of(row.score)) }}</span><span v-if="bench.harm" class="harmful">{{ c.of(row.score).harmful ? `−${c.of(row.score).harmful}` : '' }}</span>
						</template>
					</td>
					<td :title="row.score?.error">{{ row.score?.failed || '' }}</td>
					<td :title="totalTitle(row)">
						{{ totalCell(row) }}
						<button v-if="isRunning(row)" type="button" class="skip" :disabled="stopping || skipping === row.id" title="Ends this model's run now, keeping what it scored, and goes on with the next" @click.stop="skip(row)">
							{{ skipping === row.id ? 'Skipping…' : 'Skip' }}
						</button>
					</td>
				</tr>
			</tbody>
		</table>
	</HudDialog>
</template>

<style scoped>
/* The three benches, as the model picker's tabs: each its mark, name and version, standing on the header's rule,
the open one gold like a folder's. */
.kinds {
	display: flex;
	align-items: stretch;
	gap: 8px;
	margin-bottom: -10px;
	font-size: 15px;
	font-weight: 400;
}

.kind {
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 6px 14px 10px 8px;
	font: inherit;
	color: var(--ink);
	text-align: left;
	cursor: pointer;
	background: none;
	border: 0;
	border-radius: 12px 12px 0 0;
	transition: background var(--quick) var(--ease-out);
}

.kind:hover {
	background: color-mix(in srgb, var(--gold) 22%, transparent);
}

.kind.on {
	background: var(--gold);
}

.kind:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: -2px;
}

.mark {
	flex: 0 0 auto;
	width: 46px;
	height: 46px;
	fill: none;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.face {
	fill: var(--model-face);
	stroke: var(--model-idle-line);
	stroke-width: 2.5;
}

.kind.on .face {
	stroke: var(--ink);
}

.glyph {
	stroke: var(--model-idle-ink);
	stroke-width: 1.6;
}

.kind.on .glyph {
	stroke: var(--ink);
}

.glyph .crease {
	stroke: var(--model-face);
	stroke-width: 11;
}

.glyph .fill {
	fill: var(--model-idle-ink);
	fill-rule: evenodd;
	stroke: none;
}

.kind.on .glyph .fill {
	fill: var(--ink);
}

.glyph .chosen {
	fill: var(--model-idle-ink);
	stroke: none;
}

.kind.on .glyph .chosen {
	fill: var(--ink);
}

.words {
	display: flex;
	flex-direction: column;
	line-height: 1.2;
}

.words b {
	font-size: 17px;
}

.sub {
	font-size: 13px;
	opacity: 0.8;
}

.hint {
	margin: 0 0 12px;
	font-size: 14px;
	opacity: 0.8;
}

.hint summary {
	cursor: pointer;
}

/* With results under it, the list gives them room. */
.models.short {
	max-height: clamp(110px, 22vh, 300px);
}

/* The search, how many are picked, and Clear. */
.find {
	display: flex;
	align-items: center;
	gap: 12px;
	margin-bottom: 8px;
	font-size: 14px;
}

.search {
	flex: 1 1 auto;
	padding: 4px 10px;
	font: inherit;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

.clear {
	padding: 0;
	font: inherit;
	color: var(--ink);
	text-decoration: underline;
	cursor: pointer;
	background: none;
	border: 0;
}

.clear:disabled {
	opacity: 0.45;
	cursor: default;
}

/* Every model a checkbox, in as many columns as the width holds; seven rows on a short screen, more as it allows. */
.models {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
	align-content: start;
	column-gap: 24px;
	max-height: clamp(150px, 38vh, 460px);
	overflow-y: auto;
	padding: 6px 10px;
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

/* No model to pick: the list holds one large button to the init screen, in its middle. */
.models.none {
	display: flex;
	align-items: center;
	justify-content: center;
}

.act.setup {
	padding: 22px 48px;
	font-size: 24px;
}

.model {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 1px 4px;
	font-size: 14px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	border-radius: 6px;
	cursor: pointer;
}

.model.on {
	background: var(--gold);
}

.model input {
	flex: 0 0 auto;
	accent-color: var(--ink);
}

/* The settings in one row under the list, Test at its end. */
.bar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 10px 26px;
	margin-top: 12px;
}

.actions {
	display: flex;
	gap: 8px;
	margin-left: auto;
}

.option {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 14px;
	cursor: pointer;
}

/* Runs per case, while the quick check makes it one. */
.option.moot {
	opacity: 0.45;
	cursor: default;
}

/* Outlined, as the dialog's Close. */
.act {
	padding: 6px 18px;
	font: inherit;
	font-size: 16px;
	font-weight: 700;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	box-shadow: var(--shadow);
	cursor: pointer;
}

.act:hover:not(:disabled) {
	background: var(--parchment-deep);
}

.act:disabled {
	opacity: 0.5;
	cursor: default;
}

button:focus-visible,
select:focus-visible,
input:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

.stats {
	width: 100%;
	margin-top: 16px;
	border-collapse: collapse;
	/* Smaller on a narrow screen, so a row of every skill still fits. */
	font-size: clamp(10px, 0.8vw, 14px);
}

.stats th,
.stats td {
	text-align: left;
	padding: 4px 6px 4px 0;
	border-bottom: 1px solid var(--ink-soft);
	white-space: nowrap;
}

/* A model's name keeps room to read: a long one wraps, at most, where the width runs out. */
.stats td:first-child {
	min-width: 9em;
	white-space: normal;
	overflow-wrap: anywhere;
}

.stats th:not(:first-child),
.stats td:not(:first-child) {
	text-align: right;
	font-variant-numeric: tabular-nums;
}

/* A cell's goals reached, how far another run would land from it, then its harm. */
.stats .right {
	color: var(--ink-good);
}

.stats .error:not(:empty) {
	margin-left: 2px;
	font-size: 11px;
	opacity: 0.7;
}

.repeats {
	margin-left: auto;
	padding: 2px 4px;
	font: inherit;
	font-size: 14px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	cursor: pointer;
}

.repeats:disabled {
	cursor: default;
}

.seed {
	width: 56px;
	margin-left: auto;
	padding: 2px 4px;
	font: inherit;
	font-size: 14px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
}

/* Small, beside the running model's progress. */
/* Over its row's right end, just before the Total, so it takes no room of the table's. */
.stats .row {
	position: relative;
}

.stats .skip {
	position: absolute;
	top: 50%;
	right: 6.5em;
	transform: translateY(-50%);
	padding: 0 8px;
	font: inherit;
	font-size: 12px;
	color: var(--ink);
	background: var(--parchment);
	border: var(--line-thin) solid var(--ink);
	border-radius: var(--radius-small);
	cursor: pointer;
}

.stats .skip:hover:not(:disabled) {
	background: var(--parchment-deep);
}

.stats .skip:disabled {
	opacity: 0.5;
	cursor: default;
}

/* Always its own slot, empty with no harm, so the percentages above and below line up. */
.stats .harmful {
	display: inline-block;
	min-width: 1.8em;
	padding-left: 2px;
	text-align: left;
	color: var(--ink-bad);
}

/* The difficulty columns, shaded apart from the skills. */
.stats .level {
	background: var(--parchment-deep);
}

.stats th {
	font-size: 12px;
	font-weight: 700;
	opacity: 0.65;
	text-transform: capitalize;
}
</style>
