import { envGet } from '../env.js';
import { isRecord } from '../json.js';
import {
	alwaysReasons,
	asModelList,
	findModel,
	isReasoningModel,
	modelIDsMatch,
	pickReasoningOption,
	reasoningGrammar,
	reasonsInTags,
	reasoningOffMode,
	reasoningTagsOf,
	ReasoningOff,
	type ModelInfo,
	type ReasoningOption,
} from './models.js';
import {
	DEFAULT_WRAP_UP_LINE,
	RefusedRequestError,
	samplingOf,
	type ChatContent,
	type ChatContentPart,
	type ChatMessage,
	type ChatRequest,
	type ChatResponse,
	type InferenceProvider,
	type Sampling,
	type LoadedAs,
	type SpeakRequest,
	type TranscribeRequest,
	type Transcript,
} from './provider.js';
import { fromWav, toWav, type SpeechAudio } from './speech-audio.js';
import {
	resolveAssistantPrefill,
	withAssistantPrefill,
	type ApplyPromptTemplate,
} from './assistant-reasoning.js';
import {
	pickBestThread,
	rememberThread,
	type ThreadSnapshot,
} from './thread-cache.js';
import { sleep } from '../turn.js';
import { compact, defined } from '../utils/collections.js';
import { LMStudioLoader } from './LMStudioLoader.js';
import { withoutUnsupported, type HttpLoadConfig } from './load-config.js';
import { TokenRatio } from './TokenRatio.js';
import { TokenRoom } from './TokenRoom.js';
import { chatWire, cleanReasoning, loops, REASONING_EFFORT, responsesWire, reasoningStream, type Wire, type WireAsk } from './wire-formats.js';

export { loadConfigFits, type HttpLoadConfig } from './load-config.js';

/** How hard a model thinks, when it thinks. */
export type ReasoningEffort = Exclude<ReasoningOption, 'off' | 'on'>;

function isVramError(msg:string):boolean {
	return /vram|out of memory|\boom\b|not enough memory|failed to allocate|cuda.*alloc|insufficient.*(memory|vram)|ggml.*alloc|metal.*oom|no extra buffer/i.test(msg);
}

/** What one model on a server runs with. Unset fields fall back to the provider's own config. */
export interface ModelSettings {
	contextLength?:number;
	enableReasoning?:boolean;
	reasoningEffort?:ReasoningEffort;
	/**
	 * Most tokens a thought may reason, its requests together (`ChatRequest.reasoningSpent`). The first may spend all of it;
	 * after that (after a tool call, say) each is capped at what is left, but the cap drops by at most half each time and
	 * never below `reasoningFloor`. At 256 with the floor at 64: 256, then at least 128, then at least 64.
	 * The reply then comes back `truncated`, with no content and the reasoning so far as its `reasoning`, for the caller
	 * to answer from, as it does when the server stops it at the reply's cap (its allowance, plus room to answer).
	 * Default: no limit. A turn that does not reason is cut the same way past a few tokens, unless its model cannot turn
	 * reasoning off.
	 */
	reasoningBudget?:number;
	/**
	 * How many tokens a thought may reason, over all its requests, before it is told to wrap up. Its reasoning is stopped
	 * there, and it is asked once more, with what it thought so far and the line `ChatRequest.reasoningWrapUpLine`. It may
	 * then reason on up to its budget. Must be under `reasoningBudget`. Default: none, so it reasons to its budget untold.
	 */
	reasoningWrapUpAt?:number;
	/**
	 * The lowest the reasoning cap may go after a tool call: each later request may reason at least this much. Clamped to
	 * `reasoningBudget` (under a budget of 32 the floor is 32). Default 64; 0 lets a thought run out of reasoning.
	 */
	reasoningFloor?:number;
	/** Tokens a reply that reasons on a budget may answer in past its allowance: an Arc that draws, or holds a long block, needs more. Default 512. */
	answerRoom?:number;
	/** How it picks each token. Default {@link DEFAULT_SAMPLING}. */
	sampling?:Sampling;
	/** Thoughts it answers at once. A server that loads models itself runs that many side by side. */
	maxParallel?:number;
	/** How LM Studio loads it besides, over the provider's own `load`. */
	load?:Omit<HttpLoadConfig, 'contextLength' | 'parallel'>;
}

/** A reply as it came over the wire, or the reasoning so far when the reasoning budget cut it off. */
type Got = { json:{ [key:string]:unknown }; firstMs?:number; wallMs:number; cutReasoning?:string; grammarRefused?:string };

export interface HttpProviderConfig {
	baseURL?:string;
	apiKey?:string;
	fetch?:typeof fetch;
	/** How long a request may hear nothing from the server before it fails; a reply still streaming in is never cut. */
	timeoutMs?:number;
	/** Sent as `max_tokens` only if set. When omitted, thinking still gets a 512-token cap so CoT cannot fill the window. */
	maxTokens?:number;
	/**
	 * When false (default), disable reasoning on reasoning models.
	 */
	enableReasoning?:boolean;
	/**
	 * Reasoning intensity (`minimal` / `low` / `medium` / `high` / `xhigh`).
	 * Ignored unless `enableReasoning` is true, and only sent when the listed
	 * model allows that option (`low` if omitted and allowed).
	 */
	reasoningEffort?:ReasoningEffort;
	/** Used when POST /api/v1/models/load exists. */
	load?:HttpLoadConfig;
	/**
	 * Apply the model's prompt template (LM Studio SDK `applyPromptTemplate`).
	 * When reasoning is off, used to derive the Harmony `to=user` / empty-reasoning prefill.
	 * When a turn asks for canned reasoning, used to wrap it in the model's reasoning tokens.
	 */
	applyPromptTemplate?:ApplyPromptTemplate;
	/**
	 * The body field a server that ends reasoning at its budget itself takes it in (llama.cpp's `thinking_budget_tokens`):
	 * each request is sent what its thought has left of the budget, and its stream is not cut.
	 */
	budgetField?:string;
	/**
	 * Which turns are sent `budgetField`: `all` (default), or `own`, only those whose thought must end in an answer at
	 * once: one with its own budget (`ChatRequest.reasoningBudget`), and one asked not to think of a model that cannot turn
	 * reasoning off. Those go to chat completions, since LM Studio's responses API ignores the field.
	 */
	budgetTurns?:'all' | 'own';
	/**
	 * The body field a server that holds an answer to a GBNF grammar takes it in (llama.cpp's `grammar`): a request's
	 * {@link ChatRequest.grammar} is sent there, after a `root` rule that lets the model's reasoning through first where
	 * it reasons. Unset, no grammar is sent, and {@link HttpProvider.takesGrammar} says no.
	 */
	grammarField?:string;
}

/** `messages` with the model's reasoning turned off: `/no_think` at the end of the first system message, or a system message of its own. */
function withoutReasoning(messages:ChatMessage[]):ChatMessage[] {
	const out = messages.map((m) => ({ ...m }));
	for (let i = 0; i < out.length; i++) {
		const m = out[i];
		if (m.role !== 'system' || m.content === undefined) {
			continue;
		}
		out[i] = { ...m, content: appendNoThink(m.content) };
		return out;
	}
	out.unshift({ role: 'system', content: '/no_think' });
	return out;
}

function appendNoThink(content:ChatContent):ChatContent {
	if (typeof content === 'string') {
		return content.includes('/no_think') ? content : `${content}\n/no_think`;
	}
	const parts:ChatContentPart[] = content.map((p) => (
		p.type === 'text' ? { ...p } : { type: 'image_url', image_url: { ...p.image_url } }
	));
	for (let i = parts.length - 1; i >= 0; i--) {
		const part = parts[i];
		if (part.type !== 'text') {
			continue;
		}
		if (!part.text.includes('/no_think')) {
			parts[i] = { type: 'text', text: `${part.text}\n/no_think` };
		}
		return parts;
	}
	parts.push({ type: 'text', text: '/no_think' });
	return parts;
}

function defaultBaseURL():string {
	return 'http://127.0.0.1:1234/v1';
}

/** What a server's error body says: its `error.message`, else its first 240 letters. */
function errorText(text:string):string {
	let parsed:unknown;
	try {
		parsed = text ? JSON.parse(text) : {};
	}
	catch {
		parsed = {};
	}
	const err = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : parsed;
	return isRecord(err) && typeof err.message === 'string' ? err.message : text.slice(0, 240);
}

function joinURL(base:string, path:string):string {
	return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** Native `fetch` throws if invoked as a method (`this.fetchImpl()`). */
function asFetch(impl:typeof fetch):typeof fetch {
	return (input, init) => impl(input, init);
}

function isContextOverflow(msg:string):boolean {
	return /context size has been exceeded|exceeds the (available )?context/i.test(msg);
}

const REASONING_OUT = 4096;
const OVERFLOW_OUT = 512;
/** `ModelSettings.answerRoom`'s default: a long Arc runs a few hundred tokens. */
const ANSWER_ROOM = 512;
/** Most tokens a reply asked not to reason, of a model that can, may reason anyway, before it is cut and handed back as a budget cut is. */
const REASONING_OFF_BUDGET = 32;
/** The sent budget that ends reasoning before it starts: a template that always opens reasoning itself takes 0 as no budget. */
const NO_REASONING = 1;
/** `ModelSettings.reasoningFloor`'s default: room for a short thought on what a tool answered. */
const DEFAULT_REASONING_FLOOR = 64;
/** What a reply stuck saying one thing over (`loops`) fails with. One stuck in its reasoning is asked again without reasoning. */
const LOOPING = / repeats itself in its (reasoning|answer)/;
/** What LM Studio answers when the model a request runs on is no longer loaded: dropped while it ran, or before. */
const MODEL_GONE = /model unloaded by|model is unloaded|no models loaded/i;

/** A request whose prompt leaves its reply too little of its slot's context: it would come back empty, so it is not sent. */
class PromptTooLongError extends Error {}

/** Room kept for a prompt over its count, which the model's ratio only gets close to: the body holds fields its replies' counts were learned without. */
const PROMPT_SLACK = 1.15;

/** A request body's prompt tokens by `tokens`. `response_format` is grammar the server compiles, not prompt. */
function promptTokens(body:{ [key:string]:unknown }, tokens:TokenRatio):number {
	const prompt = { ...body };
	delete prompt['response_format'];
	return tokens.of(prompt);
}

function shrinkForOverflow(body:{ [key:string]:unknown }):boolean {
	let changed = false;
	// The responses API takes `{ effort }` and rejects a bare option with a 400.
	if (isRecord(body.reasoning) && body.reasoning.effort !== REASONING_EFFORT.off) {
		body.reasoning = { effort: REASONING_EFFORT.off };
		changed = true;
	}
	else if (body['reasoning_effort'] !== undefined && body['reasoning_effort'] !== REASONING_EFFORT.off) {
		body['reasoning_effort'] = REASONING_EFFORT.off;
		changed = true;
	}
	if (body['enable_thinking'] === true) {
		body['enable_thinking'] = false;
		changed = true;
	}
	const kwargs = isRecord(body['chat_template_kwargs']) ? body['chat_template_kwargs'] : undefined;
	if (kwargs && (kwargs.enable_thinking === true || kwargs.reasoning_strength !== undefined)) {
		body['chat_template_kwargs'] = { ...kwargs, enable_thinking: false };
		delete (body['chat_template_kwargs'] as { [key:string]:unknown }).reasoning_strength;
		changed = true;
	}
	if (body['max_tokens'] !== OVERFLOW_OUT) {
		body['max_tokens'] = OVERFLOW_OUT;
		changed = true;
	}
	if ('max_output_tokens' in body && body['max_output_tokens'] !== OVERFLOW_OUT) {
		body['max_output_tokens'] = OVERFLOW_OUT;
		changed = true;
	}
	return changed;
}

/** A value of a request's `extra` as a form field: text as it is, anything else as JSON. */
function formValue(value:unknown):string {
	return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Times a chat that failed in a way that may pass is asked again; each waits {@link RETRY_WAIT_MS} longer than the last. */
const MAX_RETRIES = 3;
const RETRY_WAIT_MS = 350;

function shouldRetry(status:number, body:string):boolean {
	if (isVramError(body) || isContextOverflow(body)) {
		return false;
	}
	if (status >= 500) {
		return true;
	}
	if (status !== 400) {
		return false;
	}
	return /speculative|server_error|sub-batch|try again/i.test(body);
}

export function serverRoot(baseURL:string):string {
	return baseURL.replace(/\/+$/, '').replace(/\/v1$/i, '');
}

/** A reply the reasoning budget cut off: no answer yet, only the reasoning so far. */
function cutReasoningReply(got:Got):ChatResponse {
	return { reasoning: cleanReasoning(got.cutReasoning), toolCalls: [], truncated: true, generateMs: got.wallMs };
}

function asMs(value:unknown, unit:'ms' | 's' | 'ns'):number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
		return undefined;
	}
	if (unit === 's') {
		return value * 1000;
	}
	if (unit === 'ns') {
		return value / 1e6;
	}
	return value;
}

function cachedFromUsage(usage:{ [key:string]:unknown }):number | undefined {
	const details = isRecord(usage['input_tokens_details'])
		? usage['input_tokens_details']
		: isRecord(usage['prompt_tokens_details']) ? usage['prompt_tokens_details'] : {};
	return typeof details['cached_tokens'] === 'number' && Number.isFinite(details['cached_tokens'])
		? details['cached_tokens']
		: undefined;
}

/** Prompt-eval vs generate timings from local servers (LM Studio, llama.cpp, Ollama). */
export function parseChatTimings(json:{ [key:string]:unknown }):{
	cachedTokens:number | undefined;
	promptMs:number | undefined;
	generateMs:number | undefined;
	promptTokens:number | undefined;
	outputTokens:number | undefined;
} {
	const usage = isRecord(json.usage) ? json.usage : {};
	const stats = isRecord(json.stats) ? json.stats : {};
	const timings = isRecord(json.timings) ? json.timings : {};
	const promptMs = asMs(timings.prompt_ms, 'ms')
		?? asMs(stats.time_to_first_token_seconds, 's')
		?? asMs(stats.time_to_first_token, 's')
		?? asMs(stats.time_to_first_token_ms, 'ms')
		?? asMs(json.prompt_eval_duration, 'ns');
	let generateMs = asMs(timings.predicted_ms, 'ms')
		?? asMs(stats.generation_time, 's')
		?? asMs(stats.generation_time_ms, 'ms')
		?? asMs(json.eval_duration, 'ns');
	const totalMs = asMs(stats.total_time_ms, 'ms')
		?? asMs(stats.total_time, 's');
	if (generateMs === undefined && promptMs !== undefined && totalMs !== undefined) {
		generateMs = Math.max(0, totalMs - promptMs);
	}
	const count = [timings.predicted_n, usage.completion_tokens, usage.output_tokens].find((n) => typeof n === 'number' && n > 0);
	// Not `timings.prompt_n` or `prompt_eval_count`: they count only the tokens read after the cache.
	const prompt = [usage.prompt_tokens, usage.input_tokens].find((n) => typeof n === 'number' && n > 0);
	return {
		cachedTokens: cachedFromUsage(usage),
		promptMs,
		generateMs,
		promptTokens: prompt as number | undefined,
		outputTokens: count as number | undefined,
	};
}

function nowMs():number {
	return performance.now();
}

function mergeClientTimings(
	server:{ promptMs?:number; generateMs?:number },
	firstMs:number | undefined,
	wallMs:number,
):{ promptMs?:number; generateMs?:number } {
	let promptMs = server.promptMs;
	let generateMs = server.generateMs;
	if (promptMs === undefined && firstMs !== undefined) {
		const leftover = wallMs - firstMs;
		const buffered = leftover < 8 && wallMs > 200 && firstMs > 20;
		if (!buffered) {
			promptMs = firstMs;
			if (generateMs === undefined) {
				generateMs = Math.max(0, leftover);
			}
		}
	}
	else if (generateMs === undefined && promptMs !== undefined) {
		generateMs = Math.max(0, wallMs - promptMs);
	}
	return { promptMs, generateMs };
}

/** One SSE block's JSON event, typed by its `event:` line when the JSON has no `type`; undefined for `[DONE]` and junk. */
function parseSseData(block:string):{ [key:string]:unknown } | undefined {
	let eventName = '';
	const lines:string[] = [];
	for (const line of block.split(/\r?\n/)) {
		if (line.startsWith('event:')) {
			eventName = line.slice(6).trim();
		}
		else if (line.startsWith('data:')) {
			lines.push(line.slice(5).trimStart());
		}
	}
	try {
		const json:unknown = JSON.parse(lines.join('\n'));
		if (!isRecord(json)) {
			return undefined;
		}
		if (typeof json.type !== 'string' && eventName) {
			json.type = eventName;
		}
		return json;
	}
	catch {
		return undefined;
	}
}

/** The whole events in `buf`, and the unfinished rest. */
function takeSseBlocks(buf:string):{ events:{ [key:string]:unknown }[]; rest:string } {
	const parts = buf.split(/\r?\n\r?\n/);
	const rest = parts.pop() ?? '';
	return { events: compact(parts.map(parseSseData)), rest };
}

function streamErrorMessage(ev:{ [key:string]:unknown }):string | undefined {
	const type = typeof ev.type === 'string' ? ev.type : '';
	if (type !== 'error' && type !== 'response.failed') {
		return undefined;
	}
	const err = isRecord(ev.error)
		? ev.error
		: isRecord(ev.response) && isRecord(ev.response.error)
			? ev.response.error
			: undefined;
	if (err && typeof err.message === 'string' && err.message.trim()) {
		return err.message;
	}
	if (typeof ev.message === 'string' && ev.message.trim()) {
		return ev.message;
	}
	return type;
}

function parseJsonRecord(text:string, url:string, status:number):{ [key:string]:unknown } {
	let parsed:unknown;
	try {
		parsed = text ? JSON.parse(text) : {};
	}
	catch {
		throw new Error(`inference ${url} returned non-JSON (${status}): ${text.slice(0, 240)}`);
	}
	if (!isRecord(parsed)) {
		throw new Error(`inference ${url} returned a non-object`);
	}
	return parsed;
}

/** Fields a server may send beside the reply, in any event: what it counted and timed. */
const SIDECARS = ['usage', 'timings', 'stats'] as const;

/** An abort that fires once `url` has sent nothing for `ms`: each `hear` starts the wait again, and `stop` ends it. */
function silenceLimit(ms:number, url:string):{ signal:AbortSignal; hear:()=>void; stop:()=>void } {
	const ending = new AbortController();
	let timer:ReturnType<typeof setTimeout> | undefined;
	const stop = ():void => clearTimeout(timer);
	const hear = ():void => {
		stop();
		timer = setTimeout(() => ending.abort(new Error(`inference ${url} sent nothing for ${Math.round(ms / 1000)} s`)), ms);
	};
	hear();
	return { signal: ending.signal, hear, stop };
}

/**
 * Reads a reply whole, or as it streams in: each SSE event goes to `wire`'s fold, which says what it held. Stops a
 * reasoning past `reasoningBudget` before any answer, and hands the reasoning back instead. Fails a reply stuck repeating
 * itself, in its reasoning or its answer. `heard` is told each time a piece comes in.
 */
async function readInferenceResponse(
	res:Response,
	url:string,
	wire:Wire,
	t0:number,
	{ reasoningBudget, onDelta, heard }:{ reasoningBudget?:number; onDelta?:ChatRequest['onDelta']; heard?:()=>void },
):Promise<Got> {
	const reader = res.body?.getReader();
	if (!reader) {
		return { json: parseJsonRecord(await res.text(), url, res.status), wallMs: nowMs() - t0 };
	}
	const decoder = new TextDecoder();
	let answer = '';
	/** The thought or the answer ends in one short run said over and over, checked as each piece comes. */
	let looped = false;
	/** What came in one read and is not yet handed on: the pieces of one read go out together, read once by the caller. */
	const unsent = { content: '', reasoning: '' };
	const fold = wire.fold((content) => {
		answer += content;
		looped ||= loops(answer);
		unsent.content += content;
	});
	const showReasoning = reasoningStream((reasoning) => {
		unsent.reasoning += reasoning;
	});
	const handOn = ():void => {
		if (unsent.reasoning) {
			onDelta?.({ reasoning: unsent.reasoning });
		}
		if (unsent.content) {
			onDelta?.({ content: unsent.content });
		}
		unsent.content = '';
		unsent.reasoning = '';
	};
	const sidecars:{ [key:string]:unknown } = {};
	let buf = '';
	let mode:'unknown' | 'json' | 'sse' = 'unknown';
	let firstMs:number | undefined;
	let last:{ [key:string]:unknown } | undefined;
	let streamErr:string | undefined;
	/** Streamed thought pieces so far: a server sends one per token. */
	let reasoningTokens = 0;
	const take = (ev:{ [key:string]:unknown }):void => {
		last = ev;
		streamErr = streamErrorMessage(ev) ?? streamErr;
		for (const key of SIDECARS) {
			sidecars[key] = isRecord(ev[key]) ? ev[key] : sidecars[key];
		}
		const piece = fold.take(ev);
		firstMs ??= piece ? nowMs() - t0 : undefined;
		if (piece === 'reasoning') {
			reasoningTokens += 1;
			looped ||= loops(fold.reasoning);
			showReasoning(fold.reasoning);
		}
	};
	for (;;) {
		const { done, value } = await reader.read();
		heard?.();
		buf += value ? decoder.decode(value, { stream: !done }) : done ? decoder.decode() : '';
		if (mode === 'unknown') {
			const start = buf.trimStart();
			// A server that thinks long may open with comments (`: keepalive`) before its first event (xAI).
			if (start.startsWith('data:') || start.startsWith('event:') || start.startsWith(':')) {
				mode = 'sse';
			}
			else if (start.startsWith('{') || start.startsWith('[')) {
				mode = 'json';
			}
		}
		if (mode === 'sse') {
			const split = takeSseBlocks(done ? `${buf}\n\n` : buf);
			buf = split.rest;
			split.events.forEach(take);
			handOn();
			if (looped) {
				await reader.cancel().catch(() => undefined);
				throw new Error(`inference ${url} repeats itself in its ${fold.answering ? 'answer' : 'reasoning'}`);
			}
			// Still thinking past the budget: stop generating, and hand back the thought for an answer without one.
			if (reasoningBudget !== undefined && reasoningTokens > reasoningBudget && !fold.answering) {
				await reader.cancel().catch(() => undefined);
				return { json: {}, firstMs, wallMs: nowMs() - t0, cutReasoning: fold.reasoning };
			}
		}
		if (done) {
			break;
		}
	}
	const wallMs = nowMs() - t0;
	if (mode !== 'sse') {
		return { json: parseJsonRecord(buf, url, res.status), firstMs, wallMs };
	}
	if (streamErr) {
		throw new Error(`inference ${url} ${streamErr}`);
	}
	const json = fold.reply(last);
	if (!json) {
		const hint = typeof last?.type === 'string' ? ` (last event: ${last.type})` : '';
		throw new Error(`inference ${url} stream ended without a response${hint}`);
	}
	for (const key of SIDECARS) {
		json[key] ??= sidecars[key];
	}
	return { json, firstMs, wallMs };
}

function assistantFromResponse(res:ChatResponse):ChatMessage {
	return {
		role: 'assistant',
		content: res.content,
		toolCalls: res.toolCalls.length > 0 ? res.toolCalls : undefined,
	};
}

export class HttpProvider implements InferenceProvider {
	public readonly baseURL:string;
	public readonly rootURL:string;
	private readonly _apiKey:string | undefined;
	private readonly _fetchImpl:typeof fetch;
	private readonly _timeoutMs:number;
	private readonly _maxTokens:number | undefined;
	private readonly _loadOpts:HttpLoadConfig;
	private readonly _applyPromptTemplateFn:ApplyPromptTemplate | undefined;
	private readonly _budgetField:string | undefined;
	private readonly _budgetTurns:'all' | 'own';
	private readonly _grammarField:string | undefined;
	/** Models whose server turned a grammar down: they are sent none from then on. */
	private readonly _refusesGrammar = new Set<string>();
	/** The models LM Studio lists, as it last did. */
	private _catalog:ModelInfo[] = [];
	/** Models the host configured on this server: each loads with its own settings, and none unloads another. */
	private readonly _models = new Map<string, ModelSettings>();
	private readonly _threads = new Map<string, ThreadSnapshot[]>();
	/** The context each model's requests under way share. */
	private readonly _rooms = new Map<string, TokenRoom>();
	private _enableReasoning:boolean;
	private _reasoningEffort:ReasoningEffort | undefined;
	private _responses:boolean | undefined;
	/** LM Studio's own model management, when the server has it. */
	private readonly _loader:LMStudioLoader;
	private _jitFirst:Promise<ChatResponse> | undefined;
	private _jitModel = '';

	constructor(config:HttpProviderConfig = {}) {
		this.baseURL = (config.baseURL ?? defaultBaseURL()).replace(/\/+$/, '');
		this.rootURL = serverRoot(this.baseURL);
		this._apiKey = config.apiKey ?? envGet('ARC_DIRECTOR_API_KEY') ?? envGet('OPENAI_API_KEY');
		this._fetchImpl = asFetch(config.fetch ?? fetch);
		this._timeoutMs = config.timeoutMs ?? 180_000;
		this._maxTokens = config.maxTokens;
		this._enableReasoning = config.enableReasoning ?? false;
		this._reasoningEffort = config.reasoningEffort;
		this._loadOpts = config.load ?? {};
		this._applyPromptTemplateFn = config.applyPromptTemplate;
		this._budgetField = config.budgetField;
		this._budgetTurns = config.budgetTurns ?? 'all';
		this._grammarField = config.grammarField;
		this._loader = new LMStudioLoader({
			url: (path) => joinURL(this.rootURL, path),
			fetch: this._fetchImpl,
			timeoutMs: this._timeoutMs,
			headers: () => this.headers(),
			post: (url, body) => this.post(url, body),
			loadOf: (model) => this.loadOf(model),
			configured: () => [...this._models.keys()],
			catalog: (models) => this.rememberCatalog(models),
		});
	}

	/**
	 * Run `model` with `settings` from now on, and keep it loaded beside the other configured models. The next
	 * request reloads it if a loaded copy no longer fits.
	 */
	public configureModel(model:string, settings:ModelSettings):void {
		this._models.set(model, { ...settings });
	}

	/** What `model` is loaded with, when that is known. */
	public loadedAs(model:string):LoadedAs | undefined {
		const context = this._loader.contextOf(model);
		return context && { slots: context.slots, slotContext: context.slot };
	}

	/** Loads `model` now as configured, where the server loads models itself; elsewhere its first request does. */
	public async loadModel(model:string):Promise<void> {
		await this._loader.ensureReady(model);
	}

	/**
	 * Whether `model`'s answers are held to a grammar here: this server takes one, has not turned one down for it, and
	 * the model does not reason as it is set (nor reasons whatever it is told), or its reasoning can be let through ahead
	 * of the answer ({@link reasoningGrammar}).
	 */
	public takesGrammar(model:string):boolean {
		if (!this._grammarField || this._refusesGrammar.has(model)) {
			return false;
		}
		return this.grammarRoot(model, (this.settingsOf(model).enableReasoning ?? this._enableReasoning) || !this.canStopReasoning(model)) !== undefined;
	}

	/** `model` is no longer configured: it runs with the provider's config, and loading another may unload it. */
	public forgetModel(model:string):void {
		this._models.delete(model);
	}

	public chat(asked:ChatRequest):Promise<ChatResponse> {
		// Once part of the answer has reached the caller, the turn is not asked again from the start.
		let isAnswering = false;
		const { onDelta } = asked;
		const req:ChatRequest = onDelta ? { ...asked, onDelta: (delta) => { isAnswering ||= !!delta.content; onDelta(delta); } } : asked;
		const send = (ask:ChatRequest):Promise<ChatResponse> => (this._loader.present ? this.dispatchChat(ask) : this.chatJit(ask));
		return this.whileLoaded(req.model, () => !isAnswering, () => send(req).catch((err:unknown) => {
			// Stuck repeating its reasoning, or no room to reason: that turn failed, and is asked once more without reasoning.
			// One stuck in its answer has already handed the caller that much of it, so it fails.
			const canRetryWithoutReasoning = err instanceof PromptTooLongError ? this.reasoningOn(req) : err instanceof Error && LOOPING.exec(err.message)?.[1] === 'reasoning';
			if (!canRetryWithoutReasoning) {
				throw err;
			}
			return send({ ...req, enableReasoning: false });
		}));
	}

	public embed(texts:string[], model?:string):Promise<number[][]> {
		if (!model) {
			return Promise.reject(new Error('embed: no model id (refusing to load a second embedding model)'));
		}
		return this.whileLoaded(model, () => true, () => this.embedReady(texts, model));
	}

	/**
	 * OpenAI's transcription API (`/audio/transcriptions`): the clip as a 16 kHz WAV, its vocabulary as the `prompt` (words
	 * joined by commas), and `extra` last, each field a form field of its own (a list as repeated `name[]`, an object as
	 * JSON). The text back, and every other field of the reply as the transcript's `extra`.
	 */
	public async transcribe(req:TranscribeRequest):Promise<Transcript> {
		const form = new FormData();
		form.append('file', new Blob([toWav(req.audio)], { type: 'audio/wav' }), 'speech.wav');
		const fields = { model: req.model, ...defined({ language: req.language, prompt: req.vocabulary?.join(', ') || undefined }), ...req.extra };
		for (const [name, value] of Object.entries(fields)) {
			if (Array.isArray(value)) {
				value.forEach((each) => form.append(`${name}[]`, formValue(each)));
			}
			else if (value !== undefined) {
				form.append(name, formValue(value));
			}
		}
		const { text, ...extra } = parseJsonRecord(await (await this.postAudio('audio/transcriptions', form, req.signal)).text(), 'audio/transcriptions', 200);
		if (typeof text !== 'string') {
			throw new Error('transcription: no text in the reply');
		}
		return { text: text.trim(), ...Object.keys(extra).length > 0 ? { extra } : {} };
	}

	/** OpenAI's speech API (`/audio/speech`), with `extra` last, so it wins: a WAV back, at the model's own rate. */
	public async speak(req:SpeakRequest):Promise<SpeechAudio> {
		const body = JSON.stringify({
			model: req.model,
			input: req.text,
			response_format: 'wav',
			...defined({ voice: req.voice, speed: req.speed, lang: req.language, instructions: req.instructions }),
			...req.extra,
		});
		const bytes = await (await this.postAudio('audio/speech', body, req.signal)).arrayBuffer();
		try {
			return fromWav(bytes);
		}
		catch (err:unknown) {
			throw new Error(`speech: ${err instanceof Error ? err.message : String(err)}; the library reads only WAV, so leave response_format to it`);
		}
	}

	/**
	 * Posts `body` (JSON text, or a form, which sets its own content type) to `path`; rejects unless the server says ok,
	 * with a {@link RefusedRequestError} where it turned the request down as wrong.
	 */
	private async postAudio(path:string, body:string | FormData, signal?:AbortSignal):Promise<Response> {
		const url = joinURL(this.baseURL, path);
		const { 'content-type': json, ...headers } = this.headers();
		const timeout = AbortSignal.timeout(this._timeoutMs);
		const res = await this._fetchImpl(url, {
			method: 'POST',
			headers: typeof body === 'string' ? { ...headers, 'content-type': json } : headers,
			body,
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		});
		if (!res.ok) {
			const message = `inference ${url} ${res.status}: ${errorText(await res.text())}`;
			throw RefusedRequestError.isRefusal(res.status) ? new RefusedRequestError(message, res.status) : new Error(message);
		}
		return res;
	}

	/**
	 * `run` on `model` loaded as configured. A model the server dropped meanwhile (unloaded by hand or by another program)
	 * is loaded again as configured, and `run` is tried once more when `canRetry` says so.
	 */
	private async whileLoaded<T>(model:string, canRetry:()=>boolean, run:()=>Promise<T>):Promise<T> {
		await this._loader.ensureReady(model);
		this._loader.hold(model);
		try {
			return await run().catch(async (err:unknown) => {
				if (!(err instanceof Error && MODEL_GONE.test(err.message)) || !canRetry()) {
					throw err;
				}
				await this._loader.reload(model);
				return run();
			});
		}
		finally {
			this._loader.release(model);
		}
	}

	private async embedReady(texts:string[], name:string):Promise<number[][]> {
		const json = await this.post(joinURL(this.baseURL, 'embeddings'), {
			model: name,
			input: texts,
		});
		// LM Studio answers with another embedding model it has loaded when it cannot load the one asked for.
		const by = typeof json.model === 'string' ? json.model.toLowerCase() : '';
		if (this._loader.present && by && !by.includes(name.toLowerCase()) && !name.toLowerCase().includes(by)) {
			throw new Error(`embed: asked ${name}, answered by ${json.model as string}`);
		}
		const data = Array.isArray(json.data) ? json.data : [];
		const rows:Array<{ index:number; vec:number[] }> = [];
		for (const item of data) {
			if (!isRecord(item) || !Array.isArray(item.embedding)) {
				continue;
			}
			const vec = item.embedding.map((n) => Number(n));
			const index = typeof item.index === 'number' ? item.index : rows.length;
			rows.push({ index, vec });
		}
		rows.sort((a, b) => a.index - b.index);
		if (rows.length !== texts.length) {
			throw new Error(`embed expected ${texts.length} vectors, got ${rows.length}`);
		}
		return rows.map((r) => r.vec);
	}

	/** The request's sampling as body fields: `top_k` only when set, since not every server takes it. */
	private samplingBody(req:ChatRequest):{ [key:string]:number } {
		const { temperature, topP, topK } = samplingOf(this.settingsOf(req.model).sampling, req.sampling);
		return {
			...temperature === undefined ? {} : { temperature },
			...topP === undefined ? {} : { top_p: topP },
			...topK === undefined ? {} : { top_k: topK },
		};
	}

	private settingsOf(model:string):ModelSettings {
		for (const [id, settings] of this._models) {
			if (modelIDsMatch(id, model)) {
				return settings;
			}
		}
		return {};
	}

	/**
	 * The load config for `model`: the provider's, with that model's context length and as many slots as it thinks at
	 * once, each only when set and only as the model supports it ({@link withoutUnsupported}). With fewer slots than its
	 * thoughts, a copy loaded earlier (by hand, or by another setup) would queue them, so it is loaded again.
	 */
	private loadOf(model:string):HttpLoadConfig {
		const settings = this.settingsOf(model);
		return withoutUnsupported({
			...this._loadOpts,
			...settings.load,
			parallel: settings.maxParallel ?? this._loadOpts.parallel,
			contextLength: settings.contextLength ?? this._loadOpts.contextLength,
		}, findModel(this._catalog, model));
	}

	/**
	 * Whether `req` reasons: as asked, else as its model or this provider says, and only while its thought allows it some.
	 * A request held to a grammar on a model that takes one only while it does not reason answers without reasoning, so
	 * its answer is still held.
	 */
	private reasoningOn(req:ChatRequest):boolean {
		const asked = (req.enableReasoning ?? this.settingsOf(req.model).enableReasoning ?? this._enableReasoning) && this.reasoningAllowance(req) !== 0;
		return asked && !(req.grammar && this.takesGrammar(req.model) && this.grammarRoot(req.model, true) === undefined);
	}

	/**
	 * Most tokens `req` may reason: its own budget, else on its model's (`ModelSettings.reasoningBudget`) what its thought has
	 * left, or half what the thought's last reasoning request was allowed when that is more, and never under the floor;
	 * undefined with no budget.
	 */
	private reasoningAllowance(req:ChatRequest):number | undefined {
		if (req.reasoningBudget !== undefined) {
			return Math.max(0, req.reasoningBudget);
		}
		const { reasoningBudget: budget, reasoningFloor: floor = DEFAULT_REASONING_FLOOR } = this.settingsOf(req.model);
		return budget === undefined ? undefined : Math.max(budget - (req.reasoningSpent ?? 0), Math.floor((req.lastReasoningAllowance ?? 0) / 2), Math.min(floor, budget));
	}

	/**
	 * Most tokens `req` may think before it is cut: its allowance, or a little when off. A model that cannot turn its
	 * reasoning off reasons before it answers even then, so it gets its whole budget.
	 */
	private reasoningBudget(req:ChatRequest):number | undefined {
		if (this.reasoningOn(req)) {
			return this._budgetField && this._budgetTurns === 'all' ? undefined : this.reasoningAllowance(req);
		}
		return this.canStopReasoning(req.model) ? REASONING_OFF_BUDGET : this.settingsOf(req.model).reasoningBudget;
	}

	/**
	 * How many tokens `req` reasons before it is told to wrap up: its own `reasoningWrapUpAt`, or on its model's budget the
	 * model's, less what its thought already spent. Undefined when it does not reason, or when its allowance ends first.
	 */
	private wrapUpAt(req:ChatRequest):number | undefined {
		const isOwn = req.reasoningBudget !== undefined;
		const at = req.reasoningWrapUpAt ?? (isOwn ? undefined : this.settingsOf(req.model).reasoningWrapUpAt);
		const left = at === undefined ? undefined : at - (isOwn ? 0 : req.reasoningSpent ?? 0);
		const allowance = this.reasoningAllowance(req);
		return left !== undefined && left > 0 && allowance !== undefined && left < allowance && this.reasoningOn(req) ? left : undefined;
	}

	/** Whether `model` can turn its reasoning off, as far as its server says. */
	private canStopReasoning(model:string):boolean {
		return findModel(this._catalog, model)?.reasoning?.allowed.includes('off') ?? true;
	}

	/**
	 * The grammar `req` is sent in `grammarField`: its own rules after a `root` that leads to their `reply`, through the
	 * model's reasoning block where it reasons (or cannot stop). None where this server takes none, turned one down for
	 * the model, or its reasoning cannot be written in one: the answer is then free.
	 */
	private sentGrammar(req:ChatRequest):string | undefined {
		if (!req.grammar || !this._grammarField || this._refusesGrammar.has(req.model)) {
			return undefined;
		}
		const root = this.grammarRoot(req.model, this.reasoningOn(req) || !this.canStopReasoning(req.model));
		return root === undefined ? undefined : `${root}\n${req.grammar}`;
	}

	/**
	 * The `root` rule of a grammar for `model`: the reply, after its reasoning block where it reasons and is known to
	 * reason in tags ({@link reasonsInTags}); undefined where those tags are no one token each, so no rule can hold them.
	 * A model not known to reason is sent no reasoning block, which would name tokens its vocabulary may not have.
	 */
	private grammarRoot(model:string, reasons:boolean):string | undefined {
		if (!reasons || !(reasonsInTags(model) || findModel(this._catalog, model)?.reasoning?.allowed.some((option) => option !== 'off'))) {
			return 'root ::= reply';
		}
		const block = reasoningGrammar(model);
		return block === undefined ? undefined : `root ::= ${block} reply`;
	}

	/** The reasoning budget `req` is sent in `budgetField`, for the server to end its reasoning at. */
	private sentBudget(req:ChatRequest):number | undefined {
		if (!this._budgetField) {
			return undefined;
		}
		if (this._budgetTurns === 'all') {
			return this.reasoningAllowance(req);
		}
		return this.reasoningOn(req) ? req.reasoningBudget : this.canStopReasoning(req.model) ? undefined : NO_REASONING;
	}

	private async reasoningOffPrefill(model:string, reasoningOn:boolean):Promise<string | undefined> {
		if (reasoningOn) {
			return undefined;
		}
		if (!isReasoningModel(model) && !reasoningOffMode(model) && !alwaysReasons(model)) {
			return undefined;
		}
		if (this._applyPromptTemplateFn) {
			const derived = await resolveAssistantPrefill(this._applyPromptTemplateFn, model);
			if (derived) {
				return derived;
			}
		}
		return reasoningTagsOf(model).reasoning('');
	}

	private async prepareMessages(req:ChatRequest):Promise<ChatMessage[]> {
		const reasoningOn = this.reasoningOn(req);
		const reasoningModel = isReasoningModel(req.model);
		let messages = req.messages;
		// llama.cpp feeds a trailing assistant message to the grammar, a JSON schema's or a GBNF one sent as it is.
		// A reasoning-tag or Harmony prefill starts with `<`, which neither accepts.
		const isSchemaHeld = req.responseFormat !== undefined || this.sentGrammar(req) !== undefined;
		if (reasoningOn && reasoningModel) {
			return messages;
		}
		const off = reasoningOffMode(req.model);
		if (off === ReasoningOff.NoThink) {
			messages = withoutReasoning(messages);
		}
		if (isSchemaHeld) {
			return messages;
		}
		const prefill = await this.reasoningOffPrefill(req.model, reasoningOn);
		if (prefill) {
			messages = withAssistantPrefill(messages, prefill);
		}
		return messages;
	}

	/**
	 * A reply over `wire`, and the whole reply's JSON for its id. `extra` adds fields to the request; `held` is what the
	 * server already holds of the thread, read before `messages` but not sent again.
	 */
	private async chatVia(
		wire:Wire,
		req:ChatRequest,
		messages:ChatMessage[],
		extra:{ [key:string]:unknown } = {},
		held:ChatMessage[] = [],
	):Promise<{ res:ChatResponse; json:{ [key:string]:unknown } }> {
		const body:{ [key:string]:unknown } = { model: req.model, ...wire.body(req, messages, this.wireAsk(req)), ...extra, ...this.samplingBody(req) };
		const allowance = this.reasoningAllowance(req);
		const sent = this.sentBudget(req);
		if (this._budgetField && sent !== undefined) {
			body[this._budgetField] = sent;
		}
		const tokens = req.tokens ?? new TokenRatio();
		const prompt = promptTokens(body, tokens) + (held.length > 0 ? promptTokens({ held }, tokens) : 0);
		const { cap, least } = this.outputCap(req, prompt);
		// Added once the prompt is counted: a grammar is no prompt.
		const grammar = this.sentGrammar(req);
		if (this._grammarField && grammar !== undefined) {
			body[this._grammarField] = grammar;
		}
		if (cap !== undefined) {
			body[wire.capField] = cap;
		}
		const whole = this._loader.contextOf(req.model)?.whole;
		const wrapUpAt = this.wrapUpAt(req);
		const got = whole === undefined ? await this.postChat(wire, body, req, wrapUpAt)
			: await this.roomOf(req.model).run(whole, Math.ceil(prompt * PROMPT_SLACK) + least, () => this.postChat(wire, body, req, wrapUpAt), req.signal);
		const noted = { ...this.reasoningOn(req) && allowance !== undefined ? { reasoningAllowance: allowance } : {}, ...got.grammarRefused !== undefined ? { grammarRefused: got.grammarRefused } : {} };
		// Stopped at its wrap-up point: ask once more, with its thought so far and the wrap-up line, for the rest of its budget.
		if (got.cutReasoning !== undefined && wrapUpAt !== undefined && allowance !== undefined) {
			const thought = cleanReasoning(got.cutReasoning);
			const rest = { ...req, reasoningBudget: allowance - wrapUpAt, reasoningWrapUpAt: undefined, reasoningSpent: undefined };
			const then = await this.chatVia(wire, rest, [...messages, { role: 'assistant', content: thought }, { role: 'user', content: req.reasoningWrapUpLine ?? DEFAULT_WRAP_UP_LINE }], extra, held);
			return { res: { ...then.res, reasoning: [thought, then.res.reasoning].filter(Boolean).join('\n'), ...noted }, json: then.json };
		}
		if (got.cutReasoning !== undefined) {
			return { res: { ...cutReasoningReply(got), ...noted }, json: got.json };
		}
		const timings = parseChatTimings(got.json);
		return { res: { ...wire.parse(got.json), ...timings, ...mergeClientTimings(timings, got.firstMs, got.wallMs), ...noted }, json: got.json };
	}

	/** Over the responses API, continuing the request's thread from the stored reply it best extends. */
	private async chatResponses(req:ChatRequest, messages:ChatMessage[]):Promise<ChatResponse> {
		const key = req.thread?.trim() || '';
		const stored = key ? (this._threads.get(key) ?? []) : [];
		const hit = key ? pickBestThread(stored, messages) : undefined;
		const suffix = hit ? messages.slice(hit.prefixLen) : messages;
		const { res, json } = await this.chatVia(responsesWire, req, suffix, hit ? { previous_response_id: hit.id } : {}, messages.slice(0, hit?.prefixLen ?? 0));
		this._responses = true;
		const id = json.id ?? json['response_id'];
		if (key && typeof id === 'string') {
			this._threads.set(key, rememberThread(stored, { id, messages: [...messages, assistantFromResponse(res)] }));
		}
		return res;
	}

	/** What `req` runs with: the reasoning option its model takes, and a `/no_think` model's template switch. */
	private wireAsk(req:ChatRequest):WireAsk {
		const reasoningOn = this.reasoningOn(req);
		const prefer = reasoningOn ? this.settingsOf(req.model).reasoningEffort ?? this._reasoningEffort : undefined;
		const noThink = reasoningOffMode(req.model) === ReasoningOff.NoThink;
		return {
			reasoning: pickReasoningOption(findModel(this._catalog, req.model)?.reasoning?.allowed, reasoningOn, prefer),
			templateReasoning: !noThink ? undefined : reasoningOn ? (isReasoningModel(req.model) || undefined) : false,
		};
	}

	/**
	 * The most tokens the reply may run, within what its prompt leaves of the context (undefined leaves it to the server),
	 * and the `least` it must have room for. Reasoning on a budget gets its allowance and room to answer: the stream is
	 * cut at the allowance, but the server goes on generating until it hits this, and a stalled page reads the whole
	 * backlog before it can cut. The slots share the context, so a reply may fill what its own prompt leaves of it. It
	 * throws when that lacks its allowance and room to answer (or the reply's own cap, when smaller).
	 */
	private outputCap(req:ChatRequest, prompt:number):{ cap?:number; least:number } {
		const reasoning = this.reasoningOn(req);
		const allowance = reasoning ? this.reasoningAllowance(req) : undefined;
		const answer = this.settingsOf(req.model).answerRoom ?? ANSWER_ROOM;
		let want = req.maxTokens ?? this._maxTokens ?? (reasoning ? REASONING_OUT : undefined);
		if (allowance !== undefined) {
			want = Math.min(want ?? REASONING_OUT, allowance + answer);
		}
		const context = this._loader.contextOf(req.model);
		const cap = want ?? REASONING_OUT;
		const least = Math.min(cap, (allowance ?? 0) + answer);
		if (context === undefined) {
			return { cap: want, least };
		}
		const room = context.whole - prompt - 32;
		if (room < least) {
			throw new PromptTooLongError(`prompt too long: ≈${prompt} of the ${context.whole} tokens ${req.model} is loaded with, leaving under ${least} to ${allowance === undefined ? '' : 'think and '}answer in: raise contextLength`);
		}
		return { cap: Math.min(cap, room), least };
	}

	private roomOf(model:string):TokenRoom {
		const room = this._rooms.get(model) ?? new TokenRoom();
		this._rooms.set(model, room);
		return room;
	}

	/** A mixture of experts stays one once its loaded copy has gone, and no longer says so. */
	private rememberCatalog(models:unknown[]):void {
		const known = new Set(this._catalog.filter((m) => m.isMixtureOfExperts).map((m) => m.id));
		this._catalog = asModelList({ models }).map((m) => (known.has(m.id) ? { ...m, isMixtureOfExperts: true } : m));
	}

	private async dispatchChat(req:ChatRequest):Promise<ChatResponse> {
		const messages = await this.prepareMessages(req);
		// LM Studio's responses API ignores `text.format`, so a schema or grammar the answer must follow goes to chat
		// completions, as does a thought the server ends.
		const ended = this._budgetTurns === 'own' && this.sentBudget(req) !== undefined;
		if (!req.responseFormat && this.sentGrammar(req) === undefined && !ended && (this._responses === true || (this._responses !== false && this._loader.present))) {
			try {
				return await this.chatResponses(req, messages);
			}
			catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				// A reply stuck repeating itself came from the endpoint, and a prompt too long is too long on either. A server
				// without it is not asked again; one with it falls back for a reply it lost.
				if (LOOPING.test(msg) || err instanceof PromptTooLongError) {
					throw err;
				}
				if (this._responses !== true || / 404:| 405:/.test(msg)) {
					this._responses = false;
				}
				else if (!/stream ended without a response/.test(msg)) {
					throw err;
				}
			}
		}
		return (await this.chatVia(chatWire, req, messages)).res;
	}

	/**
	 * LM Studio JIT-loads one instance per in-flight request when nothing is in VRAM.
	 * Hold the second wave until the first completion has started an instance.
	 */
	private async chatJit(req:ChatRequest):Promise<ChatResponse> {
		if (this._jitModel !== req.model) {
			this._jitFirst = undefined;
			this._jitModel = req.model;
		}
		if (this._loader.hasReusable(req.model)) {
			return this.dispatchChat(req);
		}
		if (!this._jitFirst) {
			this._jitFirst = this.dispatchChat(req).then((res) => {
				this._loader.loadedByRequest(req.model);
				return res;
			}, (err:unknown) => {
				this._jitFirst = undefined;
				throw err;
			});
			return this._jitFirst;
		}
		await this._jitFirst;
		return this.dispatchChat(req);
	}

	private headers():{ [header:string]:string } {
		const headers:{ [header:string]:string } = {
			'content-type': 'application/json',
		};
		if (this._apiKey) {
			headers.authorization = `Bearer ${this._apiKey}`;
		}
		return headers;
	}

	/**
	 * Posts `req` over `wire`. Its reasoning is stopped at `stopAt` tokens when given, else at its budget. A server that
	 * turns down part of it (a stream, a grammar, an effort) is asked again at once without that part; a failure that may
	 * pass is asked again up to {@link MAX_RETRIES} times, each after a longer wait.
	 */
	private async postChat(wire:Wire, body:{ [key:string]:unknown }, req:ChatRequest, stopAt?:number):Promise<Got> {
		const url = joinURL(this.baseURL, wire.path);
		let lastErr:Error | undefined;
		const reasoningBudget = stopAt ?? this.reasoningBudget(req);
		// Streamed logprobs come in pieces; a scored answer is one token anyway.
		let stream = !req.topLogprobs;
		let grammarRefused:string | undefined;
		let retries = 0;
		let waited = 0;
		/** Counts one more retry, where one is left. */
		const retry = ():boolean => {
			if (retries >= MAX_RETRIES) {
				return false;
			}
			retries += 1;
			return true;
		};
		for (;;) {
			if (req.signal?.aborted) {
				throw req.signal.reason instanceof Error ? req.signal.reason : new Error('aborted');
			}
			if (retries > waited) {
				waited = retries;
				await sleep(RETRY_WAIT_MS * retries);
			}
			const payload:{ [key:string]:unknown } = { ...body, stream, ...stream ? wire.streamFields : {} };
			req.onRequest?.({ body: payload, path: url });
			const t0 = nowMs();
			// The caller's cancel and the silence both end it: a thought that never answers would hold its mind forever,
			// and one still streaming in is answering however long it takes.
			const silence = silenceLimit(this._timeoutMs, url);
			const res = await this._fetchImpl(url, {
				method: 'POST',
				headers: this.headers(),
				body: JSON.stringify(payload),
				signal: req.signal ? AbortSignal.any([req.signal, silence.signal]) : silence.signal,
			}).catch((err:unknown) => {
				silence.stop();
				throw err;
			});
			if (!res.ok) {
				const text = await res.text().finally(silence.stop);
				const msg = errorText(text);
				lastErr = new Error(`inference ${url} ${res.status}: ${msg}`);
				if (stream && (res.status === 400 || res.status === 415) && /stream/i.test(`${msg} ${text}`)) {
					stream = false;
					continue;
				}
				if (isContextOverflow(`${msg} ${text}`) && shrinkForOverflow(body) && retry()) {
					continue;
				}
				// A server that cannot read a grammar (a build without token rules, a reasoning tag that is no one token in this
				// vocabulary) says so: it is asked again without one, and the model is sent none from then on.
				if (res.status === 400 && /grammar/i.test(msg) && this._grammarField && this._grammarField in body) {
					delete body[this._grammarField];
					this._refusesGrammar.add(req.model);
					grammarRefused = msg;
					continue;
				}
				// Every turn names its effort, so a server or model that takes none says so: it is asked again without one.
				if (res.status === 400 && /reasoning/i.test(msg) && ('reasoning' in body || 'reasoning_effort' in body)) {
					delete body.reasoning;
					delete body['reasoning_effort'];
					continue;
				}
				if (shouldRetry(res.status, text) && retry()) {
					continue;
				}
				throw lastErr;
			}
			try {
				const got = await readInferenceResponse(res, url, wire, t0, { reasoningBudget, onDelta: req.onDelta, heard: silence.hear });
				return grammarRefused === undefined ? got : { ...got, grammarRefused };
			}
			catch (err) {
				lastErr = err instanceof Error ? err : new Error(String(err));
				if (req.signal?.aborted) {
					throw lastErr;
				}
				if (isContextOverflow(lastErr.message) && shrinkForOverflow(body) && retry()) {
					continue;
				}
				if (stream && /stream ended without a response/.test(lastErr.message)) {
					stream = false;
					continue;
				}
				throw lastErr;
			}
			finally {
				silence.stop();
			}
		}
	}

	private async post(url:string, body:{ [key:string]:unknown }):Promise<{ [key:string]:unknown }> {
		let lastErr:Error | undefined;
		for (let attempt = 0; attempt < 4; attempt++) {
			if (attempt > 0) {
				await sleep(350 * attempt);
			}
			const res = await this._fetchImpl(url, {
				method: 'POST',
				headers: this.headers(),
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(this._timeoutMs),
			});
			const text = await res.text();
			if (!res.ok) {
				lastErr = new Error(`inference ${url} ${res.status}: ${errorText(text)}`);
				if (!url.includes('/models/load') && shouldRetry(res.status, text) && attempt < 3) {
					continue;
				}
				throw lastErr;
			}
			return parseJsonRecord(text, url, res.status);
		}
		throw lastErr ?? new Error(`inference ${url} failed`);
	}
}
