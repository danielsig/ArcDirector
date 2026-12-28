/**
 * Plays the arc bench's cases (`ARC_BENCH`, or `GAMEMASTER_BENCH` with `--bench gamemaster`) with a model on LM
 * Studio, as the game's minds think, and prints how each went.
 *
 *   pnpm --filter arc-director bench --model google/gemma-4-e4b --skill questing
 *
 * Minds write Arc text, or the Arc format `--format` names (`json`, `schema`).
 * `--only <id>` plays the case of that character alone, and `--show` prints each thought's thought and reply. Each case
 * plays its form of run `--run` (default 0) at `--seed` (default 0), so one form can be looked at:
 * `--only Hedda --run 2 --show`. `--think-cap <tokens>` fails a case any of whose thoughts reasons past it.
 */
import { parseArgs } from 'node:util';
import type { ArcDirector } from '../director/ArcDirector.js';
import { ModelProvider } from '../director/ModelProvider.js';
import { HttpProvider, type ModelSettings } from '../inference/http.js';
import { lmStudioConfig } from '../inference/presets.js';
import type { ChatRequest, ChatResponse, InferenceProvider, LoadedAs } from '../inference/provider.js';
import type { ArcFormat } from '../mind/mind-types.js';
import { BENCH_REPAIRS, playArcCase } from './arc.js';
import { ARC_BENCH } from './cases.js';
import { CaseDraw } from './Draw.js';
import { GAMEMASTER_BENCH } from './gamemaster-cases.js';
import { range } from '../utils/collections.js';

const { values: args } = parseArgs({
	options: {
		model: { type: 'string', default: 'google/gemma-4-31b-qat' },
		url: { type: 'string', default: 'http://127.0.0.1:1234/v1' },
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
	public readonly replies:ChatResponse[] = [];
	private readonly _server:InferenceProvider;

	constructor(server:InferenceProvider) {
		this._server = server;
	}

	public async chat(req:ChatRequest):Promise<ChatResponse> {
		const res = await this._server.chat(req);
		this.replies.push(res);
		return res;
	}

	public configureModel(model:string, settings:ModelSettings):void {
		this._server.configureModel?.(model, settings);
	}

	public loadedAs(model:string):LoadedAs | undefined {
		return this._server.loadedAs?.(model);
	}

	public forgetModel():void {
		// The next case needs the model loaded still.
	}
}

const parallel = Math.max(1, Number(args.parallel));
const thinkCap = args['think-cap'] === undefined ? undefined : Number(args['think-cap']);
const FORMATS:readonly ArcFormat[] = ['text', 'json', 'schema'];
const arcFormat = FORMATS.find((format) => format === args.format);
if (!arcFormat) {
	throw new Error(`--format is one of ${FORMATS.join(', ')}`);
}
// Thoughts run long on hard cases: they get room.
const server = new HttpProvider(lmStudioConfig({ baseURL: args.url, timeoutMs: 600_000, maxTokens: 8192 }));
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
		const won = await playArcCase(c, reasoning(link), undefined, new CaseDraw(c.me.id, Number(args.seed), Number(args.run)), thinkCap).then((outcome) => outcome === 'success').catch((err:unknown) => err instanceof Error ? err.message : String(err));
		right += won === true ? 1 : 0;
		const seconds = Math.round((performance.now() - t0) / 1000);
		console.log(`${won === true ? '✓' : '✗'} ${c.skill} L${c.level} ${c.me.id} ${seconds}s${typeof won === 'string' ? `  ${won}` : ''}`);
		for (const response of args.show ? link.replies : []) {
			console.log(`   thought: ${(response.reasoning ?? '').replace(/\s+/g, ' ')}`);
			console.log(`   reply:   ${response.content ?? ''}`);
		}
	}
}));
console.log(`${right}/${cases.length} right`);
