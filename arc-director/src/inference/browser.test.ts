import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BrowserProvider, contextCap, contextToLoad, inPageFetch, loadFailure, storedModels, type WllamaEngine } from './browser.js';
import { ggufMetadata } from './gguf.js';
import { HttpProvider } from './http.js';
import { JevSystemOne } from './system-one.js';
import { ModelDownload } from './download.js';
import { showLoadingBar } from './loading-bar.js';
import { range } from '../utils/collections.js';

/** A wllama that answers every chat with `chunks`, as one reply or streamed, and records what it was asked. */
function fakeWllama(chunks:{ reasoning_content?:string; content?:string }[]):{ wllama:WllamaEngine; asked:{ [key:string]:unknown }[]; stopped:()=>boolean } {
	const asked:{ [key:string]:unknown }[] = [];
	let signal:AbortSignal | undefined;
	const wllama:WllamaEngine = {
		modelManager: { cacheManager: { list: async () => [], open: async () => null, deleteMany: async () => undefined } },
		loadModel: async () => undefined,
		// eslint-disable-next-line no-restricted-syntax -- wllama's own name
		loadModelFromUrl: async () => undefined,
		exit: async () => undefined,
		getModelMetadata: () => ({ meta: {} }),
		getLoadedContextInfo: () => ({ has_chat: true }),
		createTranscription: async () => ({ text: '' }),
		createSpeech: async () => ({ audio: new ArrayBuffer(0) }),
		// A decision model's answer: the likeliest choice, as Laya's head picks it.
		createSystemOne: async (params) => {
			asked.push(params);
			const questions = params['questions'] as { [key:string]:{ criteria:{ [key:string]:string } } };
			const choice = Object.keys(questions['pick'].criteria).at(-1)!;
			return { model: 'laya', answers: { pick: { type: 'choice', choice, probabilities: { [choice]: 0.9 }, confidence: 0.9 } } };
		},
		createChatCompletion: async (params) => {
			asked.push(params);
			signal = params['abortSignal'] as AbortSignal;
			if (!params['stream']) {
				return {
					choices: [{
						message: { content: chunks.map((c) => c.content ?? '').join('') },
						logprobs: { content: [{ token: 'A', logprob: -0.1, top_logprobs: [{ token: 'A', logprob: -0.1 }, { token: 'B', logprob: -2.5 }] }] },
						finish_reason: 'stop',
					}],
				};
			}
			return (async function* () {
				for (const delta of chunks) {
					if (signal?.aborted) {
						return;
					}
					yield { choices: [{ index: 0, delta, finish_reason: null }] };
				}
				yield { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
			})();
		},
	};
	return { wllama, asked, stopped: () => !!signal?.aborted };
}

/** A GGUF header with `entries`: a string, a number as a u32, an array of strings, or an array of numbers as u32s. */
function gguf(entries:{ [key:string]:string | number | string[] | number[] }):Blob {
	const bytes:number[] = [];
	const u32 = (n:number):void => { bytes.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255); };
	const u64 = (n:number):void => { u32(n); u32(0); };
	const str = (text:string):void => { const b = new TextEncoder().encode(text); u64(b.length); bytes.push(...b); };
	u32(0x46554747);
	u32(3);
	u64(0);
	u64(Object.keys(entries).length);
	for (const [key, value] of Object.entries(entries)) {
		str(key);
		if (typeof value === 'string') { u32(8); str(value); }
		else if (typeof value === 'number') { u32(4); u32(value); }
		else if (typeof value[0] === 'string') { u32(9); u32(8); u64(value.length); (value as string[]).forEach(str); }
		else { u32(9); u32(4); u64(value.length); (value as number[]).forEach(u32); }
	}
	return new Blob([new Uint8Array(bytes)]);
}

function providerOn(wllama:WllamaEngine):HttpProvider {
	return new HttpProvider({ baseURL: 'http://browser.invalid/v1', fetch: inPageFetch(() => Promise.resolve(wllama)) });
}

describe('browser', () => {
	it('reads the store as models, a half-downloaded split one incomplete instead of hiding the rest', () => {
		const part = (url:string, size = 10, originalSize = size) => ({ name: url.split('/').pop()!, size, metadata: { originalURL: url, originalSize } });
		const gemma = 'https://hf.co/g/gemma-00001-of-00003.gguf';
		const laya = 'https://hf.co/l/laya-Q8_0.gguf';
		const models = storedModels([
			part(gemma),
			part('https://hf.co/g/gemma-00003-of-00003.gguf', 4, 10),
			// Still downloading: no URL until it is whole.
			{ name: 'gemma-00002', size: 3, metadata: { originalURL: '', originalSize: 0 } },
			part(laya),
		]);
		assert.deepEqual([...models.keys()], [gemma, laya]);
		assert.equal(models.get(gemma)!.complete, false, 'a part missing, another cut short');
		assert.deepEqual(models.get(gemma)!.parts.map((p) => p.slice(-19)), ['00001-of-00003.gguf', '00002-of-00003.gguf', '00003-of-00003.gguf']);
		assert.equal(models.get(laya)!.complete, true);
	});

	it('answers a streamed chat from the model in the page, its reasoning apart', async () => {
		const { wllama, asked } = fakeWllama([{ reasoning_content: 'The gate is shut.' }, { content: '{"steps":' }, { content: '[]}' }]);
		const res = await providerOn(wllama).chat({ model: 'gemma', messages: [{ role: 'user', content: 'hi' }], enableReasoning: true });
		assert.equal(res.content, '{"steps":[]}');
		assert.equal(res.reasoning, 'The gate is shut.');
		assert.equal(asked[0]?.['stream'], true);
	});

	it('answers a System One pick from a decision model in the page', async () => {
		const { wllama, asked } = fakeWllama([]);
		const pick = new JevSystemOne({ baseURL: 'http://browser.invalid/v1/systemone', model: 'laya', fetch: inPageFetch(() => Promise.resolve(wllama)) });
		assert.equal(await pick.pick('You are hurt.', 'stay alive', { stab: 'stab(Orc)', flee: 'flee(Orc)' }), 'flee');
		assert.deepEqual(asked[0], { state: 'You are hurt.', questions: { pick: { type: 'choice', instructions: 'stay alive', criteria: { stab: 'stab(Orc)', flee: 'flee(Orc)' } } } });
	});

	it('answers in one piece when the caller wants scores, as System One does', async () => {
		const { wllama } = fakeWllama([{ content: 'A' }]);
		const res = await providerOn(wllama).chat({ model: 'gemma', messages: [{ role: 'user', content: 'pick' }], maxTokens: 1, topLogprobs: 2, sampling: { temperature: 0 } });
		assert.equal(res.content, 'A');
		assert.ok((res.logprobs?.['A'] ?? -Infinity) > (res.logprobs?.['B'] ?? -Infinity));
	});

	it('stops the model once the reasoning budget runs out', async () => {
		const thought = range(40).map((i) => ({ reasoning_content: `I need to lower the Bridge, step ${i}. ` }));
		const { wllama, stopped } = fakeWllama([...thought, { content: '{}' }]);
		const provider = providerOn(wllama);
		provider.configureModel('gemma', { reasoningBudget: 16 });
		const res = await provider.chat({ model: 'gemma', messages: [{ role: 'user', content: 'hi' }], enableReasoning: true });
		assert.equal(res.truncated, true);
		assert.equal(res.content, undefined);
		assert.ok(stopped(), 'the model stops thinking too, not only the reader');
	});

	it("hands the engine what is left of the thought's reasoning budget, and lets it end the reasoning", async () => {
		const { wllama, asked } = fakeWllama([...range(12).map((i) => ({ reasoning_content: `step ${i} ` })), { content: '{}' }]);
		const provider = new HttpProvider({ baseURL: 'http://browser.invalid/v1', fetch: inPageFetch(() => Promise.resolve(wllama)), budgetField: 'thinking_budget_tokens' });
		provider.configureModel('gemma', { reasoningBudget: 16, reasoningFloor: 0 });
		const res = await provider.chat({ model: 'gemma', messages: [{ role: 'user', content: 'hi' }], enableReasoning: true, reasoningSpent: 10 });
		await provider.chat({ model: 'gemma', messages: [{ role: 'user', content: 'hi' }], enableReasoning: true, reasoningSpent: 20 });
		assert.equal(res.content, '{}', 'twelve thought past six left: the engine ends it, the client does not');
		assert.deepEqual(asked.map((params) => params['thinking_budget_tokens']), [6, 0]);
	});

	it('fails a load that llama.cpp failed, or that put no layer on the GPU, and passes one on the GPU', () => {
		const oom = ['ggml_aligned_malloc: insufficient memory (attempted to allocate 4873.55 MB)', "srv    load_model: failed to load model, 'models/model-00001-of-00009.gguf'"];
		assert.match(loadFailure(oom) ?? '', /could not load: .*insufficient memory/);
		assert.match(loadFailure(['ggml_webgpu: Failed to get an adapter: none', 'load_tensors: offloaded 0/43 layers to GPU']) ?? '', /got no GPU.*: .*Failed to get an adapter/);
		assert.equal(loadFailure(['load_tensors: offloaded 43/43 layers to GPU']), undefined);
		assert.equal(loadFailure([]), undefined, 'an engine that says nothing of layers is taken at its word');
	});

	it("reads a model's header, and caps its context, every thought's share together, below what one GPU dispatch can re-rope", async () => {
		const meta = await ggufMetadata(gguf({
			'general.architecture': 'gemma4',
			'tokenizer.ggml.tokens': ['<pad>', '<eos>', 'hi'],
			'gemma4.attention.head_count_kv': 2,
			'gemma4.attention.key_length': 512,
			'gemma4.attention.value_length': 512,
			'gemma4.attention.sliding_window_pattern': [1, 1, 0],
		}));
		assert.equal(meta.get('gemma4.attention.key_length'), 512);
		assert.equal(meta.has('tokenizer.ggml.tokens'), false, 'arrays of strings are skipped');
		// The default browser model: 16 384 tokens x 2 heads x 512 is 65 536 workgroups of 256, one past WebGPU's most.
		assert.equal(contextCap(meta), 16128);
		assert.equal(contextCap(new Map([['general.architecture', 'gemma4']])), undefined, 'a header that names no heads caps nothing');
	});

	it('loads its context in all, split evenly among its thoughts in whole blocks, the whole held to the cap', () => {
		assert.equal(contextToLoad(16384, 4), 16384, 'a quarter each, as LM Studio splits it');
		assert.equal(contextToLoad(16384, 3), 3 * 5376, 'whole blocks of 256 each: llama.cpp would round 5461 up');
		assert.equal(contextToLoad(32768, 4, 16128), 4 * 3840, 'one re-rope spans every share, so the cap holds all four together');
		assert.equal(contextToLoad(2048, 16), 16 * 256, 'a block each at least');
	});

	it('answers 400 with its message what the engine turns down, so the caller asks again without a grammar', async () => {
		const { wllama, asked } = fakeWllama([{ content: 'wait()' }]);
		const answer = wllama.createChatCompletion;
		wllama.createChatCompletion = async (params) => {
			if (params['grammar'] !== undefined) {
				asked.push(params);
				throw new Error('failed to parse grammar');
			}
			return answer(params);
		};
		const provider = new HttpProvider({ baseURL: 'http://browser.invalid/v1', fetch: inPageFetch(() => Promise.resolve(wllama)), grammarField: 'grammar' });
		const res = await provider.chat({ model: 'gemma', messages: [{ role: 'user', content: 'go' }], grammar: 'reply ::= "wait()"' });
		assert.equal(res.content, 'wait()');
		assert.equal(res.grammarRefused, 'failed to parse grammar');
		assert.deepEqual(asked.map((params) => 'grammar' in params), [true, false]);
	});

	it('rejects a chat aborted while the engine answers', async () => {
		const { wllama } = fakeWllama([]);
		const stop = new AbortController();
		wllama.createChatCompletion = async () => {
			stop.abort();
			throw new Error('aborted');
		};
		await assert.rejects(inPageFetch(() => Promise.resolve(wllama))('http://browser.invalid/v1/chat/completions', { method: 'POST', body: '{}', signal: stop.signal }));
	});

	it('is not found at any other path, as on a server without it', async () => {
		const res = await inPageFetch(() => Promise.resolve(fakeWllama([]).wllama))('http://browser.invalid/api/v1/models', { method: 'GET' });
		assert.equal(res.status, 404);
	});
});

/** A page with just what a loading bar uses: nodes that record their children and text. */
type FakeNode = { tag:string; textContent:string | null; style:{ cssText:string }; children:FakeNode[]; parent?:FakeNode; value?:number; max?:number; childElementCount:number; append(...nodes:FakeNode[]):void; remove():void };

function fakeNode(tag:string):FakeNode {
	const node:FakeNode = {
		tag,
		textContent: null,
		style: { cssText: '' },
		children: [],
		get childElementCount() {
			return node.children.length;
		},
		append(...nodes) {
			for (const child of nodes) {
				child.parent = node;
				node.children.push(child);
			}
		},
		remove() {
			node.parent?.children.splice(node.parent.children.indexOf(node), 1);
			node.parent = undefined;
		},
	};
	return node;
}

describe('BrowserProvider.unsupported', () => {
	/** Calls `unsupported` as if the page's browser were `userAgent`, with WebGPU only given `gpu` and JSPI and relaxed SIMD only when `fast`. */
	async function unsupportedAs(userAgent:string, { gpu, fast = false }:{ gpu?:unknown; fast?:boolean } = {}):Promise<string | undefined> {
		const stubs = { navigator: { userAgent, gpu }, WebAssembly: fast ? { Suspending: class {}, validate: () => true } : {} };
		const previous = Object.keys(stubs).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
		for (const [name, value] of Object.entries(stubs)) {
			Object.defineProperty(globalThis, name, { configurable: true, value });
		}
		try {
			return await BrowserProvider.unsupported();
		}
		finally {
			for (const [name, descriptor] of previous) {
				if (descriptor) {
					Object.defineProperty(globalThis, name, descriptor);
				}
				else {
					delete (globalThis as { [key:string]:unknown })[name];
				}
			}
		}
	}

	const CHROME = 'Mozilla/5.0 Chrome/131.0.0.0';
	const FIREFOX = 'Mozilla/5.0 Firefox/133.0';
	const SAFARI = 'Mozilla/5.0 Version/18.0 Safari/605.1.15';

	it('says Firefox cannot yet without JSPI, and an old one cannot once it has JSPI but no WebGPU', async () => {
		assert.equal(await unsupportedAs(FIREFOX), "Firefox can't run AI models on the graphics card yet.\nTry Chrome.");
		assert.equal(await unsupportedAs(FIREFOX, { fast: true }), "This version of Firefox can't run AI models on the graphics card.\nTry Chrome.");
	});

	it('sends a browser without WebGPU to the other browsers', async () => {
		assert.equal(await unsupportedAs(CHROME), "This browser can't run AI models on the graphics card.\nTry Firefox.");
		assert.equal(await unsupportedAs(SAFARI), "This browser can't run AI models on the graphics card.\nTry Chrome or Firefox.");
	});

	it('sends every iOS browser to a computer, since they are all WebKit there', async () => {
		for (const agent of ['Mozilla/5.0 (iPhone) Version/18.0 Safari/605.1.15', 'Mozilla/5.0 (iPhone) CriOS/131.0.0.0 Safari/604.1', 'Mozilla/5.0 (iPad) FxiOS/133.0 Safari/605.1.15', 'Mozilla/5.0 (Macintosh) CriOS/131.0.0.0 Safari/604.1']) {
			assert.equal(await unsupportedAs(agent), "This browser can't run AI models on the graphics card.\nTry a computer.");
		}
	});

	it('calls a browser with WebGPU but no JSPI too old', async () => {
		assert.equal(await unsupportedAs(CHROME, { gpu: {} }), 'This browser is too old to run AI models on the graphics card.\nTry Firefox.');
	});

	// `gpuAdapter` keeps its first answer for the page, so only this test may get that far.
	it('says the browser turned the graphics card off when WebGPU gives no adapter', async () => {
		const gpu = { requestAdapter: () => Promise.resolve(null) };
		assert.equal(await unsupportedAs(CHROME, { gpu, fast: true }), 'Your browser has turned off the graphics card, most often after a crash.\nQuit the browser completely and open it again. Try Firefox.');
	});
});

describe('loading bar', () => {
	it('shows one bar per download while it loads, with what it is doing, and goes once it is loaded', async () => {
		const body = fakeNode('body');
		(globalThis as { document?:unknown }).document = { body, createElement: fakeNode };
		try {
			let finish = ():void => undefined;
			let report:(p:{ progress:number; text:string })=>void = () => undefined;
			const download = new ModelDownload((r) => new Promise<void>((resolve) => {
				report = r;
				finish = resolve;
			}));
			const model = 'https://example.org/skaldic-gemma-4-e4b-Q4_K_M-00001-of-00009.gguf';
			showLoadingBar(download, model);
			showLoadingBar(download, model);
			const panel = body.children[0];
			assert.equal(panel.children.length, 1, 'one bar for a download, however many models share it');
			const [name, bar, , label] = panel.children[0].children;
			assert.equal(name.textContent, 'skaldic-gemma-4-e4b-Q4_K_M');
			report({ progress: 0.25, text: 'Downloading 1.2 of 4.6 GB' });
			assert.equal(bar.value, 0.25);
			assert.equal(label.textContent, 'Downloading 1.2 of 4.6 GB');
			finish();
			await download.done;
			assert.equal(body.children.length, 0, 'the panel goes with its last bar');
			const stopped = new ModelDownload(() => new Promise<void>(() => undefined));
			showLoadingBar(stopped, model);
			const button = body.children[0].children[0].children[2] as FakeNode & { onclick?:()=>void };
			button.onclick?.();
			assert.equal(stopped.canceled, true);
			assert.equal(body.children.length, 0, 'a canceled download takes its bar with it');
		}
		finally {
			delete (globalThis as { document?:unknown }).document;
		}
	});
});
