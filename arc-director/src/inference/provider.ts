import type { JsonSchema } from '../json.js';
import type { ModelSettings } from './http.js';
import type { SpeechAudio } from './speech-audio.js';
import type { SystemOne } from './system-one.js';
import type { TokenRatio } from './TokenRatio.js';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatTextPart {
	type:'text';
	text:string;
}

export interface ChatImagePart {
	type:'image_url';
	image_url:{ url:string };
}

export type ChatContentPart = ChatTextPart | ChatImagePart;

export type ChatContent = string | ChatContentPart[];

export interface ChatMessage {
	role:ChatRole;
	content?:ChatContent;
	name?:string;
	toolCallID?:string;
	toolCalls?:ToolCall[];
}

export function chatContentText(content:ChatContent | undefined):string {
	if (typeof content === 'string') {
		return content;
	}
	if (!Array.isArray(content)) {
		return '';
	}
	return content
		.filter((p):p is ChatTextPart => p.type === 'text')
		.map((p) => p.text)
		.join('');
}

export interface ToolCall {
	id:string;
	name:string;
	arguments:string;
}

export interface ToolDef {
	name:string;
	description:string;
	parameters:JsonSchema;
}

export interface JsonSchemaResponseFormat {
	name:string;
	schema:JsonSchema;
	strict?:boolean;
}

/** `required`: the reply must be a tool call. */
export type ToolChoice = 'auto' | 'none' | 'required';

/** How a model picks each token. Unset fields are left to the server. */
export interface Sampling {
	temperature?:number;
	topP?:number;
	/** Not every server takes it; it is only sent when set. */
	topK?:number;
}

/**
 * What a model samples with unless its spec says otherwise: settings every OpenAI-style server takes, and that keep
 * a reasoning model from repeating itself, as greedy decoding does.
 */
export const DEFAULT_SAMPLING:Sampling = { temperature: 1, topP: 0.95 };

/** `model`'s sampling for one request: the default, then the model's own, then the request's. */
export function samplingOf(model:Sampling | undefined, req:Sampling | undefined):Sampling {
	return { ...DEFAULT_SAMPLING, ...model, ...req };
}

/** Reasoning's length in tokens, roughly: 1.3 a word. */
export function reasoningTokens(reasoning:string | undefined):number {
	return Math.ceil((reasoning?.match(/\S+/g)?.length ?? 0) * 1.3);
}

/** The line a model is told when it must wrap up its reasoning (`ChatRequest.reasoningWrapUpAt`). */
export const DEFAULT_WRAP_UP_LINE = 'Time is up: finish your thought in a few words, then answer.';

export interface ChatRequest {
	model:string;
	messages:ChatMessage[];
	tools?:ToolDef[];
	/** Keep `tools` listed with `none` on arc turns so the KV prefix stays identical. */
	toolChoice?:ToolChoice;
	responseFormat?:JsonSchemaResponseFormat;
	/**
	 * GBNF rules the answer must follow, from their rule `reply` (`replyGrammar`); reasoning is no part of the answer. A
	 * provider whose model takes none ({@link InferenceProvider.takesGrammar}) leaves it out, and the answer is free.
	 */
	grammar?:string;
	/** Overrides the model's sampling for this request, as a classifier does with `{ temperature: 0 }`. */
	sampling?:Sampling;
	maxTokens?:number;
	/**
	 * Whether this turn reasons first, whatever the model or provider setting: models sharing one server id can differ.
	 * Omit to follow the model's setting, else the provider's.
	 */
	enableReasoning?:boolean;
	/**
	 * Most tokens this turn may reason, whatever its thought has left of the model's budget (`ModelSettings.reasoningBudget`).
	 * 0 or less turns its reasoning off.
	 */
	reasoningBudget?:number;
	/**
	 * How many tokens it reasons before it is told to wrap up ({@link reasoningWrapUpLine}); it may then reason on up to its
	 * budget. Default: its model's (`ModelSettings.reasoningWrapUpAt`) on the model's budget; none on a budget of its own.
	 */
	reasoningWrapUpAt?:number;
	/** The line it is told when it must wrap up its reasoning. Default {@link DEFAULT_WRAP_UP_LINE}. */
	reasoningWrapUpLine?:string;
	/**
	 * Tokens of reasoning the earlier requests of this one's thought spent: they share one reasoning budget, so this one gets
	 * what is left, or half of {@link lastReasoningAllowance} when that is more, and never under the model's `reasoningFloor`. A
	 * thought's lease on its model (`ModelRun`) counts it.
	 */
	reasoningSpent?:number;
	/** What the last request of this thought that reasoned was allowed to reason ({@link ChatResponse.reasoningAllowance}). */
	lastReasoningAllowance?:number;
	/** Ask for the first answer token's top `topLogprobs` candidates: {@link ChatResponse.logprobs}. */
	topLogprobs?:number;
	/** How many characters a token holds for this model: sizes the prompt where a server does not count it. */
	tokens?:TokenRatio;
	/** Mind id (or similar) so the HTTP layer can pick a cached response thread. */
	thread?:string;
	/** Abort in-flight chat. */
	signal?:AbortSignal;
	/** Each piece of the reply as it arrives, when the server streams. {@link ChatResponse} still holds it whole. */
	onDelta?:(delta:ChatDelta)=>void;
	/** The body as it is sent and where, when the server sends one: what a log shows. */
	onRequest?:(sent:{ body:{ [key:string]:unknown }; path:string })=>void;
}

/** A piece of a reply still being written: its answer, or its reasoning. */
export interface ChatDelta { content?:string; reasoning?:string }

export interface ChatResponse {
	content?:string;
	toolCalls:ToolCall[];
	/** Prompt tokens served from a server-side cache, when the server reports them. */
	cachedTokens?:number;
	/** Prompt / KV load (time to first token, prompt_ms, …) in milliseconds. */
	promptMs?:number;
	/** Token generation time in milliseconds. */
	generateMs?:number;
	/** Tokens of the whole prompt, those served from a cache too, when the server reports them. */
	promptTokens?:number;
	/** Tokens generated, reasoning included, when the server reports them. */
	outputTokens?:number;
	/** Chain-of-thought text when the server splits it from `content`. */
	reasoning?:string;
	/** The reply stopped at the output-token cap, so `content` is cut off. */
	truncated?:boolean;
	/** Most tokens this reply was allowed to reason, when it reasoned on a budget. */
	reasoningAllowance?:number;
	/** With `topLogprobs`: the first answer token's candidates, each token (trimmed) to its log probability. */
	logprobs?:{ [key:string]:number };
	/** Why the server turned down the request's grammar, in its words: this reply is free, and the model is sent none from then on. */
	grammarRefused?:string;
}

/** How a server has a model loaded: the requests it answers at once, and the tokens one of them may fill with all busy. */
export interface LoadedAs {
	slots?:number;
	slotContext:number;
}

/** How a character sounds as its lines are said aloud: what speech models take alike, and `extra` for what only one takes. */
export interface SpeechVoice {
	/** One of the speech model's own voices, by its name or id (`af_heart`). */
	voice?:string;
	/** How fast, 1 the model's own pace. */
	speed?:number;
	/** The language it is said in (`en`, `en-US`), where the model takes one. */
	language?:string;
	/** How it is said, in words (`soft, tired`), for a model that takes it; others leave it out. */
	instructions?:string;
	/** Fields of one engine's own (a seed, a sample to clone from), handed to it as they are: the library never reads them. */
	extra?:{ readonly [field:string]:unknown };
}

/** A line as it is to be voiced: the words the speech model reads, and how. */
export interface VoicedLine extends SpeechVoice {
	text:string;
}

/** A line to say aloud; with no `voice`, in the model's first. */
export interface SpeakRequest extends VoicedLine {
	model:string;
	signal?:AbortSignal;
	/** Who says it, for the log. */
	speakerID?:string;
}

/** A clip to write down as text. */
export interface TranscribeRequest {
	model:string;
	audio:SpeechAudio;
	/** The language it is spoken in (`en`), where the model takes one. Default: the model makes it out. */
	language?:string;
	/** Words it may hear and would not know (names), likeliest first. */
	vocabulary?:string[];
	/** Fields of one engine's own (a temperature, a prompt), handed to it as they are: the library never reads them. */
	extra?:{ readonly [field:string]:unknown };
	signal?:AbortSignal;
	/** Who spoke it, for the log. */
	speakerID?:string;
}

/** What a model made out of a clip, and whatever else it answered, as it answered it. */
export interface Transcript {
	text:string;
	extra?:{ readonly [field:string]:unknown };
}

/** The 4xx that are no refusal: a key the server does not take, a path or model it lacks, a timeout, too many requests. */
const NOT_REFUSALS = [401, 403, 404, 408, 429];

/**
 * A speech or transcription request its engine answered and turned down as wrong (an unknown voice, a 400): the engine
 * itself is fine, so it is asked again at once for the next line. A game's own engine throws it for the same.
 */
export class RefusedRequestError extends Error {
	constructor(message:string, public readonly status:number) {
		super(message);
	}

	/**
	 * Whether a server that answered `status` turned this one request down as wrong (a clip it cannot read, an unknown
	 * voice) and would take another: any 4xx but those it answers whatever it is asked (a key it does not take, a path or
	 * model it lacks) and those that say it is busy.
	 */
	public static isRefusal(status:number):boolean {
		return status >= 400 && status < 500 && !NOT_REFUSALS.includes(status);
	}
}

export interface InferenceProvider {
	chat(req:ChatRequest):Promise<ChatResponse>;
	embed?(texts:string[], model?:string):Promise<number[][]>;
	/** What was said in `req.audio`, by a model that hears. */
	transcribe?(req:TranscribeRequest):Promise<Transcript>;
	/** `req.text` said aloud, by a model that speaks. */
	speak?(req:SpeakRequest):Promise<SpeechAudio>;
	/**
	 * `model` as a System One, when this provider serves it as a decision model (a GGUF with a decision head, such as
	 * Laya, in the page); undefined for a chat model, which is scored instead.
	 */
	systemOne?(model:string):Promise<SystemOne | undefined>;
	/** Run `model` with `settings` from now on. A director calls it for each chat model it resolves on this server. */
	configureModel?(model:string, settings:ModelSettings):void;
	/** Loads `model` now as configured, rather than at its first request. */
	loadModel?(model:string):Promise<void>;
	/** How `model` is loaded, when the server says: what a model whose spec sets neither runs with. */
	loadedAs?(model:string):LoadedAs | undefined;
	/** `model` is no longer configured: no model the director holds uses it. */
	forgetModel?(model:string):void;
	/** Whether `model`'s answers are held to a grammar here ({@link ChatRequest.grammar}), reasoning as it is set to. Asked each thought. */
	takesGrammar?(model:string):boolean;
}
