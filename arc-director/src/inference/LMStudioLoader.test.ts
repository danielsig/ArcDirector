import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LMStudioLoader } from './LMStudioLoader.js';
import type { HttpLoadConfig } from './load-config.js';

type Instance = { id:string; config:{ [key:string]:unknown } };

type Server = {
	/** A loader on this server, each model loaded as `load` says; `configured` (default: those) are never unloaded for room. */
	loader:(load?:{ [key:string]:HttpLoadConfig }, configured?:string[])=>LMStudioLoader;
	/** Each load and unload asked for: `load gemma`, `unload stray`. */
	calls:string[];
	/** The body of each load and unload. */
	bodies:{ [key:string]:unknown }[];
};

/**
 * An LM Studio server in memory, through a fake fetch: its models by key, each with its loaded instances. Without
 * `manages`, `api/v1/models` is a 404, as on Ollama or a plain OpenAI server. It gives a load at most `maxParallel` slots,
 * and adds what `onLoad` gives to what the copy says it is loaded with.
 */
function server(models:{ [name:string]:Instance[] }, opts:{ manages?:boolean; maxParallel?:number; embedding?:string; onLoad?:()=>{ [name:string]:unknown } } = {}):Server {
	const calls:string[] = [];
	const bodies:{ [key:string]:unknown }[] = [];
	const manages = opts.manages ?? true;
	const fetch = (async () => ({
		ok: manages,
		status: manages ? 200 : 404,
		json: async () => ({ models: Object.entries(models).map(([key, loaded]) => ({ key, type: key === opts.embedding ? 'embedding' : 'llm', loaded_instances: loaded })) }),
	})) as unknown as typeof globalThis.fetch;
	const post = async (url:string, body:{ [key:string]:unknown }):Promise<{ [key:string]:unknown }> => {
		const unload = url.endsWith('unload');
		calls.push(`${unload ? 'unload' : 'load'} ${String(body.instance_id ?? body.model)}`);
		bodies.push(body);
		if (unload) {
			for (const list of Object.values(models)) {
				list.splice(0, list.length, ...list.filter((inst) => inst.id !== body.instance_id));
			}
			return {};
		}
		const model = String(body.model);
		const config = { ...opts.onLoad?.(), ...body, parallel: Math.min(Number(body.parallel ?? 1), opts.maxParallel ?? Infinity) };
		(models[model] ??= []).push({ id: model, config });
		return { instance_id: model, type: 'llm', load_config: config };
	};
	return {
		calls,
		bodies,
		loader: (load = {}, configured = Object.keys(load)) => new LMStudioLoader({
			url: (path) => path,
			fetch,
			timeoutMs: 1000,
			headers: () => ({}),
			post,
			loadOf: (model) => load[model] ?? {},
			configured: () => configured,
			catalog: () => undefined,
		}),
	};
}

describe('LMStudioLoader', () => {
	it('loads a model as configured once, and reuses it after', async () => {
		const { loader, calls, bodies } = server({});
		const lm = loader({ gemma: { contextLength: 8192, parallel: 4 } });
		await lm.ensureReady('gemma');
		await lm.ensureReady('gemma');
		assert.equal(lm.present, true);
		assert.deepEqual(calls, ['load gemma']);
		assert.deepEqual(bodies[0], { model: 'gemma', echo_load_config: true, parallel: 4, context_length: 8192 });
	});

	it('loads an embedding model beside a chat model no provider of its own is configured with, with none of a chat model\'s settings', async () => {
		const { loader, calls, bodies } = server({ gemma: [{ id: 'gemma', config: {} }], embed: [] }, { embedding: 'embed' });
		const lm = loader({ embed: {} });
		await lm.ensureReady('embed');
		await lm.ensureReady('embed');
		assert.deepEqual(calls, ['load embed']);
		assert.deepEqual(bodies[0], { model: 'embed', echo_load_config: true });
		// A chat model making room leaves it loaded too.
		await loader({ qwen: {} }).ensureReady('qwen');
		assert.deepEqual(calls.slice(1), ['unload gemma', 'load qwen']);
	});

	it('reloads an instance of another context, and makes room by unloading only what no configured model is', async () => {
		const { loader, calls } = server({ gemma: [{ id: 'gemma', config: { context_length: 4096 } }], qwen: [{ id: 'qwen', config: {} }], stray: [{ id: 'stray', config: {} }] });
		await loader({ gemma: { contextLength: 8192 }, qwen: {} }).ensureReady('gemma');
		assert.deepEqual(calls, ['unload gemma', 'unload stray', 'load gemma']);
	});

	it('leaves what is not set as LM Studio has it, however a copy is loaded', async () => {
		const { loader, calls, bodies } = server({ gemma: [{ id: 'gemma', config: { context_length: 5120, parallel: 1, eval_batch_size: 64, flash_attention: false } }] });
		await loader({ gemma: {} }).ensureReady('gemma');
		assert.deepEqual(calls, []);
		await loader({ qwen: { flashAttention: false, contextCheckpoints: 0, numExperts: 4, physicalBatchSize: 256 } }).ensureReady('qwen');
		assert.deepEqual(bodies.at(-1), { model: 'qwen', flash_attention: false, context_checkpoints: 0, num_experts: 4, physical_batch_size: 256, echo_load_config: true });
	});

	it('loads again, once, when a loaded copy shows more of its settings apply', async () => {
		const models:{ [name:string]:Instance[] } = {};
		const load:{ [key:string]:HttpLoadConfig } = { inkling: { parallel: 2 } };
		const { loader, calls } = server(models, { onLoad: () => {
			load.inkling = { parallel: 2, numExperts: 4 };
			return { num_experts: 8 };
		} });
		const lm = loader(load);
		await lm.ensureReady('inkling');
		assert.deepEqual(calls, ['load inkling', 'unload inkling', 'load inkling']);
		await lm.ensureReady('inkling');
		assert.equal(calls.length, 3);
	});

	it('asks for a context in the whole blocks LM Studio gives, so a copy it rounded up fits', async () => {
		const { loader, calls, bodies } = server({ gemma: [{ id: 'gemma', config: { context_length: 5120 } }] });
		await loader({ gemma: { contextLength: 5000 } }).ensureReady('gemma');
		assert.deepEqual(calls, []);
		await loader({ qwen: { contextLength: 4097 } }).ensureReady('qwen');
		assert.equal(bodies.at(-1)?.context_length, 4352);
	});

	it('keeps what a load gave, though it is not all that was asked', async () => {
		const { loader, calls } = server({}, { maxParallel: 2 });
		const lm = loader({ gemma: { parallel: 4 } });
		await lm.ensureReady('gemma');
		await lm.ensureReady('gemma');
		assert.deepEqual(calls, ['load gemma']);
	});

	it('does not reload an instance a request is using', async () => {
		const { loader, calls } = server({ gemma: [{ id: 'gemma', config: { context_length: 4096 } }] });
		const lm = loader({ gemma: { contextLength: 8192 } });
		lm.hold('gemma');
		await lm.ensureReady('gemma');
		assert.deepEqual(calls, [], 'busy: left as it is');
		lm.release('gemma');
		await lm.ensureReady('gemma');
		assert.deepEqual(calls, ['unload gemma', 'load gemma'], 'idle again: reloaded');
	});

	it('gives each request its slot\'s share of the context, by the slots the load got', async () => {
		const lm = server({}, { maxParallel: 2 }).loader({ gemma: { contextLength: 8192, parallel: 4 } });
		assert.equal(lm.contextOf('gemma'), undefined, 'not loaded yet');
		await lm.ensureReady('gemma');
		assert.deepEqual(lm.contextOf('gemma'), { whole: 8192, slot: 4096, slots: 2 }, 'two slots, not the four asked for');
	});

	it('loads nothing where the server has no model management, and counts a model a request JIT-loaded as loaded', async () => {
		const { loader, calls } = server({}, { manages: false });
		const lm = loader({ gemma: { contextLength: 8192 } });
		await lm.ensureReady('gemma');
		assert.equal(lm.present, false);
		assert.deepEqual(calls, []);
		assert.equal(lm.hasReusable('gemma'), false);
		lm.loadedByRequest('gemma');
		assert.equal(lm.hasReusable('gemma'), true);
		assert.equal(lm.contextOf('gemma'), undefined, 'how it was loaded is not known');
	});
});
