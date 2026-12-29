/**
 * Plays the arc bench's cases (`ARC_BENCH`, or `GAMEMASTER_BENCH` with `--bench gamemaster`) with a model on LM
 * Studio, or on llama.cpp's server with `--server llamacpp`, as the game's minds think, and prints how each went.
 *
 *   pnpm --filter arc-director bench --model google/gemma-4-e4b --skill questing
 *
 * Minds write Arc text held to the reply grammar where the server takes one (`--format text`, the default), Arc JSON
 * held to the reply schema (`--format json`), or Arc text that nothing holds (`--format unconstrained`).
 * `--only <id>` plays the case of that character alone, and `--show` prints each thought's thought and reply. Each case
 * plays its form of run `--run` (default 0) at `--seed` (default 0), so one form can be looked at:
 * `--only Hedda --run 2 --show`. `--think-cap <tokens>` fails a case any of whose thoughts reasons past it.
 */
import { parseArgs } from 'node:util';
import type { ArcDirector } from '../director/ArcDirector.js';
import { ModelProvider } from '../director/ModelProvider.js';
import { HttpProvider, type ModelSettings } from '../inference/http.js';
import { llamaCPPConfig, lmStudioConfig } from '../inference/presets.js';
import type { ChatRequest, ChatResponse, InferenceProvider, LoadedAs } from '../inference/provider.js';
import { ARC_FORMAT_WORDS, BENCH_REPAIRS, playArcCase } from './arc.js';
import { ARC_BENCH } from './cases.js';
import { CaseDraw } from './Draw.js';
import { GAMEMASTER_BENCH } from './gamemaster-cases.js';
import { range } from '../utils/collections.js';

const { values: args } = parseArgs({
	options: {
		model: { type: 'string', default: 'google/gemma-4-31b-qat' },
		url: { type: 'string' },
		server: { type: 'string', default: 'lmstudio' },
		skill: { type: 'string' },
		only: { type: 'string' },
		show: { type: 'boolean', default: false },
		parallel: { type: 'string', default: '2' },
		context: { type: 'string', default: '16384' },
		format: { type: 'string', default: 'text' },
		bench: { type: 'string', default: 'arc' },
		seed: { type: 'string', default: '0' },
		run: { type: 'string', default: '0' },
		'think-cap': { type: 'string' },
	},
});

/**
 * One case's way to the server every case shares, so the model loads once: it keeps what came back, and never lets
 * the case's end unload the model the others use.
 */
class CaseLink implements InferenceProvider {
	/** Each reply, and what held it: the reply grammar, a schema, or nothing (a free ask, as of what its lookups found). */
	public readonly replies:{ heldBy:'grammar' | 'schema' | 'nothing'; res:ChatResponse }[] = [];
	private readonly _server:InferenceProvider;

	constructor(server:InferenceProvider) {
		this._server = server;
	}

	public async chat(req:ChatRequest):Promise<ChatResponse> {
		const res = await this._server.chat(req);
		this.replies.push({ heldBy: req.grammar && this.takesGrammar(req.model) && res.grammarRefused === undefined ? 'grammar' : req.responseFormat ? 'schema' : 'nothing', res });
		return res;
	}

	public configureModel(model:string, settings:ModelSettings):void {
		this._server.configureModel?.(model, settings);
	}

	public loadedAs(model:string):LoadedAs | undefined {
		return this._server.loadedAs?.(model);
	}

	public takesGrammar(model:string):boolean {
		return this._server.takesGrammar?.(model) ?? false;
	}

	public forgetModel():void {
		// The next case needs the model loaded still.
	}
}

const parallel = Math.max(1, Number(args.parallel));
const thinkCap = args['think-cap'] === undefined ? undefined : Number(args['think-cap']);
const arcFormat = Object.hasOwn(ARC_FORMAT_WORDS, args.format) ? ARC_FORMAT_WORDS[args.format] : undefined;
if (!arcFormat) {
	throw new Error(`--format is one of ${Object.keys(ARC_FORMAT_WORDS).join(', ')}`);
}
/** Each server by its word in `--server`. */
const SERVERS:{ readonly [word:string]:typeof lmStudioConfig } = { lmstudio: lmStudioConfig, llamacpp: llamaCPPConfig };
if (!Object.hasOwn(SERVERS, args.server)) {
	throw new Error(`--server is one of ${Object.keys(SERVERS).join(', ')}`);
}
// Thoughts run long on hard cases: they get room.
const server = new HttpProvider(SERVERS[args.server]({ baseURL: args.url, timeoutMs: 600_000, maxTokens: 8192 }));
const cases = (args.bench === 'gamemaster' ? GAMEMASTER_BENCH : ARC_BENCH).filter((c) => (!args.skill || c.skill === args.skill) && (!args.only || c.me.id === args.only));

/**
 * The model as the game's minds think: thinking, arcs in `--format` and a full run's repairs, sampled as its makers recommend. Not marked
 * as seeing images, as a model in the browser is not, so no thought is offered the map.
 */
const reasoning = (link:CaseLink) => (director:ArcDirector<string>) => director
	.addProvider(new ModelProvider('model', link).configure({ models: { main: { id: args.model, reasoning: true, contextLength: Number(args.context), maxParallel: parallel } } }))
	.withMind({ arcFormat, repairRetries: BENCH_REPAIRS });

console.log(`${cases.length} cases with ${args.model}, ${parallel} at once`);
const queue = [...cases];
let right = 0;
await Promise.all(range(parallel).map(async () => {
	for (let c = queue.shift(); c; c = queue.shift()) {
		const link = new CaseLink(server);
		const t0 = performance.now();
		const won = await playArcCase(c, { models: reasoning(link), draw: new CaseDraw(c.me.id, Number(args.seed), Number(args.run)), thinkCap }).then((outcome) => outcome === 'success').catch((err:unknown) => err instanceof Error ? err.message : String(err));
		right += won === true ? 1 : 0;
		const seconds = Math.round((performance.now() - t0) / 1000);
		console.log(`${won === true ? '✓' : '✗'} ${c.skill} L${c.level} ${c.me.id} ${seconds}s${typeof won === 'string' ? `  ${won}` : ''}`);
		for (const { heldBy, res } of args.show ? link.replies : []) {
			console.log(`   thought: ${(res.reasoning ?? '').replace(/\s+/g, ' ')}`);
			console.log(`   reply (held by ${heldBy}): ${res.content ?? ''}`);
		}
	}
}));
console.log(`${right}/${cases.length} right`);
