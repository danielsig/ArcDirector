import type { ModelSettings, ReasoningEffort } from '../inference/http.js';
import { DEFAULT_MAX_OPTIONS_PER_PICK } from '../character/choice.js';
import type { ArcDirector } from './ArcDirector.js';
import { findModel, isDecisionModel, isVisionModel, recommendedSampling, trainedOnArcDirector, type ModelInfo } from '../inference/models.js';
import { contextPerSlot } from '../inference/load-config.js';
import { samplingOf, type InferenceProvider, type LoadedAs, type Sampling } from '../inference/provider.js';
import type { SystemOne } from '../inference/system-one.js';
import type { PromptStyle } from '../mind/prompt.js';
import { ModelSlots } from './ModelSlots.js';
import { ModelRole } from './ModelRole.js';
import { isEqual } from '../utils/collections.js';

/** One model on a provider, by role, and what it runs with (the README's Inference); a mind never changes these. */
export interface ModelSpec {
	/** Default: the provider's pick (LM Studio: its best loaded chat model). */
	id?:string;
	/** The one model every memory is embedded with. */
	embedding?:boolean;
	/** The one model that writes down what is said into a microphone (`withSTT`). */
	transcription?:boolean;
	/** The one model that says lines aloud (`withTTS`). */
	speech?:boolean;
	/**
	 * Where its projector file is (`mmproj-….gguf`), for a model in the page that hears, speaks or sees: it loads beside the
	 * model. A server loads its own. Default: none, and the model loads without it.
	 */
	mmproj?:string;
	/** Default: the server's `load.contextLength`, else what it is loaded with ({@link InferenceProvider.loadedAs}). */
	contextLength?:number;
	/** Default: the server's `enableReasoning`. */
	reasoning?:boolean;
	/** Most tokens a thought may reason; the mind answers from its reasoning so far. */
	reasoningBudget?:number;
	/** Tokens a thought reasons before it is told to wrap up, under `reasoningBudget` (`ModelSettings.reasoningWrapUpAt`). */
	reasoningWrapUpAt?:number;
	/** The lowest the reasoning cap may go after a tool call (`ModelSettings.reasoningFloor`). Default 64. */
	reasoningFloor?:number;
	/** Tokens a reply may answer in past its reasoning allowance (`ModelSettings.answerRoom`). Default 512. */
	answerRoom?:number;
	/** Over its makers' ({@link recommendedSampling}), setting by setting; then {@link DEFAULT_SAMPLING}'s. */
	sampling?:Sampling;
	reasoningEffort?:ReasoningEffort;
	/**
	 * Requests on it at once. Default: the slots it is loaded with, else {@link DEFAULT_MAX_PARALLEL}. Roles with one id
	 * share its slots, as the last one set says; more than it is loaded with means LM Studio reloads it.
	 */
	maxParallel?:number;
	load?:ModelSettings['load'];
	/** Wall-clock seconds new thoughts wait to start as one wave ({@link ModelSlots}). Default {@link DEFAULT_BATCH_WAIT}. */
	batchWait?:number;
	/** Default `full`; always `compact` for a model trained on ArcDirector's prompts ({@link trainedOnArcDirector}). */
	prompt?:PromptStyle;
	/**
	 * The most options it is shown at once as a System One: the choices of a `choose`, or those a list it picks from is
	 * cut to. Default {@link DEFAULT_MAX_OPTIONS_PER_PICK}; a chat model takes at most 26, one letter each.
	 */
	maxOptionsPerPick?:number;
}

/** What every provider's `add*` takes: its name (default its kind), and its models by role, an id or a spec. */
export interface ProviderConfig { name?:string; models?:{ readonly [name:string]:string | ModelSpec } }

export const DEFAULT_MAX_PARALLEL = 4;

/** Whether a model thinks: it is not the one that embeds, writes down speech or speaks. */
export function isChatModel(model:Pick<ModelSpec, 'embedding' | 'transcription' | 'speech'>):boolean {
	return !model.embedding && !model.transcription && !model.speech;
}
export const DEFAULT_BATCH_WAIT = 20;

/** A model once its provider answered, as every director sharing the provider sees it. `name` is its role. */
export interface ProvidedModel extends Required<Pick<ModelSpec, 'id' | 'reasoning' | 'prompt' | 'sampling' | 'embedding' | 'transcription' | 'speech' | 'maxOptionsPerPick'>> {
	name:string;
	vision:boolean;
	contextLength?:number;
	/**
	 * Tokens one of its requests may fill, when its context is known: its share with every slot busy
	 * ({@link contextPerSlot}). Asked on each thought, as a provider may learn it only once the model is loaded.
	 */
	slotContext:()=>number | undefined;
	/** Whether its answers are held to a grammar on its server ({@link InferenceProvider.takesGrammar}): asked on each thought, as a server may refuse one late. */
	takesGrammar:()=>boolean;
	/** A decision model (Skaldic Laya, Jev): it only picks `choose` choices, so it is never the default. */
	decision:boolean;
	/** A decision model's System One endpoint on its server, when the server serves one. */
	systemOneURL?:string;
	/** Shared by every role with its id on this provider; `maxParallel` of them. */
	slots:ModelSlots;
}

/**
 * A transport (`InferenceProvider`) and its models by role, each looked up once, with its slots. Nothing of a
 * director's (no log, no clock), so directors may share it. A game's own transport is wrapped, not subclassed:
 * `new ModelProvider('mine', transport).configure({ models })`.
 */
export class ModelProvider<TTransport extends InferenceProvider = InferenceProvider> {
	private readonly _specs = new Map<string, ModelSpec>();
	private readonly _models = new Map<string, ProvidedModel>();
	private readonly _lookups = new WeakMap<ModelSpec, Promise<ProvidedModel>>();
	/** The catalog being asked for, while it is: every role looked up meanwhile reads the same answer. */
	private _listing:Promise<ModelInfo[]> | undefined;
	private readonly _slots = new Map<string, ModelSlots>();
	/** Each director it is on. */
	private readonly _watchers = new Set<(role:string)=>void>();
	/** What the server lists, for a spec without its own: whether models reason, and their context. */
	protected defaults:ModelSpec = {};
	/** Where the server answers a decision model as a System One, when it does. */
	protected systemOneURL:string | undefined;

	/**
	 * `_options`: what reaches its models, which `sameAs` compares (everything its `add*` took but its models).
	 * `systemOne`: what a provider that only picks (Jev) picks with, under its one role, its name.
	 */
	constructor(public readonly name:string, public readonly transport:TTransport, private readonly _options:object = {}, public readonly systemOne?:SystemOne) {}

	public get roles():string[] {
		return [...this._specs.keys()];
	}

	public has(role:string):boolean {
		return this._specs.has(role);
	}

	/** Its roles that think ({@link isChatModel}), as their specs say, before the server answered. */
	public get chatRoles():string[] {
		return this.roles.filter((role) => isChatModel(this._specs.get(role)!));
	}

	/** Role `role`'s spec, as it was added. */
	protected specOf(role:string):Readonly<ModelSpec> | undefined {
		return this._specs.get(role);
	}

	/** Model `role` as the provider answered it; undefined until it did. */
	public model(role:string):ProvidedModel | undefined {
		return this._models.get(role);
	}

	/** Whether `other` reaches its models as this one does: the same kind, with the same settings. */
	public sameAs(other:ModelProvider):boolean {
		const mine:{ readonly [key:string]:unknown } = { ...this._options };
		const theirs:{ readonly [key:string]:unknown } = { ...other._options };
		return other.constructor === this.constructor && other.name === this.name
			&& Object.keys({ ...mine, ...theirs }).every((key) => key === 'models' || isEqual(mine[key], theirs[key]));
	}

	/** Its models from `config` from now on: each added again, and roles it leaves out dropped. */
	public configure({ models = {} }:ProviderConfig = {}):this {
		const listed = this.systemOne ? { [this.name]: models[this.name] ?? {} } : models;
		this.roles.filter((role) => !Object.hasOwn(listed, role)).forEach((role) => this.removeModel(role));
		Object.entries(listed).forEach(([role, model]) => this.addModel(role, model));
		return this;
	}

	/**
	 * Model `role`, any time: an id, or a spec. The same role again sets it anew; one whose id did not change stays
	 * loaded. On a director, it takes the role from any other provider there. A role the library reserves
	 * ({@link ModelRole}) is refused.
	 */
	public addModel(role:string, model:string | ModelSpec):this {
		if (Object.values<string>(ModelRole).includes(role)) {
			throw new Error(`ArcDirector: '${role}' is a reserved model role (ModelRole)`);
		}
		this._specs.set(role, typeof model === 'string' ? { id: model } : { ...model });
		this._watchers.forEach((heard) => heard(role));
		return this;
	}

	/** Minds assigned `role` think with the default until it is added again. */
	public removeModel(role:string):this {
		const model = this._models.get(role);
		this._specs.delete(role);
		this._models.delete(role);
		this.forget(model?.id);
		this._watchers.forEach((heard) => heard(role));
		return this;
	}

	/** Hear each role added or removed, until the returned function is called. */
	public watch(heard:(role:string)=>void):()=>void {
		this._watchers.add(heard);
		return () => this._watchers.delete(heard);
	}

	/** Model `role` looked up as its spec says, once per spec. Rejects when the server cannot say what to run. */
	public resolve(role:string):Promise<ProvidedModel> {
		const spec = this._specs.get(role);
		if (!spec) {
			return Promise.reject(new Error(`ArcDirector: no model '${role}' on ${this.name}`));
		}
		const lookup = this._lookups.get(spec) ?? this.lookUp(role, spec);
		this._lookups.set(spec, lookup);
		lookup.catch(() => this._lookups.delete(spec));
		return lookup;
	}

	/**
	 * Loads model `role` now, where the transport can, rather than at its first thought; a decision model its server's
	 * System One endpoint loads is left to it. Every role is looked up first, so the model a role ran before may go.
	 */
	public async load(role:string):Promise<void> {
		await Promise.all(this.roles.map((each) => this.resolve(each)));
		const { id, systemOneURL } = await this.resolve(role);
		if (!systemOneURL) {
			await this.transport.loadModel?.(id);
		}
	}

	/** What the server lists, to find a model by name and tell what it is: nothing, unless it says. */
	protected catalog():Promise<ModelInfo[]> {
		return Promise.resolve([]);
	}

	/** The model it runs for `role` when the spec names none. */
	protected defaultID(catalog:ModelInfo[], role:string):string | undefined {
		return role;
	}

	/** Whether model `id` sees images. */
	protected sees(id:string, info:ModelInfo | undefined):boolean {
		return isVisionModel(info ?? id);
	}

	private async lookUp(role:string, own:ModelSpec):Promise<ProvidedModel> {
		const spec = { ...this.defaults, ...own };
		this._listing ??= this.catalog().finally(() => {
			this._listing = undefined;
		});
		const catalog = await this._listing;
		const id = spec.id ? findModel(catalog, spec.id)?.id ?? spec.id : this.defaultID(catalog, role);
		if (!id) {
			throw new Error(`ArcDirector: no model on ${this.name}`);
		}
		const info = findModel(catalog, id);
		const decision = !!this.systemOne || (!!info && isDecisionModel(info));
		const reasoning = spec.reasoning ?? false;
		const sampling = { ...recommendedSampling(id, reasoning), ...spec.sampling };
		// A decision model on its server's System One endpoint is loaded by it.
		const systemOneURL = decision ? this.systemOneURL : undefined;
		// Chat settings mean nothing to a model that only embeds, hears or speaks; one sharing a chat role's id runs as that role says.
		if (!systemOneURL && isChatModel(spec)) {
			this.transport.configureModel?.(id, { contextLength: spec.contextLength, enableReasoning: spec.reasoning, reasoningEffort: spec.reasoningEffort, reasoningBudget: spec.reasoningBudget, reasoningWrapUpAt: spec.reasoningWrapUpAt, reasoningFloor: spec.reasoningFloor, answerRoom: spec.answerRoom, sampling, maxParallel: spec.maxParallel, load: spec.load });
		}
		const loaded = ():LoadedAs | undefined => this.transport.loadedAs?.(id);
		const slots = this._slots.get(id) ?? new ModelSlots();
		slots.resize(() => spec.maxParallel ?? loaded()?.slots ?? DEFAULT_MAX_PARALLEL, spec.batchWait ?? DEFAULT_BATCH_WAIT);
		this._slots.set(id, slots);
		const model:ProvidedModel = {
			name: role,
			id,
			vision: this.sees(id, info),
			reasoning,
			prompt: trainedOnArcDirector(id) ? 'compact' : spec.prompt ?? 'full',
			sampling: samplingOf(sampling, undefined),
			contextLength: spec.contextLength,
			slotContext: () => loaded()?.slotContext ?? (spec.contextLength && contextPerSlot(spec.contextLength, slots.maxParallel)),
			takesGrammar: () => this.transport.takesGrammar?.(id) ?? false,
			decision,
			embedding: spec.embedding === true,
			transcription: spec.transcription === true,
			speech: spec.speech === true,
			systemOneURL,
			slots,
			maxOptionsPerPick: spec.maxOptionsPerPick ?? DEFAULT_MAX_OPTIONS_PER_PICK,
		};
		// A spec set anew meanwhile has its own lookup. Its first request loads it, so a model nobody uses takes no VRAM.
		if (this._specs.get(role) === own) {
			const was = this._models.get(role);
			this._models.set(role, model);
			this.forget(was?.id);
		}
		return model;
	}

	/** The server may unload `id` once no role here runs it. */
	private forget(id:string | undefined):void {
		if (id !== undefined && ![...this._models.values()].some((model) => model.id === id)) {
			this.transport.forgetModel?.(id);
		}
	}
}

/**
 * Provider `type`'s `add*` and `get*` shortcuts, which its file declares on `ArcDirector`. `add*(config)` sets the
 * models of the provider of its name when it reaches them alike (same kind and settings), so they stay loaded, else
 * adds a new one in its place; `get*(name = kind)` gives it typed.
 */
export function providerShortcuts<C extends ProviderConfig, P extends ModelProvider>(type:new (config?:C)=>P, kind:string):{
	add<TEntity>(this:ArcDirector<TEntity>, config?:C):ArcDirector<TEntity>;
	get<TEntity>(this:ArcDirector<TEntity>, name?:string):P | undefined;
} {
	return {
		add(config) {
			const made = new type(config);
			const known = this.getProvider(made.name);
			const provider = known?.sameAs(made) ? known : made;
			provider.configure(config);
			return provider === known ? this : this.addProvider(provider);
		},
		get(name = kind) {
			const provider = this.getProvider(name);
			return provider instanceof type ? provider : undefined;
		},
	};
}
