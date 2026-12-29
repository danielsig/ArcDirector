import type { DirectorLog, InferClock } from '../director/director-types.js';
import type { ChatRequest, ChatResponse, InferenceProvider } from './provider.js';
import { secondsOf, type SpeechAudio } from './speech-audio.js';
import { isRecord } from '../json.js';

function contentText(content:unknown):string {
	if (typeof content === 'string') {
		return content;
	}
	if (!Array.isArray(content)) {
		return '';
	}
	const parts:string[] = [];
	for (const part of content) {
		if (typeof part === 'string') {
			parts.push(part);
		}
		else if (isRecord(part) && typeof part.text === 'string') {
			parts.push(part.text);
		}
	}
	return parts.join('');
}

function findImage(payload:unknown):string | undefined {
	if (!isRecord(payload)) {
		return undefined;
	}
	return lastDataURL(payload.messages);
}

function lastDataURL(value:unknown):string | undefined {
	if (typeof value === 'string') {
		return value.startsWith('data:') ? value : undefined;
	}
	if (Array.isArray(value)) {
		let hit:string | undefined;
		for (const item of value) {
			hit = lastDataURL(item) ?? hit;
		}
		return hit;
	}
	if (isRecord(value)) {
		let hit:string | undefined;
		for (const item of Object.values(value)) {
			hit = lastDataURL(item) ?? hit;
		}
		return hit;
	}
	return undefined;
}

function stripContents(value:unknown, blocks:string[]):unknown {
	if (Array.isArray(value)) {
		return value.map((item) => {
			if (isRecord(item) && 'content' in item) {
				const text = contentText(item.content);
				if (text) {
					blocks.push(text);
				}
				const rest:{ [key:string]:unknown } = { ...item };
				delete rest.content;
				return rest;
			}
			return stripContents(item, blocks);
		});
	}
	if (isRecord(value)) {
		const out:{ [key:string]:unknown } = {};
		for (const [key, item] of Object.entries(value)) {
			out[key] = stripContents(item, blocks);
		}
		return out;
	}
	if (typeof value === 'string' && value.startsWith('data:')) {
		return '[image]';
	}
	return value;
}

function fence(text:string):string {
	let n = 3;
	const tick = '`';
	while (text.includes(tick.repeat(n))) {
		n += 1;
	}
	const marks = tick.repeat(n);
	return `${marks}\n${text}\n${marks}`;
}

/**
 * A response-format schema is kilobytes of grammar, so the message shows its name (wire `response_format` or raw
 * `responseFormat`) and the schema comes back apart, for a stored log to keep once. A GBNF `grammar` is shown by its
 * first rule's name, `reply`, and comes back apart the same way, as `{ name, grammar }`.
 */
function schemaNamed(payload:unknown):{ payload:unknown; schema?:{ [key:string]:unknown } } {
	if (!isRecord(payload)) {
		return { payload };
	}
	const out:{ [key:string]:unknown } = { ...payload };
	let schema:{ [key:string]:unknown } | undefined;
	const wire = out['response_format'];
	if (isRecord(wire) && isRecord(wire['json_schema']) && typeof wire['json_schema'].name === 'string') {
		schema = wire['json_schema'];
		out['response_format'] = schema.name;
	}
	const raw = out['responseFormat'];
	if (isRecord(raw) && typeof raw.name === 'string') {
		schema = raw;
		out['responseFormat'] = raw.name;
	}
	if (typeof out['grammar'] === 'string') {
		schema = { name: 'reply', grammar: out['grammar'] };
		out['grammar'] = schema.name;
	}
	return { payload: out, schema };
}

/** Wire/request dump: JSON minus message bodies, bodies in fences, schemas by name (the schema apart), last data-URL as `image`. */
export function formatChatLog(payload:unknown):{ message:string; image?:string; schema?:{ [key:string]:unknown } } {
	const blocks:string[] = [];
	const image = findImage(payload);
	const named = schemaNamed(payload);
	const json = JSON.stringify(stripContents(named.payload, blocks));
	const message = blocks.length > 0 ? `${json}\n${blocks.map(fence).join('\n')}` : json;
	return { message, ...image ? { image } : {}, ...named.schema ? { schema: named.schema } : {} };
}

/** A System One's pick: only a pick asks for the answer token's log probabilities. It is logged once, whole, by the pick. */
function isPick(req:ChatRequest):boolean {
	return req.topLogprobs !== undefined;
}

/** Who a request thinks for: the `You are …` of its system prompt, else its thread. */
function whoFromMessages(req:ChatRequest):string {
	for (const m of req.messages) {
		if (m.role !== 'system' || typeof m.content !== 'string') {
			continue;
		}
		const hit = /^You are ([^.]+)/.exec(m.content);
		if (hit) {
			return hit[1].trim();
		}
	}
	return req.thread ?? 'ArcDirector';
}

/**
 * `inner` timed into `clock` and logged: the prompt (the body as sent, when the server sends one), then the reply with
 * its timings, or why it failed. A stopped thought ends its request. A transcript and a voiced line are one line each.
 */
export function loggedProvider(inner:InferenceProvider, clock:InferClock, log:(entry:DirectorLog)=>void):InferenceProvider {
	const embed = inner.embed?.bind(inner);
	const transcribe = inner.transcribe?.bind(inner);
	const speak = inner.speak?.bind(inner);
	return {
		chat: async (req:ChatRequest):Promise<ChatResponse> => {
			if (isPick(req)) {
				return inner.chat(req);
			}
			const name = whoFromMessages(req);
			const t0 = performance.now();
			let sent = false;
			const prompt = (payload:unknown, path?:string):void => {
				sent = true;
				const dump = formatChatLog(payload);
				log({ name, message: `prompt${path ? ` ${path}` : ''}\n${dump.message}`, image: dump.image, schema: dump.schema });
			};
			try {
				const res = await inner.chat({ ...req, onRequest: ({ body, path }) => prompt(body, path) });
				if (!sent) {
					prompt(req);
				}
				const ms = Math.round(performance.now() - t0);
				recordInfer(clock, req.thread, ms, res);
				if (res.grammarRefused !== undefined) {
					log({ name, message: `${req.model} answers free from now on: its server turned down the reply grammar: ${res.grammarRefused}`, error: true });
				}
				const parts = [`${ms}ms`];
				if (res.promptMs !== undefined) {
					parts.push(`ctx ${Math.round(res.promptMs)}ms`);
				}
				if (res.generateMs !== undefined) {
					parts.push(`gen ${Math.round(res.generateMs)}ms`);
					if (res.outputTokens && res.generateMs > 0) {
						parts.push(`${res.outputTokens} tok ${(res.outputTokens / (res.generateMs / 1000)).toFixed(1)}/s`);
					}
				}
				if (res.cachedTokens) {
					parts.push(`cache ${res.cachedTokens}`);
				}
				if (res.toolCalls.length > 0) {
					parts.push(`tool ${res.toolCalls.map((c) => c.name).join(', ')}`);
				}
				const reasoning = res.reasoning?.trim() ?? '';
				const body = res.content?.trim() ?? '';
				if (reasoning && reasoning !== body && !body.includes(reasoning)) {
					parts.push(`(reasoning)\n${reasoning}`);
				}
				if (res.content) {
					parts.push(res.content);
				}
				else if (!reasoning && res.toolCalls.length === 0) {
					parts.push('(empty content)');
				}
				log({ name, message: parts.join('\n') });
				return res;
			}
			catch (err:unknown) {
				if (!sent) {
					prompt(req);
				}
				const ms = Math.round(performance.now() - t0);
				recordInfer(clock, req.thread, ms, {});
				const aborted = !!req.signal?.aborted;
				const text = aborted ? 'aborted' : err instanceof Error ? err.message : String(err);
				log({ name, message: `${ms}ms\n${text}`, error: !aborted });
				throw err;
			}
		},
		embed: embed ? (texts, model) => embed(texts, model) : undefined,
		systemOne: inner.systemOne?.bind(inner),
		transcribe: transcribe && ((req) => timed(log, req.speakerID, () => transcribe(req), ({ text }) => `heard ${clipSeconds(req.audio)}${sent(req.language && `in ${req.language}`, req.vocabulary?.length && `${req.vocabulary.length} words`, req.extra)}: ${text}`)),
		speak: speak && ((req) => timed(log, req.speakerID, () => speak(req), (audio) => `voiced ${clipSeconds(audio)}${sent(req.voice && `as ${req.voice}`, req.speed !== undefined && `speed ${req.speed}`, req.language && `in ${req.language}`, req.instructions && `"${req.instructions}"`, req.extra)}: ${req.text}`)),
	};
}

/**
 * What a speech request carried besides its text and sound, as the log shows it (`as bm_george, speed 0.85, extra seed`):
 * no server says when it ignored a field, so the log shows what was sent.
 */
function sent(...parts:(string | number | false | undefined | { readonly [field:string]:unknown })[]):string {
	const words = parts.map((part) => (typeof part === 'object' ? `extra ${Object.keys(part).join(' ')}` : part)).filter(Boolean);
	return words.length > 0 ? ` ${words.join(', ')}` : '';
}

/** `run`, logged under `speakerID` with how long it took: what it made, or why it failed. */
async function timed<T>(log:(entry:DirectorLog)=>void, speakerID:string | undefined, run:()=>Promise<T>, made:(value:T)=>string):Promise<T> {
	const name = speakerID ?? 'ArcDirector';
	const t0 = performance.now();
	try {
		const value = await run();
		log({ name, message: `${Math.round(performance.now() - t0)}ms ${made(value)}` });
		return value;
	}
	catch (err:unknown) {
		log({ name, message: `${Math.round(performance.now() - t0)}ms ${err instanceof Error ? err.message : String(err)}`, error: true });
		throw err;
	}
}

/** A clip's length as a log shows it: `2.4 s`. */
function clipSeconds(audio:SpeechAudio):string {
	return `${secondsOf(audio).toFixed(1)} s`;
}

/** One request's time into `clock`: wall time, and the context and generation time where the server says. */
function recordInfer(clock:InferClock, id:string | undefined, wallMs:number, res:{ promptMs?:number; generateMs?:number }):void {
	const context = res.promptMs;
	const generate = res.generateMs ?? (context !== undefined ? Math.max(0, wallMs - context) : wallMs);
	clock.calls += 1;
	clock.wallMs += wallMs;
	clock.lastWallMs = wallMs;
	if (context !== undefined) {
		clock.contextMs += context;
		clock.contextKnown += 1;
		clock.lastContextMs = context;
	}
	else {
		clock.lastContextMs = undefined;
	}
	clock.generateMs += generate;
	clock.lastGenerateMs = generate;
	if (id) {
		clock.thoughtMs[id] = (clock.thoughtMs[id] ?? 0) + generate;
	}
}
