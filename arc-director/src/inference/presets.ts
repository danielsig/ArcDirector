import type { ArcDirector } from '../director/ArcDirector.js';
import { ModelProvider, providerShortcuts, type ProviderConfig } from '../director/ModelProvider.js';
import { HttpProvider, type HttpProviderConfig } from './http.js';
import { fetchModelCatalog, pickSingleChatModel, PREFERRED_MODELS, type ModelInfo } from './models.js';

export const LM_STUDIO_URL = 'http://127.0.0.1:1234/v1';
export const OLLAMA_URL = 'http://127.0.0.1:11434/v1';
export const LLAMA_CPP_URL = 'http://127.0.0.1:8080/v1';

export function lmStudioConfig(opts:HttpProviderConfig = {}):HttpProviderConfig {
	return { budgetField: 'thinking_budget_tokens', budgetTurns: 'own', ...opts, baseURL: opts.baseURL ?? LM_STUDIO_URL, timeoutMs: opts.timeoutMs ?? 60_000, enableReasoning: opts.enableReasoning ?? false };
}

export function ollamaConfig(opts:HttpProviderConfig = {}):HttpProviderConfig {
	return { ...opts, baseURL: opts.baseURL ?? OLLAMA_URL, timeoutMs: opts.timeoutMs ?? 60_000, enableReasoning: opts.enableReasoning ?? false };
}

/** llama.cpp's server: it ends reasoning at its budget itself, and holds an answer to a grammar. */
export function llamaCPPConfig(opts:HttpProviderConfig = {}):HttpProviderConfig {
	return { budgetField: 'thinking_budget_tokens', grammarField: 'grammar', ...opts, baseURL: opts.baseURL ?? LLAMA_CPP_URL };
}

/** What `addHttp`, `addLMStudio`, `addOllama` and `addLlamaCPP` take. `enableReasoning` and `load.contextLength` are its models' defaults. */
export type HttpConfig = HttpProviderConfig & ProviderConfig;

/**
 * Any OpenAI-compatible chat server (`addHttp`). It lists its models, so a spec may name one loosely, and one without
 * an id runs its best loaded chat model; a decision model on it answers at its `/systemone`.
 */
export class Http extends ModelProvider<HttpProvider> {
	constructor(private readonly _config:HttpConfig = {}, kind = 'http') {
		super(_config.name ?? kind, new HttpProvider(_config), _config);
		this.defaults = { reasoning: _config.enableReasoning === true, contextLength: _config.load?.contextLength };
		this.systemOneURL = `${this.transport.baseURL}/systemone`;
	}

	protected override catalog():Promise<ModelInfo[]> {
		const { apiKey, fetch } = this._config;
		return fetchModelCatalog(this.transport.rootURL, { fetch, headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined });
	}

	protected override defaultID(catalog:ModelInfo[]):string | undefined {
		return pickSingleChatModel(catalog, PREFERRED_MODELS);
	}
}

/** LM Studio (`addLMStudio`): at {@link LM_STUDIO_URL} unless `baseURL` says, loading models as saved there but for what is set here. */
export class LMStudio extends Http {
	constructor(config:HttpConfig = {}) {
		super(lmStudioConfig(config), 'lmstudio');
	}
}

/** Ollama (`addOllama`): at {@link OLLAMA_URL} unless `baseURL` says. */
export class Ollama extends Http {
	constructor(config:HttpConfig = {}) {
		super(ollamaConfig(config), 'ollama');
	}
}

/** llama.cpp's server, `llama-server` (`addLlamaCPP`): at {@link LLAMA_CPP_URL} unless `baseURL` says. Its minds' Arc text is held to the reply grammar. */
export class LlamaCPP extends Http {
	constructor(config:HttpConfig = {}) {
		super(llamaCPPConfig(config), 'llamacpp');
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link LMStudio}: `addLMStudio({ baseURL, load, models: { main: 'google/gemma-4-e4b' } })`. */
		addLMStudio(config?:HttpConfig):this;
		getLMStudio(name?:string):LMStudio | undefined;
		/** {@link Ollama}. */
		addOllama(config?:HttpConfig):this;
		getOllama(name?:string):Ollama | undefined;
		/** {@link LlamaCPP}: `addLlamaCPP({ models: { main: 'gemma-4-12b' } })`. */
		addLlamaCPP(config?:HttpConfig):this;
		getLlamaCPP(name?:string):LlamaCPP | undefined;
		/** {@link Http}. */
		addHttp(config:HttpConfig):this;
		getHttp(name?:string):Http | undefined;
	}
}
export const { add: addLMStudio, get: getLMStudio } = providerShortcuts(LMStudio, 'lmstudio');
export const { add: addOllama, get: getOllama } = providerShortcuts(Ollama, 'ollama');
export const { add: addLlamaCPP, get: getLlamaCPP } = providerShortcuts(LlamaCPP, 'llamacpp');
export const { add: addHttp, get: getHttp } = providerShortcuts(Http, 'http');
