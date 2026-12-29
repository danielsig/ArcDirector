// Model trials: real thoughts of a few small scenes, by model × variant × format, scored and tabled.
//
//   node scripts/trial.mjs <trial-file> [--models a,b] [--tasks a,b] [--variants a,b] [--samples N] [--budget N] [--cap N]
//                          [--format unconstrained,text,json] [--reasoning BUDGET] [--answer N] [--out DIR | --resume DIR] [--fake]
//                          [--server lmstudio|llamacpp] [--url URL] [--ctx N] [--parallel N] [--batch-wait S] [--progress 10,50] [--plan [--label TEXT]]
//   node scripts/trial.mjs --unplan <id|all>
//
// A trial file's default export (see scripts/trial-example.mjs):
//   tasks     [{ id, scene, score?, fake? }]: `scene` is a `Scenario` (arc-director/testing `playScenario`), or
//             `(variant, format) => Scenario` for inputs that differ by variant; given `thoughts: 1, seconds: 3,
//             done: () => false` unless it says. `fake`: Arc text replies `--fake` gives in turn, or `(variant) => replies`.
//   play      `(scene, { provider, mind, onThought }) => end`: plays a task's scene instead of `playScenario`, in a
//             director given that provider, `withMind` settings and `onThought` (`trials/game-harness.mjs` sets the game up
//             so). Scores read what it returns, plain data, as `run.end`. Each game plays in a worker thread
//             (`trials/game-workers.mjs`), one game at a time each, as many at once as thoughts under way: the worker
//             loads the trial file too, and its requests come back here to be patched, counted and sent in the waves below.
//   variants  { name: patch or [patch, …] } (default `{ base: {} }`). A patch changes one message of every thought
//             request: `append` (a line at the end), `replace: [pattern, text]` (must match). Which message: `in`
//             (its role, default system), `at` (the nth of that role, default 0, negative from the end), and in a
//             message of parts, `part` (the nth text part, default 0); `thread`, only the requests of that thread (a mind's id, or a
//             judge's `Guard (guard of Keeper)`), else every thought, judges' too. `verbs`: scene verbs added, so the parser and
//             schema know them. `rewrite: (messages, task, run) => messages` changes a thought request's messages at
//             will, a map's picture too (`run` as it stands: its `tools` so far). `responseFormat`: a JSON schema every
//             thought request is held to instead of the library's, with no tools offered, or `(task) => schema`. Texts
//             may be `(format) => text`.
//   score     (run, task) => { name: count or boolean }: a task's own `score` wins. `run` holds `arc` (Arc text, block
//             layout, or null), `steps` (the Arc), `valid` (an Arc with no repair), `reply` (the last reply text that
//             carried no tool call, raw), `replies` (every thought turn's text), `repairs` (the library's reasons),
//             `tools` (`name(args)` per tool call), `capped`, `error`, and `calls` (every request and its reply).
//   models    default model IDs, when `--models` gives none.
//   mind      `withMind` settings over the run's own: `{ repairRetries: 0 }` scores first replies in a syntax the
//             library does not read yet without paying for a repair turn each.
//   load      LM Studio load settings over the model's own (`{ eval_batch_size: 2048 }`).
//   cap       requests a thought may make (`--cap` wins): the thought ends there, scored as `capped`.
//
// `--format` names the Arc formats by the bench's words: `unconstrained` (the default), `text` (ArcText: held to the reply
// grammar where the server takes one, else written as ArcJSON) and `json` (ArcJSON).
// Each thought is the game's: the library's own prompt, tools, tool choice, endpoint, tool loop, repairs (one retry, per
// step, as `game/src/director/adapter.ts`) and reasoning budget (`--reasoning`, 0 = off; `--answer` the tokens it may answer in past it), each model at its makers'
// sampling. The run copies `arc-director/dist` into `<out>/dist` first and imports only that copy, so a rebuild meanwhile
// cannot break it: build the library before a run. Out (default `<os temp>/arc-trials/<trial>-<time>`): `replies.jsonl`
// (every thought in full, those the budget cut off too, as `cut`), `judged.jsonl` (each finished thought's counts),
// `prompt-<format>-<variant>-<task>.txt` (the first request of each), `table.md`, and `progress.json` (replaced whole
// at the start, every `BEAT` seconds while it runs, as each thought finishes and at the end: counts, ETA, `state` running,
// done or stopped, each model's pace as `rates`, and the table so far). A run marked running that has not written for
// `SILENT` seconds is `lost`: its process ended without its last write. Each write also rewrites
// `scripts/trial-progress-data.js` (gitignored): the runs running, the latest `SHOWN` others of `<os temp>/arc-trials`, and
// the queue, which `scripts/trial-progress.html` shows: open it in a browser from disk (`file://`), and it follows the
// data as it changes. `--resume DIR` goes on
// with an earlier out, its library copy and its finished thoughts: it runs only the cells missing, and tables them all.
//
// Queue: `--plan [--label TEXT]`, with the flags of the run to come, does not run the trial: it counts its thoughts,
// sizes their prompts on one fake thought per task, variant and format, adds the run to `<os temp>/arc-trials/queue.json`
// and prints it with the queue's ETA. An agent planning several runs plans each of them before starting the first, so
// the owner sees the whole queue on the page. A run removes the oldest entry of its trial file and models as it starts;
// entries planned over 12 hours ago drop out; `--unplan <id|all>` removes them. Queued runs are estimated to run one
// after another after those running: each model's seconds per thought per slot, a least-squares line on prompt size
// over its last 20 runs' `rates`, else their average, else every model's, else a guess (the card says which), divided
// by the run's slots.
//
// Models: on `--server llamacpp`, llama.cpp's server at `--url` (default http://127.0.0.1:8080) as it is, holding Arc text
// to the reply grammar: the trial loads nothing, and a run that turns slow stops. Else LM Studio at `--url` (default
// http://localhost:1234; the desktop's over LM Link or its LAN address). Each
// model runs alone (everything else unloaded): as it is loaded already, else as LM Studio loads it, with at least
// `TRIAL_PARALLEL` slots (8, and `SLOT_CONTEXT` tokens of context for each, since the slots share one context), then the
// trial's `load`, `--parallel` (its slots and their context) and `--ctx` over that; it is reloaded only when one of those
// differs. A copy loaded beside other models is loaded again once they are unloaded, so it gets the whole GPU (LM
// Studio's load request takes no GPU offload setting: it places the layers as it loads). Its context and slots become
// the library's `contextLength` and `maxParallel`, which size each thought to its slot. At the end, or on Ctrl+C, whatever was loaded at the start is loaded again as it was. `--budget` (default 200)
// caps requests per run: thoughts under way when it runs out are cut off and saved, the rest are not run. `--fake` runs
// it all on the library's fake provider, with no server: a dry run, one thought at a time unless `--parallel` says. Requests
// start in waves, as the library's `batchWait` starts thoughts (`ModelSlots`): once a slot frees while others still
// generate, the next requests (new thoughts, and a thought's tool rounds, repairs and next thoughts alike) wait until every
// slot is idle or `--batch-wait` seconds (default `DEFAULT_BATCH_WAIT`; 0 for off) have passed, since a new prompt's
// prefill stalls every slot still decoding. A game task's thought holds its slot from the
// game's start to its end, and the run has a worker per slot loaded before the first wave, so a wave's games start
// together.
//
// Progress: a `PROGRESS <n>% (<done>/<thoughts>, <s>s, ETA <s>s)` line as the thoughts to run pass each of `--progress`'s percents
// (default 10,50), for an agent waiting on the run to report; none in the run's first 20 s.
//
// Pace: a model's throughput, the output tokens of its latest `PACE_REQUESTS` requests over the time the server spent
// generating them, all its slots at once (one request's own tokens per second drops as more slots share the GPU, by
// design): each request's generation by the server's own timings, else its whole wall time, and their overlaps counted
// once. Reading long prompts and pictures is not generating, so short replies to long prompts do not read as slow.
// Under `SLOW_THROUGHPUT` the model is likely partly on the CPU, its slots' context too big to fit beside its weights,
// and the run repairs it: a `WARNING slow generation: …` line (`warning` in progress.json and on the card), no new
// thoughts while those under way finish, then a `REPAIR slow generation: …: reloading <model> with <n> slots` line as it
// loads the model alone again with half the slots (and their context, unless `--ctx`), and goes on with the thoughts
// not yet run. Each repair is kept in progress.json's `repairs` and shown on the card, and `rates` is the pace since the
// last load. Still slow at 1 slot, the run stops.
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isThought, of, providerOf, sceneOf } from './trial-thought.mjs';
import { GameWorkers } from './trials/game-workers.mjs';

const { values: opt, positionals: [trialFile] } = parseArgs({
	allowPositionals: true,
	options: {
		models: { type: 'string' },
		tasks: { type: 'string' },
		variants: { type: 'string' },
		samples: { type: 'string', default: '1' },
		budget: { type: 'string', default: '200' },
		cap: { type: 'string' },
		format: { type: 'string', default: 'unconstrained' },
		reasoning: { type: 'string', default: '0' },
		answer: { type: 'string' },
		out: { type: 'string' },
		resume: { type: 'string' },
		fake: { type: 'boolean', default: false },
		server: { type: 'string', default: 'lmstudio' },
		url: { type: 'string' },
		ctx: { type: 'string' },
		parallel: { type: 'string' },
		progress: { type: 'string', default: '10,50' },
		'batch-wait': { type: 'string' },
		plan: { type: 'boolean', default: false },
		unplan: { type: 'string' },
		label: { type: 'string' },
	},
});

/** Each server `--server` names, by its word: where it is unless `--url` says, and whether the trial loads its models. */
const SERVERS = { lmstudio: { url: 'http://localhost:1234', loadsModels: true }, llamacpp: { url: 'http://127.0.0.1:8080', loadsModels: false } };
const server = SERVERS[opt.server] ?? fail(`no server ${opt.server}: --server takes ${Object.keys(SERVERS).join(', ')}`);
opt.url ??= server.url;
/** Whether the trial loads each model as it runs it, and loads again what was loaded at the start. */
const loadsModels = !opt.fake && server.loadsModels;

const ROOT = join(tmpdir(), 'arc-trials');
const QUEUE = join(ROOT, 'queue.json');
const PAGE = fileURLToPath(new URL('trial-progress.html', import.meta.url));
const PAGE_DATA = fileURLToPath(new URL('trial-progress-data.js', import.meta.url));
/** Seconds between a running run's writes, so a run that goes silent is known to have ended without a word. */
const BEAT = 10;
/** Seconds without a write after which a run still marked running is `lost`: its process ended before its last write. */
const SILENT = 60;
/** Runs the page shows besides those running: the latest ones. */
const SHOWN = 20;
/** Run folders read for the page and the queue's estimates: the latest ones. */
const READ = 100;
mkdirSync(ROOT, { recursive: true });
if (opt.unplan) {
	const queue = readQueue();
	const kept = opt.unplan === 'all' ? [] : queue.filter((e) => e.id !== opt.unplan);
	writeQueue(kept);
	console.log(`unplanned ${queue.length - kept.length}; ${kept.length} still queued`);
	process.exit(0);
}
if (!trialFile) {
	console.error('usage: node scripts/trial.mjs <trial-file> [--models a,b] [--tasks a,b] [--samples N] [--budget N] [--cap N] [--format unconstrained,text,json] [--fake] [--out DIR | --resume DIR]');
	process.exit(1);
}

const trial = (await import(pathToFileURL(resolve(trialFile)).href)).default;
const allVariants = trial.variants ?? { base: {} };
const variants = opt.variants ? Object.fromEntries(opt.variants.split(',').map((name) => [name, allVariants[name] ?? fail(`no variant ${name}`)])) : allVariants;
const formats = opt.format.split(',');
const models = opt.fake ? ['fake'] : opt.models?.split(',') ?? trial.models ?? [];
const tasks = opt.tasks?.split(',').map((id) => trial.tasks.find((t) => t.id === id) ?? fail(`no task ${id}`)) ?? trial.tasks;
const samples = Number(opt.samples);
const budget = Number(opt.budget);
const cap = Number(opt.cap ?? trial.cap ?? Infinity);
const reasoning = Number(opt.reasoning);
/** Tokens a reply may answer in past its reasoning budget (`--answer`): the library's default where unset. */
const answerRoom = opt.answer === undefined ? undefined : Number(opt.answer);
// Slots a model is loaded with unless it has as many already, and the context each slot adds: LM Studio's slots share one
// context, which must hold a trial-size thought (a prompt of about 8k tokens and its reply) in every slot at once.
const TRIAL_PARALLEL = 8;
const SLOT_CONTEXT = 10240;
/** Most milliseconds a request may take: with every slot busy, one waits behind the prefill of every other prompt sent with it. */
const REQUEST_TIMEOUT = 600_000;
const slots = (n) => ({ parallel: n, context_length: n * SLOT_CONTEXT });
/** A loaded copy's load settings, raised to `TRIAL_PARALLEL` slots when it has fewer. */
const withTrialSlots = (config) => (config?.parallel >= TRIAL_PARALLEL ? config : { ...config, ...slots(TRIAL_PARALLEL) });
// The loaded model's, once it is loaded.
let ctx = Number(opt.ctx ?? (opt.parallel ?? TRIAL_PARALLEL) * SLOT_CONTEXT);
let parallel = Number(opt.parallel ?? (opt.fake ? 1 : TRIAL_PARALLEL));
if (models.length === 0) {
	fail('no models: pass --models, list them in the trial, or pass --fake');
}

function fail(message) {
	throw new Error(message);
}

// ---- The library, copied ----

// A plan's dry pass writes to a folder of its own, removed when it is done.
const out = opt.plan
	? join(tmpdir(), `arc-trial-plan-${process.pid}`)
	: resolve(opt.resume ?? opt.out ?? join(ROOT, `${basename(trialFile, '.mjs')}-${new Date().toISOString().replace(/[:.]/g, '-')}`));
const dist = join(out, 'dist');
mkdirSync(out, { recursive: true });
if (!opt.resume || !existsSync(dist)) {
	cpSync(fileURLToPath(new URL('../arc-director/dist', import.meta.url)), dist, { recursive: true, filter: (src) => !/\.(d\.ts|map)$|\.test\.js$/.test(src) });
	writeFileSync(join(dist, 'package.json'), '{ "type": "module" }\n');
}
const lib = await import(pathToFileURL(join(dist, 'index.js')).href);
/** Each Arc format by its word in `--format`. */
const { ARC_FORMAT_WORDS: ARC_FORMATS } = await import(pathToFileURL(join(dist, 'bench/index.js')).href);
formats.filter((word) => !Object.hasOwn(ARC_FORMATS, word)).forEach((word) => fail(`no format ${word}: --format takes ${Object.keys(ARC_FORMATS).join(', ')}`));
const testing = await import(pathToFileURL(join(dist, 'testing/index.js')).href);
if (!opt.plan) {
	console.log(`out: ${out}`);
}

// ---- Variants ----

/** `messages` of a thought of `task` with each of `patches` applied, to the message (and text part) it names. */
function patch(messages, patches, format, task, run, thread) {
	patches = patches.filter((p) => p.thread === undefined || p.thread === thread);
	messages = patches.reduce((now, p) => p.rewrite?.(now, task, run) ?? now, messages);
	for (const p of patches.filter((x) => x.append || x.replace)) {
		const where = `${p.in ?? 'system'} message ${p.at ?? 0}${p.part ? ` part ${p.part}` : ''}`;
		const at = messages.flatMap((m, i) => (m.role === (p.in ?? 'system') ? [i] : [])).at(p.at ?? 0);
		const content = messages[at]?.content;
		const parts = Array.isArray(content) ? content.flatMap((c, i) => (c.type === 'text' ? [i] : [])) : [];
		const part = parts.at(p.part ?? 0);
		let text = typeof content === 'string' ? content : content?.[part]?.text ?? fail(`variant: no ${where} to patch`);
		if (p.replace) {
			const next = text.replace(p.replace[0], of(p.replace[1], format));
			text = next !== text ? next : fail(`variant: ${p.replace[0]} not found in the ${where}`);
		}
		if (p.append) {
			text = `${text.trimEnd()}\n${of(p.append, format)}`;
		}
		messages = messages.with(at, { ...messages[at], content: typeof content === 'string' ? text : content.with(part, { ...content[part], text }) });
	}
	return messages;
}

// ---- A thought ----

let requests = 0;
let stopped = '';
/** The model's slots, by request: every request starts in a wave, a thought's tool rounds, repairs and next thoughts too. */
let requestSlots;
const dumped = new Set();
/** Where the trial's game tasks play, when it has any. */
const games = trial.play && new GameWorkers(resolve(trialFile), dist);

/** What a request's body holds besides its settings: kept as `messages`, tool names and `schema` instead. */
const BULK = new Set(['messages', 'input', 'tools', 'response_format', 'text']);

/**
 * One thought of `task` as the game thinks, under `variant` and `format` on `model`: what it sent, got and made of it.
 * Each request is patched by the variant, counted against the budget and the reasoning cap, and kept in `run.calls`.
 */
async function think({ model, task, variant, format, s }) {
	const run = { model, variant, format, task: task.id, s, arc: null, steps: null, valid: false, reply: null, replies: [], repairs: [], tools: [], capped: false, error: undefined, calls: [] };
	const patches = [variants[variant]].flat();
	const spec = { id: model, contextLength: ctx, maxParallel: parallel, batchWait: 0, reasoning: reasoning > 0, reasoningBudget: reasoning > 0 ? reasoning : undefined, answerRoom };
	// A plan sizes its thoughts on the fake provider.
	const isFake = opt.fake || opt.plan;
	const config = isFake ? { models: { main: { id: 'fake', batchWait: 0 } } } : { baseURL: `${opt.url}/v1`, timeoutMs: REQUEST_TIMEOUT, models: { main: spec } };
	// Requests of the thought under way.
	let turns = 0;
	/** `req` patched, counted and kept in `run.calls`, then sent by `chat`. */
	const ask = async (req, chat) => {
		const isTurn = isThought(req);
		const messages = isTurn ? patch(req.messages, patches, format, task, run, req.thread) : req.messages;
		if (isTurn && turns >= cap) {
			run.capped = true;
			throw new Error(`capped at ${cap} requests`);
		}
		if (stopped || requests >= budget) {
			if (!stopped) {
				stopped = `budget of ${budget} requests reached`;
				console.log(`${stopped}: cutting off the thoughts under way`);
			}
			run.cut = true;
			throw new Error(stopped);
		}
		requests++;
		turns += isTurn ? 1 : 0;
		// The size of the thought's first request, in characters of its messages' text: what the pace of a model is learned on.
		run.promptChars ??= isTurn ? messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content : m.content?.map((c) => c.text ?? '').join('') ?? '').length, 0) : undefined;
		// A copy: the library adds the next turns to its own list.
		const forced = isTurn ? of(patches.find((p) => p.responseFormat)?.responseFormat, task) : undefined;
		const call = { thread: req.thread, isThought: isTurn, messages: [...messages], tools: forced ? undefined : req.tools?.map((t) => t.name), toolChoice: req.toolChoice, schema: !!(forced ?? req.responseFormat) };
		run.calls.push(call);
		const name = join(out, `prompt-${format}-${variant}-${task.id}.txt`);
		if (isTurn && !dumped.has(name)) {
			dumped.add(name);
			writeFileSync(name, messages.map((m) => `===== ${m.role}\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content, null, '\t')}`).join('\n'));
		}
		// From when it is sent, not from when it began waiting for its wave.
		let t0;
		const send = () => (t0 = Date.now(), chat({ ...req, messages, ...forced && { responseFormat: forced, tools: undefined, toolChoice: undefined }, onRequest: (sent) => {
			Object.assign(call, { path: sent.path, settings: Object.fromEntries(Object.entries(sent.body).filter(([k]) => !BULK.has(k))) });
			req.onRequest?.(sent);
		} }));
		const res = await (requestSlots ? requestSlots.run(0, send) : send());
		Object.assign(call, { ms: Date.now() - t0, reply: res.content, reasoning: res.reasoning, toolCalls: res.toolCalls, tokens: res.outputTokens, truncated: res.truncated });
		if (res.outputTokens) {
			call.tokensPerSecond = Math.round(res.outputTokens * 1000 / (res.generateMs || call.ms));
			paced(model, { start: t0 + call.ms - Math.min(call.ms, res.generateMs || call.ms), end: t0 + call.ms, tokens: res.outputTokens });
		}
		return res;
	};
	const settings = {
		mind: { arcFormat: ARC_FORMATS[format], repairRetries: 1, repairPerStep: true, repairUnknownFields: true, ...trial.mind },
		onThought: (e) => {
			if (e.kind === 'start') {
				turns = 0;
			}
			else if (e.kind === 'retry') {
				run.repairs.push(e.reason);
			}
			else if (e.kind === 'tool') {
				run.tools.push(`${e.tool}(${e.args})`);
			}
			else if (e.kind === 'end' && e.arc) {
				run.steps = e.arc;
				run.arc = lib.formatArcBlocks(e.arc);
			}
		},
	};
	/** The task's scene played by the library's `playScenario`, on a provider whose requests go through `ask`. */
	const playScenario = () => {
		const provider = providerOf({ lib, testing }, { isFake, server: opt.server, config, task, format, variant });
		const chat = provider.transport.chat.bind(provider.transport);
		provider.transport.chat = (req) => ask(req, chat);
		return testing.playScenario(sceneOf(task, variant, format, patches), (d) => d.addProvider(provider).withMind(settings.mind).onThought(settings.onThought));
	};
	const t0 = Date.now();
	try {
		run.end = await (games ? games.play({ task: task.id, variant, format, isFake, server: opt.server, config, mind: settings.mind }, { ask, onThought: settings.onThought }) : playScenario());
	}
	catch (err) {
		// A capped thought ended as it was meant to.
		run.error = run.capped ? undefined : err instanceof Error ? err.message : String(err);
	}
	const thoughtCalls = run.calls.filter((c) => c.isThought);
	run.replies = thoughtCalls.map((c) => c.reply ?? '');
	run.reply = thoughtCalls.findLast((c) => c.reply && !c.toolCalls?.length)?.reply ?? null;
	run.valid = run.arc !== null && run.repairs.length === 0;
	run.ms = Date.now() - t0;
	return run;
}

// ---- Models ----

const LOAD_KEYS = ['context_length', 'parallel', 'flash_attention', 'offload_kv_cache_to_gpu', 'eval_batch_size', 'physical_batch_size', 'context_checkpoints', 'num_experts'];

async function api(path, body) {
	const res = await fetch(`${opt.url}/api/v1/${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	if (!res.ok) {
		throw new Error(`LM Studio ${path} ${res.status}: ${(await res.text()).slice(0, 200)}`);
	}
	return res.json();
}

/** Every loaded instance: its model, id, and how it was loaded (only the load settings). */
async function loaded() {
	const { models: list } = await api('models');
	return list.flatMap((m) => (m.loaded_instances ?? []).map((inst) => ({
		model: m.key,
		type: m.type,
		id: inst.id,
		config: Object.fromEntries(LOAD_KEYS.filter((k) => inst.config?.[k] !== undefined).map((k) => [k, inst.config[k]])),
	})));
}

/** Exactly `want` loaded ({ model, config } each, config only what must match), everything else unloaded first. */
async function useModels(want, now) {
	const fits = (inst, w) => inst.model === w.model && Object.entries(w.config).every(([k, x]) => inst.config[k] === x);
	// One instance of each: a second copy that fits is unloaded too.
	const kept = want.map((w) => now.find((i) => fits(i, w)));
	for (const inst of now.filter((i) => !kept.includes(i))) {
		console.log(`unloading ${inst.id}`);
		await api('models/unload', { instance_id: inst.id });
	}
	for (const w of want.filter((x, i) => !kept[i])) {
		console.log(`loading ${w.model} ${JSON.stringify(w.config)}`);
		try {
			await api('models/load', { model: w.model, ...w.config });
		}
		catch (err) {
			// A server reached through a link may answer an error and load it all the same: loading again would load a second copy.
			const there = (await loaded()).some((i) => fits(i, w));
			if (!there) {
				throw err;
			}
		}
	}
}

/**
 * `model` loaded alone: as it is, else as LM Studio loads it, with at least `TRIAL_PARALLEL` slots, then the trial's
 * `load`, `--parallel` (or `n` slots, a repair's) and `--ctx` over that.
 * A copy loaded beside other models is loaded again once they are unloaded: LM Studio places a model's layers on the GPU
 * as it loads, so one loaded while others filled the GPU stays partly on the CPU after they are gone. Embedding models are
 * left as they are: the library loads its own in every run.
 */
async function useModel(model, n = opt.parallel) {
	const now = (await loaded()).filter((i) => i.type !== 'embedding' && i.type !== 'embeddings');
	const config = {
		...withTrialSlots(now.find((i) => i.model === model)?.config),
		...trial.load,
		...n && slots(Number(n)),
		...opt.ctx && { context_length: Number(opt.ctx) },
	};
	const isAlone = now.every((i) => i.model === model);
	if (!isAlone) {
		await useModels([], now);
	}
	await useModels([{ model, config }], isAlone ? now : []);
	ctx = config.context_length ?? ctx;
	parallel = config.parallel ?? parallel;
}

// ---- The run ----

const repliesFile = join(out, 'replies.jsonl');
const judgedFile = join(out, 'judged.jsonl');
const cellOf = (r) => [r.model, r.variant, r.format, r.task?.id ?? r.task, r.s].join(' | ');
const judged = existsSync(judgedFile) && opt.resume ? readFileSync(judgedFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
const finished = new Set(judged.map(cellOf));
const cut = [];
const atStart = !loadsModels || opt.plan ? [] : await loaded();
process.once('SIGINT', () => {
	stopped = 'interrupted';
	console.log('interrupted: cutting off the thoughts under way');
});

/** A model's thoughts still to run. Sample-major, so a cut budget still covers every cell evenly. */
function jobsOf(model) {
	const jobs = [];
	for (let s = 0; s < samples; s++) {
		for (const format of formats) {
			for (const task of tasks) {
				for (const variant of Object.keys(variants)) {
					jobs.push({ model, task, variant, format, s });
				}
			}
		}
	}
	return jobs.filter((job) => !finished.has(cellOf(job)));
}

const thoughtsToRun = models.reduce((n, model) => n + jobsOf(model).length, 0);
const milestones = opt.progress.split(',').map(Number).sort((a, b) => a - b);
const runStart = Date.now();
let thoughtsRun = 0;
let errors = 0;
let modelNow = null;
let modelStart = runStart;
/**
 * Each model's pace in this run, for later runs' estimates: `seconds` since it was loaded, `thoughts`, `promptChars` (the
 * average of the `sized` thoughts that sent a request), `parallel`.
 */
const rates = {};
/**
 * Output tokens per second, of all a model's requests together, under which it is likely loaded wrong: partly on the CPU,
 * or beside other models. One loaded well gives several times this at any slot count.
 */
const SLOW_THROUGHPUT = 40;
/** Requests of a model whose throughput is held to `SLOW_THROUGHPUT`: its latest ones, enough to span its slots. */
const PACE_REQUESTS = 16;
/** Each model's latest `PACE_REQUESTS` requests: when each started and ended generating (ms) and its output tokens. */
const paces = {};
/** The slow generation warning while it holds, else empty. */
let warning = '';
/** Why the model under way is to be reloaded with fewer slots once its thoughts under way finish, else empty. */
let slow = '';
/** Each repair of the run: `{ model, slots, reason }`, the slots it reloaded the model with. */
const repairs = [];
function slotsText(n) {
	return `${n} slot${n === 1 ? '' : 's'}`;
}

/** One more `request` done on `model`: marks it `slow` while its throughput is under `SLOW_THROUGHPUT`. */
function paced(model, request) {
	const latest = paces[model] = [...paces[model] ?? [], request].slice(-PACE_REQUESTS);
	if (latest.length < PACE_REQUESTS) {
		return;
	}
	// The time any of them was generating: their spans joined where they overlap.
	let span = 0;
	let reached = -Infinity;
	for (const { start, end } of [...latest].sort((a, b) => a.start - b.start)) {
		span += Math.max(0, end - Math.max(start, reached));
		reached = Math.max(reached, end);
	}
	const throughput = latest.reduce((sum, r) => sum + r.tokens, 0) * 1000 / Math.max(1, span);
	warning = throughput < SLOW_THROUGHPUT ? `slow generation: ${model} ${Math.round(throughput)} tokens/s over ${slotsText(parallel)}` : '';
	if (warning && !slow) {
		slow = warning;
		console.log(`WARNING ${warning}: no new thoughts until those under way finish`);
		report('running');
	}
}

/** Seconds left at the pace so far, once a thought is done. */
const etaOf = (seconds) => (thoughtsRun > 0 ? Math.round(seconds * (thoughtsToRun - thoughtsRun) / thoughtsRun) : null);

/** The timer that rewrites `progress.json` every `BEAT` seconds while the run runs. */
let beat;

/** `progress.json` in the out, replaced whole: where the run is, for a dashboard to read while it goes on. */
function report(state) {
	const seconds = (Date.now() - runStart) / 1000;
	if (state !== 'running') {
		clearInterval(beat);
	}
	else if (!beat) {
		beat = setInterval(() => report('running'), BEAT * 1000);
		beat.unref();
	}
	const progress = {
		trial: basename(trialFile, '.mjs'), out, state, model: modelNow, models, formats, variants: Object.keys(variants), tasks: tasks.map((t) => t.id),
		done: thoughtsRun, toRun: thoughtsToRun, total: finished.size + thoughtsToRun, cut: cut.length, errors, stopped, warning, repairs,
		started: new Date(runStart).toISOString(), updated: new Date().toISOString(), elapsed: Math.round(seconds), eta: state === 'running' ? etaOf(seconds) : 0, rates, table: tableOf(judged),
	};
	try {
		writeWhole(join(out, 'progress.json'), JSON.stringify(progress, null, '\t'));
		redraw([out]);
	}
	catch (err) {
		// A reader holding a file open on Windows: the next thought's report replaces it.
		console.log(`progress not written: ${err.message}`);
	}
}

/** `file` written to a temp file of this process and renamed over it, so no reader, nor another run's write, sees half of it. */
function writeWhole(file, text) {
	writeFileSync(`${file}.${process.pid}.tmp`, text);
	renameSync(`${file}.${process.pid}.tmp`, file);
}

function clock(s) {
	return s == null ? '?' : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
}

/**
 * A run's progress: its `progress.json`, `lost` if it says running but has not been written for `SILENT` seconds, else,
 * for a run that wrote none, what its files tell cheaply, as done.
 */
function progressOf(dir) {
	const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
	if (existsSync(join(dir, 'progress.json'))) {
		const p = JSON.parse(read('progress.json'));
		return p.state === 'running' && !(Date.now() - Date.parse(p.updated) < SILENT * 1000) ? { ...p, state: 'lost' } : p;
	}
	const done = read('judged.jsonl').split('\n').filter(Boolean).length;
	return { trial: basename(dir), out: dir, state: 'done', started: statSync(dir).birthtime.toISOString(), done, total: done, table: read('table.md') };
}

/** The queue of planned runs, in the order they will run, without those planned over 12 hours ago. */
function readQueue() {
	const queue = existsSync(QUEUE) ? JSON.parse(readFileSync(QUEUE, 'utf8')) : [];
	return queue.filter((e) => Date.now() - Date.parse(e.planned) < 12 * 3600e3);
}

function writeQueue(queue) {
	writeWhole(QUEUE, JSON.stringify(queue, null, '\t'));
	redraw();
}

/** The progress of the `READ` runs in ROOT written last and of those in `dirs`, newest first. */
function runsOf(dirs = []) {
	const latest = readdirSync(ROOT).flatMap((d) => {
		try {
			const stat = statSync(join(ROOT, d));
			return stat.isDirectory() ? [{ dir: join(ROOT, d), at: stat.mtimeMs }] : [];
		}
		catch {
			return [];
		}
	}).sort((a, b) => b.at - a.at).slice(0, READ).map((d) => d.dir);
	return [...new Set([...dirs, ...latest])].flatMap((dir) => {
		try {
			return [progressOf(dir)];
		}
		catch {
			return [];
		}
	}).sort((a, b) => b.started.localeCompare(a.started));
}

/** The page's data rewritten: the runs running, the latest `SHOWN` others (of those in ROOT and in `dirs`), and the queue. */
function redraw(dirs) {
	const runs = runsOf(dirs);
	const shown = [...runs.filter((p) => p.state === 'running'), ...runs.filter((p) => p.state !== 'running').slice(0, SHOWN)];
	const data = { silent: SILENT, runs: shown, queue: scheduleOf(runs, readQueue()) };
	writeWhole(PAGE_DATA, `trialsRead(${JSON.stringify(data)});\n`);
}

/**
 * Seconds a thought of `model` takes a slot with a prompt of `chars` characters, learned from `history` (newest first;
 * `{ model, chars, seconds }` each): a least-squares line on prompt size over the model's last 20 runs, else their
 * average, else every real model's average, else a guess. `source` says which.
 */
function secondsPerThought(history, model, chars) {
	const mean = (xs) => xs.reduce((n, h) => n + h.seconds, 0) / xs.length;
	const own = history.filter((h) => h.model === model).slice(0, 20);
	const sized = own.filter((h) => h.chars);
	if (sized.length >= 2 && chars) {
		const x = sized.reduce((n, h) => n + h.chars, 0) / sized.length;
		const y = mean(sized);
		const sxx = sized.reduce((n, h) => n + (h.chars - x) ** 2, 0);
		const fit = y + (sxx > 0 ? sized.reduce((n, h) => n + (h.chars - x) * (h.seconds - y), 0) / sxx : 0) * (chars - x);
		if (fit > 0) {
			return { seconds: fit, source: 'history' };
		}
	}
	if (own.length > 0) {
		return { seconds: mean(own), source: 'history' };
	}
	const real = history.filter((h) => h.model !== 'fake');
	return real.length > 0 ? { seconds: mean(real), source: 'other models' } : { seconds: 30, source: 'guess' };
}

/** `queue` with each entry's estimated `seconds`, `source` and `finish` (ms): one after another, after the runs still running. */
function scheduleOf(runs, queue) {
	const now = Date.now();
	const history = runs.flatMap((p) => Object.entries(p.rates ?? {}).filter(([, r]) => r.thoughts > 0)
		.map(([model, r]) => ({ model, chars: r.promptChars, parallel: r.parallel, seconds: r.seconds * r.parallel / r.thoughts })));
	// What a running run has left: its ETA at its last write, less the time since.
	const left = runs.filter((p) => p.state === 'running').map((p) => (p.eta ?? 0) - (now - Date.parse(p.updated)) / 1000);
	let at = now + 1000 * Math.max(0, ...left);
	return queue.map((e) => {
		const each = e.models.map((model) => {
			const slots = e.parallel ?? history.find((h) => h.model === model)?.parallel ?? 4;
			const pace = secondsPerThought(history, model, e.promptChars);
			return { seconds: e.thoughts / e.models.length * pace.seconds / slots, source: pace.source };
		});
		const seconds = each.reduce((n, x) => n + x.seconds, 0);
		at += seconds * 1000;
		const source = ['guess', 'other models', 'history'].find((s) => each.some((x) => x.source === s));
		return { ...e, seconds, source, finish: at };
	});
}

function timeOf(ms) {
	return new Date(ms).toTimeString().slice(0, 5);
}

/** One more thought done: `progress.json`, and a line for each `--progress` percent it passes, unless the run is under 20 s old. */
function progressed(run) {
	thoughtsRun++;
	errors += run.error && !run.cut ? 1 : 0;
	const seconds = (Date.now() - runStart) / 1000;
	const rate = rates[run.model];
	rate.thoughts++;
	rate.seconds = Math.round(Date.now() - modelStart) / 1000;
	if (run.promptChars) {
		rate.promptChars = Math.round((rate.promptChars * rate.sized + run.promptChars) / ++rate.sized);
	}
	while (milestones.length > 0 && thoughtsRun * 100 >= milestones[0] * thoughtsToRun) {
		const percent = milestones.shift();
		if (seconds >= 20) {
			console.log(`PROGRESS ${percent}% (${thoughtsRun}/${thoughtsToRun}, ${Math.round(seconds)}s, ETA ${etaOf(seconds)}s)`);
		}
	}
}

// ---- The queue ----

const file = resolve(trialFile);
if (opt.plan) {
	// One fake thought of each task, variant and format, for the size of its prompt.
	const sizes = [];
	for (const format of formats) {
		for (const task of tasks) {
			for (const variant of Object.keys(variants)) {
				sizes.push((await think({ model: 'fake', task, variant, format, s: 0 })).promptChars);
			}
		}
	}
	const sized = sizes.filter(Boolean);
	const entry = {
		id: Date.now().toString(36), trial: basename(trialFile, '.mjs'), file, label: opt.label, models, thoughts: thoughtsToRun,
		promptChars: sized.length > 0 ? Math.round(sized.reduce((n, x) => n + x, 0) / sized.length) : null,
		parallel: opt.fake ? 1 : opt.parallel && Number(opt.parallel), command: process.argv.slice(2).filter((a) => a !== '--plan').join(' '), planned: new Date().toISOString(),
	};
	writeQueue([...readQueue(), entry]);
	rmSync(out, { recursive: true, force: true });
	const queue = scheduleOf(runsOf(), readQueue());
	const mine = queue.find((e) => e.id === entry.id);
	console.log(JSON.stringify(entry, null, '\t'));
	console.log(`est. ${clock(mine.seconds)} (${mine.source}); the queue of ${queue.length} ends ~${timeOf(queue.at(-1).finish)}, in ${clock((queue.at(-1).finish - Date.now()) / 1000)}. Page: ${PAGE}`);
	process.exit(0);
}
// This run is the oldest planned one of its trial and models, if any.
const queue = readQueue();
const planned = queue.findIndex((e) => e.file === file && e.models.join() === models.join());
if (planned >= 0) {
	writeQueue(queue.toSpliced(planned, 1));
}
report('running');

try {
	for (const model of models) {
		const todo = jobsOf(model);
		if (stopped || todo.length === 0) {
			continue;
		}
		modelNow = model;
		report('running');
		// Loaded, and loaded again with half the slots after each stretch that turned slow, down to 1.
		for (let n; ;) {
			if (loadsModels) {
				await useModel(model, n);
			}
			modelStart = Date.now();
			// The pace since the last load, so it is the pace of the slots in use.
			rates[model] = { seconds: 0, thoughts: 0, promptChars: 0, sized: 0, parallel };
			paces[model] = [];
			slow = warning = '';
			// Thoughts take a slot each as one frees; their requests start in waves.
			const slots = new lib.ModelSlots(parallel);
			requestSlots = new lib.ModelSlots(parallel, opt.fake ? 0 : Number(opt['batch-wait'] ?? lib.DEFAULT_BATCH_WAIT));
			await games?.start(parallel);
			await Promise.all(Array.from({ length: parallel }, async () => {
				for (let job; !stopped && !slow && (job = todo.shift());) {
					// A thought still waiting for its slot when the model turns slow goes back to wait for the reload.
					const run = await slots.run(0, async () => (slow ? null : think(job)));
					if (!run) {
						todo.unshift(job);
						break;
					}
					// One cut off before its first request never ran.
					if (run.cut && run.calls.length === 0) {
						break;
					}
					appendFileSync(repliesFile, `${JSON.stringify(run)}\n`);
					progressed(run);
					const head = `${model} ${run.variant} ${run.format} ${run.task} s${run.s} req=${run.calls.length}`;
					if (run.cut) {
						cut.push(run);
						report('running');
						console.log(`${head} CUT OFF`);
						continue;
					}
					const counts = Object.fromEntries(Object.entries((job.task.score ?? trial.score)(run, job.task)).map(([k, n]) => [k, Number(n)]));
					const row = { model, variant: run.variant, format: run.format, task: run.task, s: run.s, valid: run.valid, arc: run.arc !== null, capped: run.capped, repairs: run.repairs.length, requests: run.calls.length, tokens: run.calls.reduce((n, c) => n + (c.tokens ?? 0), 0), counts };
					judged.push(row);
					appendFileSync(judgedFile, `${JSON.stringify(row)}\n`);
					report('running');
					const why = run.error ?? run.repairs[0];
					const verdict = run.valid ? 'valid' : run.capped ? 'CAPPED' : `${run.arc ? 'repaired' : 'NO ARC'}: ${why?.replace(/\s+/g, ' ').slice(0, 80)}`;
					console.log(`${head} ${verdict} :: ${(run.arc ?? run.reply ?? '').replace(/\s+/g, ' ').slice(0, 100)}`);
				}
			}));
			if (!slow || stopped || todo.length === 0) {
				break;
			}
			if (parallel <= 1 || !loadsModels) {
				stopped = slow;
				break;
			}
			n = Math.floor(parallel / 2);
			repairs.push({ model, slots: n, reason: slow });
			console.log(`REPAIR ${slow}: reloading ${model} with ${slotsText(n)}`);
			report('running');
		}
	}
}
catch (err) {
	stopped ||= err instanceof Error ? err.message : String(err);
	report('stopped');
	throw err;
}
finally {
	await games?.close();
	if (atStart.length > 0) {
		console.log('restoring the models loaded at the start');
		await useModels(atStart, await loaded());
	}
}

// ---- The table ----

/** The markdown table of `rows` (judged thoughts): a line per model, variant and format, every count summed. */
function tableOf(rows) {
	const names = [...new Set(rows.flatMap((r) => Object.keys(r.counts)))];
	const heads = ['model', 'variant', 'format', 'n', 'valid', 'repaired', 'no arc', 'capped', ...names, 'req', 'out tok/thought'];
	const lines = [`| ${heads.join(' | ')} |`, `|${' --- |'.repeat(heads.length)}`];
	for (const [key, cell] of Map.groupBy(rows, (r) => `${r.model} | ${r.variant} | ${r.format}`)) {
		const sum = (f) => cell.reduce((n, r) => n + f(r), 0);
		const cols = [cell.length, sum((r) => r.valid), sum((r) => r.arc && !r.valid), sum((r) => !r.arc), sum((r) => !!r.capped), ...names.map((k) => sum((r) => r.counts[k] ?? 0)), sum((r) => r.requests), (sum((r) => r.tokens) / cell.length).toFixed(0)];
		lines.push(`| ${key} | ${cols.join(' | ')} |`);
	}
	return lines.join('\n');
}

const table = tableOf(judged);
writeFileSync(join(out, 'table.md'), `${table}\n`);
report(stopped ? 'stopped' : 'done');
const spent = cut.reduce((n, r) => n + r.calls.length, 0);
console.log(`\n${table}\n\n${judged.length} thoughts; this run spent ${requests} requests${cut.length > 0 ? `, ${spent} of them on ${cut.length} thoughts cut off (saved as \`cut\` in replies.jsonl)` : ''}${stopped ? `; stopped: ${stopped}` : ''}. Out: ${out}`);
