import type { ArcDirector } from '../director/ArcDirector.js';
import { ModelProvider, providerShortcuts, type ModelSpec } from '../director/ModelProvider.js';
import { isRecord } from '../json.js';
import type { ChatMessage, InferenceProvider } from './provider.js';
import { maxBy } from '../utils/collections.js';

/** A question of a decision answered already: its options, and the one picked. */
export interface PickTurn {
	criteria:{ readonly [key:string]:string };
	picked:string;
}

/**
 * The questions a decision answered before this one (a `choose`'s choice, before whom it is aimed at), for a System One
 * that goes on with them as one conversation; `thread` keys it, as a mind's requests are keyed.
 */
export interface PickChat {
	thread:string;
	turns:readonly PickTurn[];
}

/**
 * A fast model that picks one name from a set of criteria: the System One behind `choose`.
 * `criteria` maps each choice name to what it does; the answer is one of those names. `chat`: the questions this
 * decision answered before, which one that keeps no conversation leaves aside.
 */
export interface SystemOne {
	pick(state:string, goal:string, criteria:{ [key:string]:string }, chat?:PickChat):Promise<string>;
}

export interface JevOpts {
	/**
	 * The full endpoint. Default `/systemone`: a page posts to its own proxy, which adds the key. One ending in
	 * `/decisions` is asked in OpenAI's Decisions format instead (LM Studio serves both).
	 */
	baseURL:string;
	/** Default `jev-latest`. */
	model:string;
	fetch?:typeof fetch;
	/** Sent with every pick: `Authorization` where no proxy adds it. */
	headers?:{ [header:string]:string };
}

/**
 * A decision model behind the System One API (`POST /v1/systemone`: TypeSafe's Jev, or a decision model LM Studio
 * serves) or OpenAI's Decisions API (`POST /v1/decisions`), one `choice` question per pick.
 */
export class JevSystemOne implements SystemOne {
	private readonly _opts:JevOpts;
	private readonly _fetch:typeof fetch;

	constructor(opts:Partial<JevOpts> = {}) {
		this._opts = { baseURL: '/systemone', model: 'jev-latest', ...opts };
		const impl = opts.fetch ?? fetch;
		this._fetch = (input, init) => impl(input, init);
	}

	public async pick(state:string, goal:string, criteria:{ [key:string]:string }):Promise<string> {
		const decisions = /\/decisions\/?$/.test(this._opts.baseURL);
		const res = await this._fetch(this._opts.baseURL, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...this._opts.headers },
			body: JSON.stringify(decisions
				? {
					model: this._opts.model,
					input: state,
					questions: [{
						type: 'choice',
						name: 'pick',
						instructions: goal,
						choices: Object.entries(criteria).map(([value, description]) => ({ value, description })),
					}],
				}
				: { state, model: this._opts.model, questions: { pick: { type: 'choice', instructions: goal, criteria } } }),
		});
		if (!res.ok) {
			throw new Error(`System One ${res.status}: ${(await res.text()).slice(0, 200)}`);
		}
		const json:unknown = await res.json();
		const answers = isRecord(json) ? json.answers : undefined;
		const answer = Array.isArray(answers) ? answers[0] : isRecord(answers) ? answers.pick : undefined;
		if (!isRecord(answer) || typeof answer.choice !== 'string') {
			throw new Error('System One answered without a choice');
		}
		return answer.choice;
	}
}

/** What {@link ModelSystemOne} asks: a model on a server, and that server's System One endpoint when it is a decision model. */
export interface DecidingModel {
	provider:InferenceProvider;
	id:string;
	/** A decision model's endpoint (`…/v1/systemone`); absent for a chat model. */
	systemOneURL?:string;
}

/**
 * A model on a server as a System One: a decision model through its System One endpoint (its server's, or the one
 * its provider serves it on, as a browser does), any other scored as a {@link ChatSystemOne}. A getter, so it follows
 * the model as it changes.
 */
export class ModelSystemOne implements SystemOne {
	private readonly _model:()=>DecidingModel;
	private readonly _chat:ChatSystemOne;

	constructor(model:()=>DecidingModel) {
		this._model = model;
		this._chat = new ChatSystemOne(() => model().provider, () => model().id);
	}

	public async pick(state:string, goal:string, criteria:{ [key:string]:string }, chat?:PickChat):Promise<string> {
		const { provider, id, systemOneURL } = this._model();
		const one = systemOneURL ? new JevSystemOne({ baseURL: systemOneURL, model: id }) : await provider.systemOne?.(id);
		return (one ?? this._chat).pick(state, goal, criteria, chat);
	}
}

/** Option labels: a pick reads the first answer token's log probabilities over these. */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The most options a chat model is shown at once: one letter each. */
export const MAX_CHAT_OPTIONS = LETTERS.length;

/** `criteria` as lettered options, a line each. */
function optionLines(criteria:{ readonly [key:string]:string }):string {
	return Object.values(criteria).map((line, i) => `${LETTERS[i]}. ${line}`).join('\n');
}

/**
 * A chat model as a System One. The choices are lettered options, the answer is one token with reasoning off, and
 * the declared letter the model scores highest wins, so no schema, reasoning or chatty reply gets in the way.
 * A server that returns no log probabilities is read by the letter it answered. A decision's later questions go on
 * with its earlier ones as one conversation (`chat`): each earlier question a user turn and the letter picked the
 * assistant's, the new one only its options, so the state and goal are not sent again and the server's cache serves
 * the start.
 */
export class ChatSystemOne implements SystemOne {
	private readonly _provider:()=>InferenceProvider;
	private readonly _model:()=>string;

	/** Getters, so it follows the director's provider and model as they change. */
	constructor(provider:()=>InferenceProvider, model:()=>string) {
		this._provider = provider;
		this._model = model;
	}

	public async pick(state:string, goal:string, criteria:{ [key:string]:string }, chat?:PickChat):Promise<string> {
		const names = Object.keys(criteria);
		if (names.length > LETTERS.length) {
			throw new Error(`System One takes at most ${LETTERS.length} choices`);
		}
		const letters = [...LETTERS.slice(0, names.length)];
		const asked = [...chat?.turns ?? [], { criteria }];
		const turns = asked.flatMap((turn, i):ChatMessage[] => [
			{ role: 'user', content: i === 0 ? `${state}\n\nGoal: ${goal}\nOptions:\n${optionLines(turn.criteria)}` : `Options:\n${optionLines(turn.criteria)}` },
			...'picked' in turn ? [{ role: 'assistant' as const, content: LETTERS[Object.keys(turn.criteria).indexOf(turn.picked)] ?? '' }] : [],
		]);
		const res = await this._provider().chat({
			model: this._model(),
			messages: [{ role: 'system', content: 'Pick the option that best serves the goal. Answer with its letter only.' }, ...turns],
			...chat ? { thread: chat.thread } : {},
			sampling: { temperature: 0 },
			maxTokens: 1,
			enableReasoning: false,
			// xAI allows at most 8; a letter outside the top 8 would not win anyway.
			topLogprobs: 8,
		});
		const scored = letters.filter((letter) => res.logprobs?.[letter] !== undefined);
		const letter = scored.length > 0
			? maxBy(scored, (next) => res.logprobs![next])
			: res.content?.trim()[0];
		const i = letter ? letters.indexOf(letter) : -1;
		return i >= 0 ? names[i] : (res.content ?? '');
	}
}

/** What `addJev` takes: its name (default `jev`), where Jev answers ({@link JevOpts}), and the most options it is shown at once. */
export interface JevConfig extends Partial<JevOpts>, Pick<ModelSpec, 'maxOptionsPerPick'> { name?:string }

/** TypeSafe's Jev as a provider (`addJev`): a System One and nothing else, under its one role, its name. */
export class Jev extends ModelProvider {
	constructor({ name = 'jev', ...opts }:JevConfig = {}) {
		super(name, { chat: () => Promise.reject(new Error('Jev only picks')) }, opts, new JevSystemOne(opts));
	}

	/** Its one role, its name, showing at most `maxOptionsPerPick` options at once. */
	public override configure({ maxOptionsPerPick }:JevConfig = {}):this {
		return super.configure({ models: { [this.name]: { maxOptionsPerPick } } });
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link Jev} as provider and System One `name` (default `jev`): `addJev({ baseURL, headers })`. */
		addJev(config?:JevConfig):this;
		getJev(name?:string):Jev | undefined;
	}
}
export const { add: addJev, get: getJev } = providerShortcuts(Jev, 'jev');
