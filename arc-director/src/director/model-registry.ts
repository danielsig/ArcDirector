import { loggedProvider } from '../inference/chat-log.js';
import type { InferenceProvider, SpeakRequest, TranscribeRequest, Transcript } from '../inference/provider.js';
import type { SpeechAudio } from '../inference/speech-audio.js';
import { MAX_CHAT_OPTIONS, ModelSystemOne, type PickChat, type PickTurn } from '../inference/system-one.js';
import { DEFAULT_MAX_OPTIONS_PER_PICK } from '../character/choice.js';
import { emptyInferClock, type DirectorLog, type InferClock } from './director-types.js';
import { isChatModel, type ModelProvider, type ProvidedModel } from './ModelProvider.js';
import { URGENT, type ModelChat, type ModelLeases, type ModelRun, type ModelSlots } from './ModelSlots.js';
import { compact, uniq } from '../utils/collections.js';
import { ModelRole } from './ModelRole.js';

/** How long a System One that failed is skipped, so each pick does not wait on it again. */
const SYSTEM_ONE_REST_MS = 30_000;

/** A model as a director thinks with it: as its provider answered it, with leases on its slots (`ModelSlots.on`) logged here. */
export type LiveModel = ProvidedModel & ModelLeases;

/** What a System One answered: the choice it named, if one did, by whom, and why each before it did not. */
export interface PickAnswer {
	name?:string;
	by?:string;
	misses:string[];
}

/** Asks one question of a decision ({@link ModelRegistry.decide}). */
export type PickAsker = (state:string, goal:string, criteria:{ [criterion:string]:string })=>Promise<PickAnswer>;

/** A provider on this director: its transport timed and logged here, and how to stop hearing its roles. */
type Held = { provider:ModelProvider; logged:InferenceProvider; unwatch:()=>void };

/**
 * A director's providers and the one index of roles to them, each held by one provider at a time; minds without a
 * role, or whose role went away, use the default (the README's Inference). Every request is timed and logged here.
 */
export class ModelRegistry {
	private readonly _providers = new Map<string, Held>();
	private readonly _leases = new WeakMap<ProvidedModel, LiveModel>();
	/** When each System One that failed may be asked again (`performance.now()`). */
	private readonly _systemOneRest = new Map<string, number>();
	private _defaultSystemOne:ModelRole = ModelRole.None;
	private _default:string | undefined;
	private _started = false;
	private readonly _infer:InferClock = emptyInferClock();

	/** The embedding model the vectors so far are of. */
	private _embedder:string | undefined;
	private _vectors = new Map<string, number[]>();

	/** `forget`: the embedding model is another, so what its director keeps of the one before is worthless. */
	constructor(private readonly _log:(entry:DirectorLog)=>void, private readonly _forget:()=>void = () => undefined) {}

	/** How long the servers took, all requests together and per mind, since the start or `resetInferStats`. */
	public get infer():InferClock {
		return this._infer;
	}

	public resetInferStats():void {
		Object.assign(this._infer, emptyInferClock());
	}

	/** `provider` under its name, any time, in place of one named alike; each of its roles moves to it. One here already stays as it is. */
	public addProvider(provider:ModelProvider):this {
		if (this.getProvider(provider.name) === provider) {
			return this;
		}
		this._providers.get(provider.name)?.unwatch();
		const logged = loggedProvider(provider.transport, this._infer, this._log);
		this._providers.set(provider.name, { provider, logged, unwatch: provider.watch((role) => this.heard(provider, role)) });
		provider.roles.forEach((role) => this.heard(provider, role));
		return this;
	}

	public getProvider(name:string):ModelProvider | undefined {
		return this._providers.get(name)?.provider;
	}

	/** Every provider, in the order added: another director thinks on them as they are with `addProvider`. */
	public get providers():ModelProvider[] {
		return [...this._providers.values()].map(({ provider }) => provider);
	}

	/** Stop hearing every provider: the director is gone, and they may outlive it. */
	public dispose():void {
		this._providers.forEach((held) => held.unwatch());
	}

	/** The model minds think with when their settings name none. */
	public withDefault(role:string):this {
		this.held(role);
		this._default = role;
		return this;
	}

	/** The System One of every runner without one of its own, any time; {@link ModelRole.None} for none, which withholds `choose`. */
	public withDefaultSystemOne(role:ModelRole):this {
		if (role !== ModelRole.None) {
			this.held(role);
		}
		this._defaultSystemOne = role;
		return this;
	}

	public get defaultSystemOne():ModelRole {
		return this._defaultSystemOne;
	}

	/**
	 * Whether this director asks any model now: a thought, a pick or a check running or waiting for a slot, short of a
	 * thought waiting on the world to see how its steps go (`ModelLeases.idleWhile`). A host whose world waits for its
	 * minds (a turn-based game, a bench) holds still while it is.
	 */
	public get isBusy():boolean {
		return this.roles.some((role) => this.exact(role)?.isBusy());
	}

	/** Every role, on whichever provider holds it. */
	public get roles():string[] {
		return this.providers.flatMap((provider) => provider.roles);
	}

	public has(role:string):boolean {
		return this.roles.includes(role);
	}

	/** `role`'s model, or the default's when `role` is omitted or gone. Undefined until its provider answered. */
	public live(role?:string):LiveModel | undefined {
		const own = [role, this._default].find((name):name is string => name !== undefined && this.has(name));
		return own !== undefined ? this.exact(own) : this.roles.map((name) => this.exact(name)).find((model) => model && !model.decision && isChatModel(model));
	}

	/** The most options System One `role` is shown at once (`ModelSpec.maxOptionsPerPick`). */
	public limitOf(role:string):number {
		const model = this.exact(role);
		const limit = model?.maxOptionsPerPick ?? DEFAULT_MAX_OPTIONS_PER_PICK;
		return model && !model.decision && !this.held(role).provider.systemOne ? Math.min(limit, MAX_CHAT_OPTIONS) : limit;
	}

	/**
	 * One decision of System One `own`: `work` asks its questions, each answered by {@link pick}'s order, each handed the
	 * questions answered before it (`thread` keys them), so a chat model goes on with them as one conversation. `own`
	 * holds one slot of its model for the whole decision, so the server slot that holds the conversation's start answers
	 * its next question.
	 */
	public async decide<T>(own:string, thread:string, chat:string | undefined, work:(ask:PickAsker)=>Promise<T>):Promise<T> {
		const turns:PickTurn[] = [];
		const leased = this.has(own) && !this.held(own).provider.systemOne ? this.exact(own) : undefined;
		const ask:PickAsker = async (state, goal, criteria) => {
			const answer = await this.askEach(own, state, goal, criteria, { thread, turns: [...turns] }, chat, leased?.slots);
			if (answer.name !== undefined) {
				turns.push({ criteria, picked: answer.name });
			}
			return answer;
		};
		return leased ? leased.run(URGENT, () => work(ask)) : work(ask);
	}

	/**
	 * Which of `criteria`'s choices serves `goal` given `state`, asked on its own: System One `own` answers first; when it
	 * fails or names no choice, every other decision model not resting in turn, then chat model `chat`. One shown more
	 * options than it takes is passed over, and one that failed rests a while. Undefined `name` when none named a choice;
	 * `misses` says why each did not.
	 */
	public pick(own:string, state:string, goal:string, criteria:{ [criterion:string]:string }, chat?:string):Promise<PickAnswer> {
		return this.askEach(own, state, goal, criteria, undefined, chat);
	}

	/**
	 * {@link pick}, each handed `said`, the decision's questions before; `held`: the slots the caller holds one of already,
	 * which every role on that model (another role with its id) answers on.
	 */
	private async askEach(own:string, state:string, goal:string, criteria:{ [criterion:string]:string }, said:PickChat | undefined, chat?:string, held?:ModelSlots):Promise<PickAnswer> {
		const now = performance.now();
		const others = this.roles.filter((role) => this.exact(role)?.decision && (this._systemOneRest.get(role) ?? 0) <= now);
		const asked = compact(uniq([own, ...others, this.live(chat)?.name]));
		const misses:string[] = [];
		const rows = Object.keys(criteria).length;
		for (const by of asked) {
			if (rows > this.limitOf(by)) {
				misses.push(`${by} takes ${this.limitOf(by)} options, not ${rows}`);
				continue;
			}
			try {
				const systemOne = this.held(by).provider.systemOne;
				const ask = ():Promise<string> => (systemOne ?? new ModelSystemOne(() => ({ ...this.need(by), provider: this.held(by).logged }))).pick(state, goal, criteria, said);
				// A model's pick takes one of its slots, ahead of every thought.
				const model = systemOne ? undefined : this.need(by);
				const name = await (!model || model.slots === held ? ask() : model.run(URGENT, ask));
				if (Object.hasOwn(criteria, name)) {
					return { name, by, misses };
				}
				misses.push(`${by} named '${name}'`);
			}
			catch (err) {
				misses.push(`${by}: ${errorText(err)}`);
				this._systemOneRest.set(by, performance.now() + SYSTEM_ONE_REST_MS);
			}
		}
		return { misses };
	}

	/** Vectors from the one model flagged `embedding`; rejects without one, so recall matches text. */
	public async embed(texts:string[]):Promise<number[][]> {
		const model = this.embedder();
		const embed = model && this.held(model.name).logged.embed;
		if (!model || !embed) {
			throw new Error('ArcDirector: no embedding model');
		}
		const { vectors } = this;
		const made = await embed(texts, model.id);
		if (this.vectors !== vectors) {
			throw new Error('ArcDirector: the embedding model changed meanwhile');
		}
		return made;
	}

	/**
	 * Vectors kept by text, for texts asked by again and again: of the embedding model there is now. Another Map once the
	 * model is another, as vectors of two models cannot be compared, and its director's memories lose theirs.
	 */
	public get vectors():Map<string, number[]> {
		const id = this.embedder()?.id ?? this._embedder;
		if (this._embedder !== undefined && id !== this._embedder) {
			this._vectors = new Map();
			this._forget();
		}
		this._embedder = id;
		return this._vectors;
	}

	private embedder():LiveModel | undefined {
		return this.flagged('embedding');
	}

	/** The model flagged `flag` (`ModelSpec`), once its provider answered. */
	private flagged(flag:'embedding' | 'transcription' | 'speech'):LiveModel | undefined {
		return this.roles.map((role) => this.exact(role)).find((live) => live?.[flag]);
	}

	/** Whether a model flagged `transcription` is there, on a provider that hears. */
	public canTranscribe():boolean {
		const model = this.flagged('transcription');
		return !!model && !!this.held(model.name).logged.transcribe;
	}

	/** Whether a model flagged `speech` is there, on a provider that speaks. */
	public canSpeak():boolean {
		const model = this.flagged('speech');
		return !!model && !!this.held(model.name).logged.speak;
	}

	/**
	 * What was said in `req.audio`, by the model flagged `transcription`, on one of its slots ahead of every thought: someone
	 * waits for their words. Rejects without one.
	 */
	public transcribe(req:Omit<TranscribeRequest, 'model'>):Promise<Transcript> {
		const model = this.flagged('transcription');
		const transcribe = model && this.held(model.name).logged.transcribe;
		if (!model || !transcribe) {
			return Promise.reject(new Error('ArcDirector: no transcription model'));
		}
		return model.run(URGENT, () => transcribe({ ...req, model: model.id }), req.signal);
	}

	/** `req.text` said aloud by the model flagged `speech`, on one of its slots ahead of every thought. Rejects without one. */
	public speak(req:Omit<SpeakRequest, 'model'>):Promise<SpeechAudio> {
		const model = this.flagged('speech');
		const speak = model && this.held(model.name).logged.speak;
		if (!model || !speak) {
			return Promise.reject(new Error('ArcDirector: no speech model'));
		}
		return model.run(URGENT, () => speak({ ...req, model: model.id }), req.signal);
	}

	/**
	 * Load model `role`, or the default, now: one request a token long, so the first thought is not the one that waits
	 * for it, as before a bench times thoughts. Rejects when the model cannot answer.
	 */
	public async warmUp(role?:string):Promise<void> {
		const model = this.live(role);
		if (!model) {
			throw new Error(`ArcDirector: no chat model '${role ?? 'default'}'`);
		}
		await model.run(URGENT, (chat) => chat({ messages: [{ role: 'user', content: 'Reply with OK.' }], maxTokens: 1, enableReasoning: false }));
	}

	/**
	 * Look up every role; with no chat role ({@link isChatModel}) on any chat provider, the first with no roles at all takes
	 * its own pick, named after it. Rejects when one cannot be looked up, or two models embed, transcribe or speak.
	 */
	public async start():Promise<void> {
		const chat = this.providers.filter((provider) => !provider.systemOne);
		const first = chat.find((provider) => provider.roles.length === 0);
		if (first && chat.every((provider) => provider.chatRoles.length === 0)) {
			first.addModel(first.name, {});
		}
		this._started = true;
		await Promise.all(this.roles.filter((role) => !this.exact(role)).map((role) => this.resolve(role)));
		for (const [flag, does] of [['embedding', 'embeds'], ['transcription', 'transcribes'], ['speech', 'speaks']] as const) {
			const flagged = this.roles.filter((role) => this.exact(role)?.[flag]);
			if (flagged.length > 1) {
				throw new Error(`ArcDirector: one model ${does}, not ${flagged.join(' and ')}`);
			}
		}
	}

	private log(message:string, error?:boolean):void {
		this._log({ name: 'ArcDirector', message, error });
	}

	/** A role added to `provider` leaves every other provider here, and is looked up once the director started. */
	private heard(provider:ModelProvider, role:string):void {
		if (!provider.has(role)) {
			return;
		}
		for (const { provider: other } of this._providers.values()) {
			if (other !== provider && other.has(role)) {
				other.removeModel(role);
				this.log(`${role}: moved from ${other.name} to ${provider.name}`);
			}
		}
		if (this._started) {
			void this.resolve(role).catch((err:unknown) => this.log(errorText(err), true));
		}
	}

	private async resolve(role:string):Promise<void> {
		const { id, vision } = await this.held(role).provider.resolve(role);
		this.log(`${role}: ${id}${vision ? ' (vision)' : ''}`);
	}

	/** The provider here that holds `role`. Throws when none does. */
	private held(role:string):Held {
		const held = [...this._providers.values()].find(({ provider }) => provider.has(role));
		if (!held) {
			throw new Error(`ArcDirector: no model '${role}'`);
		}
		return held;
	}

	/** Exactly `role`'s model, with its leases here; undefined while its provider has not answered. */
	private exact(role:string):LiveModel | undefined {
		const held = this.has(role) ? this.held(role) : undefined;
		const model = held?.provider.model(role);
		if (!held || !model) {
			return undefined;
		}
		const live = this._leases.get(model) ?? { ...model, ...model.slots.on(held.logged, model.id) };
		this._leases.set(model, live);
		return live;
	}

	/** `role`'s model; throws while there is none. */
	private need(role:string):LiveModel {
		const model = this.exact(role);
		if (!model) {
			throw new Error(`ArcDirector: no chat model '${role}'`);
		}
		return model;
	}
}

function errorText(err:unknown):string {
	return err instanceof Error ? err.message : String(err);
}
