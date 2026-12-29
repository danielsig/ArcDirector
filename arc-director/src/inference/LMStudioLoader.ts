import { isRecord } from '../json.js';
import { configNumber, contextPerSlot, instanceContextLength, LOAD_FIELDS, loadConfigFits, loadedCopies, loadFields, type HttpLoadConfig, type LoadedCopy } from './load-config.js';
import { modelIDsMatch } from './models.js';

interface LoadedInstance extends LoadedCopy {
	key:string;
	type:string;
}

function readLoadedInstances(models:unknown[]):LoadedInstance[] {
	return models.filter(isRecord).flatMap((row) => {
		const key = [row.key, row.id].find((name) => typeof name === 'string') ?? '';
		const type = typeof row.type === 'string' ? row.type : 'llm';
		return loadedCopies(row).map((copy) => ({ ...copy, key: key || copy.id, type }));
	});
}

/** What the loader asks of its provider. */
export interface LoaderDeps {
	/** The server's URL for `path`, from its root. */
	url(path:string):string;
	fetch:typeof fetch;
	timeoutMs:number;
	headers():{ [header:string]:string };
	/** A JSON POST to the server, retried as the provider retries. */
	post(url:string, body:{ [key:string]:unknown }):Promise<{ [key:string]:unknown }>;
	/** How `model` is to be loaded. */
	loadOf(model:string):HttpLoadConfig;
	/** The models the provider is configured with: never unloaded to make room. */
	configured():string[];
	/** The catalog `api/v1/models` gave, each time it is read. */
	catalog(models:unknown[]):void;
}

/**
 * LM Studio's own model management (`api/v1/models`, `…/load`, `…/unload`), when the server has it: which instances
 * are loaded and how, loading a model as configured and dropping what is in the way, and which models are in use.
 * Ollama and plain OpenAI servers have none: `present` stays false after the first look.
 */
export class LMStudioLoader {
	/** Whether the server manages its models (`api/v1/models` answered). */
	public present = false;
	private _probed = false;
	private _instances:LoadedInstance[] = [];
	/** Each model's type by its key, as the catalog has it (`llm`, `embedding`). */
	private readonly _types = new Map<string, string>();
	/** Each model's last load: what it was asked, and what it gave, which then fits though it is not all that was asked. */
	private readonly _given = new Map<string, { asked:string; config:{ [key:string]:unknown } }>();
	/** Requests per model that passed `ensureReady` and have not finished. */
	private readonly _inFlight = new Map<string, number>();
	private _readyChain:Promise<void> = Promise.resolve();

	constructor(private readonly _deps:LoaderDeps) {}

	/** `model` loaded as configured, one instance of it: one call at a time. */
	public ensureReady(model:string):Promise<void> {
		return this.locked(() => this.ensureReadyLocked(model));
	}

	/** `model` loaded again as configured, once the server dropped it: the copies known of it are forgotten first. */
	public reload(model:string):Promise<void> {
		return this.locked(() => {
			this._instances = this._instances.filter((inst) => !this.instanceMatches(inst, model));
			return this.ensureReadyLocked(model);
		});
	}

	/**
	 * Tokens `model` is loaded with, all its slots together, and one request's share with every slot busy and
	 * sharing them ({@link contextPerSlot}); undefined when not known. `slots`: how many it runs, when known.
	 */
	public contextOf(model:string):{ whole:number; slot:number; slots?:number } | undefined {
		const inst = this._instances.find((row) => this.instanceMatches(row, model));
		const whole = inst && instanceContextLength(inst.config);
		const slots = inst && configNumber(inst.config, LOAD_FIELDS.parallel);
		return inst && whole !== undefined ? { whole, slot: contextPerSlot(whole, slots ?? this._deps.loadOf(model).parallel), slots } : undefined;
	}

	public hasReusable(model:string):boolean {
		return this._instances.some((inst) => this.instanceMatches(inst, model) && this.fits(inst, model));
	}

	/** A first request JIT-loaded `model`: it counts as loaded from now on. */
	public loadedByRequest(model:string):void {
		if (!this._instances.some((inst) => this.instanceMatches(inst, model))) {
			this._instances.push({ id: model, key: model, type: 'llm', config: {} });
		}
	}

	public hold(model:string):void {
		this._inFlight.set(model, (this._inFlight.get(model) ?? 0) + 1);
	}

	public release(model:string):void {
		const left = (this._inFlight.get(model) ?? 1) - 1;
		if (left <= 0) {
			this._inFlight.delete(model);
		}
		else {
			this._inFlight.set(model, left);
		}
	}

	/** Runs `task` after every other load or check: one at a time. */
	private async locked(task:()=>Promise<void>):Promise<void> {
		const run = this._readyChain.then(task);
		this._readyChain = run.then(() => undefined, () => undefined);
		await run;
	}

	private async ensureReadyLocked(model:string):Promise<void> {
		if (!this._probed) {
			await this.probe();
		}
		if (!this.present) {
			return;
		}
		if (this.hasReusable(model)) {
			await this.keepOneInstance(model);
			return;
		}
		await this.loadModel(model);
		// A copy just loaded may say what the catalog did not (that it is a mixture of experts), so more of its settings apply.
		if (this.present && !this.hasReusable(model) && !this.isBusy(model)) {
			await this.loadModel(model);
		}
	}

	private instanceMatches(inst:LoadedInstance, model:string):boolean {
		return modelIDsMatch(inst.id, model) || modelIDsMatch(inst.key, model);
	}

	private async probe():Promise<void> {
		this._probed = true;
		try {
			await this.refreshInstances();
			this.present = true;
		}
		catch {
			this.present = false;
		}
	}

	private async refreshInstances():Promise<void> {
		const res = await this._deps.fetch(this._deps.url('api/v1/models'), {
			method: 'GET',
			headers: this._deps.headers(),
			signal: AbortSignal.timeout(Math.min(4000, this._deps.timeoutMs)),
		});
		if (!res.ok) {
			throw new Error(`inference models ${res.status}`);
		}
		const json:unknown = await res.json();
		if (!isRecord(json) || !Array.isArray(json.models)) {
			throw new Error('inference models: no catalog');
		}
		this._instances = readLoadedInstances(json.models);
		for (const row of json.models) {
			if (isRecord(row) && typeof row.key === 'string' && typeof row.type === 'string') {
				this._types.set(row.key, row.type);
			}
		}
		this._deps.catalog(json.models);
	}

	private async loadModel(model:string):Promise<void> {
		try {
			await this.refreshInstances();
		}
		catch {
			// keep whatever probe already saw
		}
		if (this.hasReusable(model)) {
			await this.keepOneInstance(model);
			return;
		}
		const same = this._instances.filter((inst) => this.instanceMatches(inst, model));
		if (same.length > 0 && this.isBusy(model)) {
			return;
		}
		const stale = same.filter((inst) => !this.fits(inst, model));
		for (const inst of stale) {
			await this.unloadInstance(inst.id);
		}
		await this.freeVram(model);
		const body = this.loadBody(model);
		const asked = JSON.stringify(body);
		let lastErr:unknown;
		for (let round = 0; round < 4; round++) {
			try {
				await this.postLoad(model, body, asked);
				await this.keepOneInstance(model);
				return;
			}
			catch (err) {
				lastErr = err;
				const msg = err instanceof Error ? err.message : String(err);
				if (round === 0 && body.parallel !== undefined && / 400:/.test(msg)) {
					delete body.parallel;
					continue;
				}
				if (/ 404:| 405:/.test(msg)) {
					this.present = false;
					return;
				}
				try {
					await this.refreshInstances();
				}
				catch {
					// still use the in-memory list
				}
				if (await this.freeVram(model)) {
					continue;
				}
				throw err;
			}
		}
		throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
	}

	/** Whether `model` is an embedding model: it is small, so it never has others unloaded, and it takes few load settings. */
	private isEmbedding(model:string):boolean {
		return [...this._types].some(([key, type]) => type === 'embedding' && modelIDsMatch(key, model));
	}

	/** Whether `inst` serves `model` as it is to be loaded. */
	private fits(inst:LoadedInstance, model:string):boolean {
		const given = this._given.get(model);
		return this.isEmbedding(model) || loadConfigFits(inst.config, this._deps.loadOf(model))
			|| (given?.asked === JSON.stringify(this.loadBody(model)) && Object.values(LOAD_FIELDS).every((field) => given.config[field] === inst.config[field]));
	}

	private loadBody(model:string):{ [key:string]:unknown } {
		const { contextLength } = this._deps.loadOf(model);
		// LM Studio turns down an embedding model's load that names a chat model's settings.
		return { model, ...loadFields(this.isEmbedding(model) ? { contextLength } : this._deps.loadOf(model)), echo_load_config: true };
	}

	private async postLoad(model:string, body:{ [key:string]:unknown }, asked:string):Promise<void> {
		const json = await this._deps.post(this._deps.url('api/v1/models/load'), body);
		const id = typeof json['instance_id'] === 'string' ? json['instance_id'] : model;
		const config = isRecord(json['load_config']) ? json['load_config'] : {};
		this._given.set(model, { asked, config });
		this.forgetInstance(id);
		this._instances.push({
			id,
			key: model,
			type: typeof json.type === 'string' ? json.type : 'llm',
			config,
		});
	}

	/**
	 * Unload what is in the way of `keep`: any chat model loaded that is neither it nor another configured model. Nothing is
	 * in the way of an embedding model, which may be another provider's on the same server.
	 */
	private async freeVram(keep:string):Promise<boolean> {
		if (this.isEmbedding(keep)) {
			return false;
		}
		const configured = this._deps.configured();
		const victims = this._instances.filter((inst) => inst.type !== 'embedding' && !this.instanceMatches(inst, keep)
			&& !configured.some((model) => this.instanceMatches(inst, model))
			&& !this.isBusy(inst.key) && !this.isBusy(inst.id));
		if (victims.length === 0) {
			return false;
		}
		for (const inst of victims) {
			await this.unloadInstance(inst.id);
		}
		return true;
	}

	private async keepOneInstance(model:string):Promise<void> {
		const remembered = this._instances.filter((inst) => this.instanceMatches(inst, model));
		try {
			await this.refreshInstances();
		}
		catch {
			// keep remembered
		}
		const seen = new Set(this._instances.map((inst) => inst.id));
		for (const inst of remembered) {
			if (!seen.has(inst.id)) {
				this._instances.push(inst);
				seen.add(inst.id);
			}
		}
		const same = this._instances.filter((inst) => this.instanceMatches(inst, model));
		const keep = same.find((inst) => this.fits(inst, model));
		if (!keep || this.isBusy(model)) {
			return;
		}
		for (const extra of same) {
			if (extra.id !== keep.id) {
				await this.unloadInstance(extra.id);
			}
		}
	}

	/** A chat or embed on `model` has passed `ensureReady` and not finished. */
	private isBusy(model:string):boolean {
		for (const [id, n] of this._inFlight) {
			if (n > 0 && modelIDsMatch(id, model)) {
				return true;
			}
		}
		return false;
	}

	private async unloadInstance(instanceID:string):Promise<void> {
		try {
			await this._deps.post(this._deps.url('api/v1/models/unload'), { instance_id: instanceID });
		}
		catch {
			// already gone
		}
		this.forgetInstance(instanceID);
	}

	private forgetInstance(instanceID:string):void {
		this._instances = this._instances.filter((inst) => inst.id !== instanceID);
	}
}
