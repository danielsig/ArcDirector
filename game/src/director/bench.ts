import { BrowserProvider, DEFAULT_MAX_PARALLEL, HttpProvider, type ArcDirector, JevSystemOne, ModelSystemOne, type Sampling, type SystemOne } from 'arc-director';
import { benchArcs, benchSystemOne, DECISION_BENCH, type ArcCase, type BenchScore, type CaseRun } from 'arc-director/bench';
import { isEqual } from 'arc-director/utils';
import type { HudModelOption } from '../ui/hud-model';
import { AUTO, prefs, type ArcFormatPref, type Prefs } from '../prefs';
import { addReasoning, addXAIReasoning, XAI } from './adapter';
import { storedLog } from './ai-log-sink';
import { HOSTED } from './hosted';
import { askLMStudio, BROWSER_MODELS, lmStudio, SKALDIC_LAYA } from './inference';
import { LM_STUDIO_ROOT } from './server-roots';

/** What a bench asks: System One picks for `choose`, a mind's arcs and lookups, or a gamemaster's arcs. */
export type BenchKind = 'decision' | 'arc' | 'gamemaster';

/** TypeSafe's Jev, benched beside the server's models. */
export const JEV_CANDIDATE = 'Jev (TypeSafe)';

/** An xAI model as a bench candidate: `xai:grok-4.6`, so it is never taken for a local one. */
export const XAI_CANDIDATE = 'xai:';

/** xAI's model under candidate `id`, or undefined for any other candidate. */
function xaiModel(id:string):string | undefined {
	return id.startsWith(XAI_CANDIDATE) ? id.slice(XAI_CANDIDATE.length) : undefined;
}

/** xAI's chat models, as bench candidates; none without its key. Image and video models are left out. */
export async function xaiCandidates():Promise<{ id:string; label:string }[]> {
	if (!HOSTED.xai) {
		return [];
	}
	const res = await fetch('/xai/models').catch(() => undefined);
	const ids = res?.ok ? ((await res.json()) as { data?:{ id:string }[] }).data?.map((m) => m.id) ?? [] : [];
	return ids
		.filter((id) => /^grok/i.test(id) && !/imagine|multi-agent/i.test(id))
		.map((id) => `${XAI_CANDIDATE}${id}`)
		.map((id) => ({ id, label: candidateName(id) }));
}

/**
 * Candidate `id` by name: the model, and where it runs when that is not a server of the player's (in the browser, on
 * xAI). Never how it stands now (loaded, downloaded), so a result row named by it does not go stale.
 */
export function candidateName(id:string):string {
	const xai = xaiModel(id);
	if (xai) {
		return `${xai} · xAI`;
	}
	const browser = BROWSER_MODELS.find((m) => m.model === id) ?? (id === SKALDIC_LAYA.model ? SKALDIC_LAYA : undefined);
	return browser ? `${browser.label} · in your browser` : id;
}

/** The Arc formats an arc bench plays: the text form, or JSON held to a schema. */
export type BenchArcFormat = Extract<ArcFormatPref, 'text' | 'schema'>;

/**
 * How a bench runs: a quick check (per skill, a few of its cases once, in one wave; not the bench's score), times each case runs,
 * each in another form, the seed the forms are drawn at, the Arc format an arc bench plays, and the think cap its
 * thoughts run under (a System One's picks do not reason, so the decision bench has none to hold), and the temperature
 * every model of an arc bench samples at, over its makers' settings (none for their own; a System One picks greedily).
 */
export interface BenchRun { quick?:boolean; repeats?:number; seed?:number; arcFormat?:BenchArcFormat; thinkCap?:number; temperature?:number }

/** One candidate's bench, filled in as its trials land. */
export type BenchRow = {
	id:string;
	/** Its turn came: it loads (the untimed warm-up) until `total` is set. */
	started:boolean;
	done:number;
	total:number;
	/** A quick check, not the bench's score. */
	quick:boolean;
	/** Its run was stopped before every case was scored: `score` is of those that were. */
	stopped:boolean;
	/** Its run was skipped ({@link skipBenchModel}): `score` is of the cases scored by then, and it counts as done. */
	skipped:boolean;
	score?:BenchScore;
};

/** A bench stopped in this tab: its rows, whom it benched and how, and the menu's thinking settings then. */
type Stopped = { rows:BenchRow[]; ids:string[]; run:BenchRun; thinking:string };

/** What a candidate is benched with: its progress, the stop, and a stopped run of it to go on from. */
type BenchCall = { onTrial:(done:number, total:number)=>void; signal:AbortSignal; resume?:BenchScore };

let stopped:Stopped | undefined;
let stopping:AbortController | undefined;
/** What ends the run of the candidate benched now, and no other. */
let skipping:AbortController | undefined;

/** The menu settings a bench's models think by: with any changed, a stopped run's scores are of another run. */
function thinkingOf(p:Readonly<Prefs>):string {
	return JSON.stringify([p.reasoningBudget, p.reasoningEffort, p.contextLength, p.maxParallel, p.numExperts, p.evalBatchSize, p.physicalBatchSize, p.contextCheckpoints, p.batchThoughts]);
}

/** Stops the bench running: no case starts after, and those thinking end uncounted. What was scored stays, to resume. */
export function stopBench():void {
	stopping?.abort();
}

/** Ends the run of the candidate benched now, as {@link stopBench} does, and goes on with the next. */
export function skipBenchModel():void {
	skipping?.abort();
}

/** Whether `rows`' stopped run can go on: the same candidates, run alike, and the menu's thinking settings `p` unchanged. */
export function canResumeBench(rows:BenchRow[], ids:string[], run:BenchRun, p:Readonly<Prefs> = prefs()):boolean {
	return stopped?.rows === rows && isEqual(stopped.ids, ids) && isEqual(stopped.run, run) && stopped.thinking === thinkingOf(p);
}

/** Forgets the stopped run, so the next starts over. */
export function dropStoppedBench():void {
	stopped = undefined;
}

/** Whether LM Studio still has `id` loaded, as it lists it now; a model not on LM Studio has nothing to unload. */
async function isStillLoaded(id:string):Promise<boolean> {
	if (!lmStudio.models.some((m) => m.id === id)) {
		return true;
	}
	await askLMStudio();
	return lmStudio.models.find((m) => m.id === id)?.loaded === true;
}

const SERVER = `${LM_STUDIO_ROOT}/v1`;
const server = new HttpProvider({ baseURL: SERVER });

/** Whether `id` is one of the game's browser models, which run in the page rather than on LM Studio. */
function inBrowser(id:string):boolean {
	return BROWSER_MODELS.some((m) => m.model === id);
}

/** The menu's settings with `id` as the model NPCs think with, in the browser or on LM Studio. */
function prefsFor(id:string):Prefs {
	return inBrowser(id) ? { ...prefs(), inference: 'browser', browserModel: id } : { ...prefs(), inference: 'lmstudio', model: id };
}

/** `id` as a System One: Jev, a decision model through the server's endpoint, or a chat model scored, on the server or in the page. */
export function systemOneFor(id:string, models:HudModelOption[]):SystemOne {
	if (id === JEV_CANDIDATE) {
		return new JevSystemOne();
	}
	const xai = xaiModel(id);
	if (xai) {
		const provider = new HttpProvider(XAI);
		return new ModelSystemOne(() => ({ provider, id: xai }));
	}
	if (id === SKALDIC_LAYA.model) {
		// On its own engine in the page, as the game runs it: it answers through its System One endpoint.
		return new ModelSystemOne(() => ({ provider: BrowserProvider.decisions, id }));
	}
	if (inBrowser(id)) {
		return new ModelSystemOne(() => ({ provider: BrowserProvider.shared, id }));
	}
	const decision = models.find((m) => m.id === id)?.decision === true;
	return new ModelSystemOne(() => ({ provider: server, id, systemOneURL: decision ? `${SERVER}/systemone` : undefined }));
}

/**
 * Benches each of `ids` in turn into `rows`, one row each, until {@link stopBench}. It goes on from the run stopped
 * last where it can ({@link canResumeBench}, and the stopped candidate still loaded), and starts over where it cannot.
 */
async function benchEach(ids:string[], rows:BenchRow[], run:BenchRun, bench:(id:string, call:BenchCall)=>Promise<BenchScore>):Promise<void> {
	const halted = rows.find((row) => row.stopped);
	const goesOn = canResumeBench(rows, ids, run) && (!halted || await isStillLoaded(halted.id));
	stopped = undefined;
	if (!goesOn) {
		rows.splice(0, rows.length, ...ids.map((id) => ({ id, started: false, done: 0, total: 0, quick: run.quick ?? false, stopped: false, skipped: false })));
	}
	const stop = new AbortController();
	stopping = stop;
	try {
		for (const row of rows.filter((r) => !r.score || r.stopped)) {
			const resume = row.stopped ? row.score : undefined;
			row.started = true;
			row.stopped = false;
			row.score = undefined;
			const skip = new AbortController();
			skipping = skip;
			const score = await bench(row.id, { signal: AbortSignal.any([stop.signal, skip.signal]), resume, onTrial: (done, total) => {
				row.done = done;
				row.total = total;
			} });
			row.score = score;
			row.skipped = skip.signal.aborted && !stop.signal.aborted;
			if (stop.signal.aborted) {
				row.stopped = true;
				stopped = { rows, ids: [...ids], run: { ...run }, thinking: thinkingOf(prefs()) };
				return;
			}
		}
	}
	finally {
		if (stopping === stop) {
			stopping = undefined;
			skipping = undefined;
		}
	}
}

/** Decision making only: no arcs are asked for. */
export function benchDecisions(ids:string[], models:HudModelOption[], rows:BenchRow[], run:BenchRun = {}):Promise<void> {
	return benchEach(ids, rows, run, (id, call) => benchSystemOne(systemOneFor(id, models), DECISION_BENCH, { ...call, repeats: run.repeats, quick: run.quick, seed: run.seed }));
}

/**
 * Arcs and lookups, each model thinking as it would in play, on LM Studio or in the browser: the menu's arc format,
 * reasoning, context and repairs, and as many cases at once as fill the server ({@link arcThinking}), on `cases` (a
 * character's, or a gamemaster's). Every model samples as its makers say, not at the menu's temperature, so their
 * scores compare, at `run`'s temperature where it sets one. Each model's thoughts go to an AI log run of their own
 * ({@link benchLog}), named by the bench's `title` and the model.
 */
export function benchArcWriting(title:string, cases:ArcCase[], ids:string[], rows:BenchRow[], run:BenchRun = {}):Promise<void> {
	const sampling = run.temperature === undefined ? {} : { temperature: run.temperature };
	return benchEach(ids, rows, run, (id, call) => benchArcs(benchLog(`${title} · ${candidateName(id)}`, arcThinking(id, benchSlots(id), sampling)), cases, { ...call, repeats: run.repeats, quick: run.quick, seed: run.seed, arcFormat: run.arcFormat, thinkCap: run.thinkCap }));
}

/**
 * `models`, each director it sets up logging to a new run of the AI log named `name`, every entry of a case's director
 * named by its case, run and seed first (`Euphemia · run 0 · seed 0 · Euphemia`).
 */
function benchLog(name:string, models:(director:ArcDirector<string>)=>unknown):(director:ArcDirector<string>, played?:CaseRun)=>void {
	const log = storedLog(name);
	return (director, played) => {
		models(director);
		const label = played ? `${played.me} · run ${played.run} · seed ${played.seed} · ` : '';
		director.onLog((entry) => log({ ...entry, name: `${label}${entry.name}` }));
	};
}

/** Cases a bench runs at once on a server, each thinking in a slot of its own. */
const BENCH_SLOTS = 16;

/** As {@link BENCH_SLOTS}, for a model over {@link ROOMY_GB}: it leaves the graphics card room for fewer slots' context. */
const FULL_CARD_SLOTS = 8;

/** The most gigabytes a model takes up loaded that still leaves room for {@link BENCH_SLOTS} slots. */
const ROOMY_GB = 12;

/** Tokens each slot thinks in while the menu's context window is on Auto: room for a case's prompt, reasoning and reply. */
const SLOT_CONTEXT = 8192;

/** How many cases candidate `id` runs at once: by its size on LM Studio, all {@link BENCH_SLOTS} elsewhere. */
function benchSlots(id:string):number {
	const gb = lmStudio.models.find((m) => m.id === id)?.gb;
	return gb !== undefined && gb > ROOMY_GB ? FULL_CARD_SLOTS : BENCH_SLOTS;
}

/**
 * The menu's settings for candidate `id` on LM Studio, loaded with `slots` slots, each with the context one of the
 * menu's thinkers has ({@link SLOT_CONTEXT} on Auto), so more slots cut no thought short.
 */
function serverBenchPrefs(id:string, slots:number):Prefs {
	const p = prefsFor(id);
	const slot = p.contextLength === AUTO ? SLOT_CONTEXT : Math.floor(p.contextLength / (p.maxParallel || DEFAULT_MAX_PARALLEL));
	return { ...p, maxParallel: slots, contextLength: slot * slots };
}

/**
 * How a bench's director thinks with candidate `id`: as in play, on LM Studio, in the browser or on xAI, sampling as
 * its makers say with `sampling` over theirs, `slots` thoughts at once (by default as many as fill the server:
 * {@link benchSlots}). In the browser it thinks as many at once as the menu lets it.
 */
export function arcThinking(id:string, slots = benchSlots(id), sampling:Sampling = {}):<TEntity>(director:ArcDirector<TEntity>)=>ArcDirector<TEntity> {
	const xai = xaiModel(id);
	return (director) => (xai
		? addXAIReasoning(director, xai, { ...prefs(), maxParallel: slots }, sampling)
		: addReasoning(director, inBrowser(id) ? prefsFor(id) : serverBenchPrefs(id, slots), sampling));
}
