import type { ArcDirector } from '../director/ArcDirector.js';
import { ModelProvider, providerShortcuts, type ModelSpec, type ProviderConfig } from '../director/ModelProvider.js';
import { defined } from '../utils/collections.js';
import type { SpeakRequest, TranscribeRequest, Transcript } from './provider.js';
import type { SpeechAudio } from './speech-audio.js';

/**
 * What `addSpeechEngine` takes: the game's own functions that say a line aloud and write a clip down, either or both,
 * and its models by role, for an id or `maxParallel` (default: a `mouth` flagged `speech` and `ears` flagged
 * `transcription`, for the functions given).
 */
export interface SpeechEngineConfig extends ProviderConfig {
	speak?:(req:SpeakRequest)=>Promise<SpeechAudio>;
	transcribe?:(req:TranscribeRequest)=>Promise<Transcript>;
}

/**
 * The game's own speech engine (`addSpeechEngine`): a cloud's API, a native binding, recorded lines, or another provider
 * called inside (a cache, a fallback, a router by `req.speakerID`). It runs as any provider does: on its models' slots,
 * ahead of thoughts, in the AI log. It does not think.
 */
export class SpeechEngine extends ModelProvider {
	constructor(private readonly _config:SpeechEngineConfig = {}) {
		super(_config.name ?? 'speech', {
			chat: () => Promise.reject(new Error('ArcDirector: a speech engine does not think')),
			...defined({ speak: _config.speak, transcribe: _config.transcribe }),
		}, { ..._config });
	}

	public override configure({ models, ...config }:ProviderConfig = {}):this {
		return super.configure({ ...config, models: models ?? this.defaultModels() });
	}

	/** A role for each function it was given, flagged for it. */
	private defaultModels():{ [role:string]:ModelSpec } {
		return {
			...this._config.speak ? { mouth: { speech: true } } : {},
			...this._config.transcribe ? { ears: { transcription: true } } : {},
		};
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link SpeechEngine}: `addSpeechEngine({ speak: (req) => myCloud.say(req.text, req.voice) })`. */
		addSpeechEngine(config?:SpeechEngineConfig):this;
		getSpeechEngine(name?:string):SpeechEngine | undefined;
	}
}
export const { add: addSpeechEngine, get: getSpeechEngine } = providerShortcuts(SpeechEngine, 'speech');
