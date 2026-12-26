import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureFields } from '../director/Feature.js';
import type { SpeakRequest } from '../inference/provider.js';
import type { SpeechAudio } from '../inference/speech-audio.js';
import { hand, internalsOf } from '../internals.js';
import type { SpeechUtterance } from '../mind/talk.js';
import { defined } from '../utils/collections.js';

/** Wall-clock milliseconds a line waits for its voice before it is said with none. */
const VOICE_TIMEOUT_MS = 15_000;
/** Wall-clock milliseconds a speech model that failed is not asked, so a dead server does not hold every line to its timeout. */
const REST_MS = 30_000;
/** {@link TTSOptions.maxPending}'s default. */
export const DEFAULT_MAX_PENDING = 4;

/** How lines are said aloud: what `withTTS` takes. */
export interface TTSOptions {
	/**
	 * The voice `line` is said in, one the speech model knows by name (`af_heart`), or nothing for a line that stays text.
	 * `own` is its speaker's `speechVoice`. Asked once per line. Default: `own`, and nothing for a line spoken into a
	 * microphone (`line.isSpoken`), which already had a voice.
	 */
	voice?:(line:SpeechUtterance, own:string | undefined)=>string | undefined;
	/** Most lines whose voices are being made or wait to be, all speakers together: a line past them stays text. Default 4. */
	maxPending?:number;
	/** The language lines are said in, where the speech model takes one. */
	language?:string;
	/** How fast lines are said, 1 the speech model's own pace. */
	speed?:number;
}

/** What text to speech's constructor hands the library besides a feature's own. */
export interface TTSFields<TEntity> extends FeatureFields<TEntity> {
	/** `line`'s voice as it is made, said as `manner` words it; undefined for a line said with none. */
	voice(line:SpeechUtterance, manner:string | undefined):Promise<SpeechAudio | undefined> | undefined;
}

function defaultVoice(line:SpeechUtterance, own:string | undefined):string | undefined {
	return line.isSpoken ? undefined : own;
}

/**
 * Text to speech (`withTTS()`): the director's speech model (`ModelSpec.speech`) says each line talk says in its
 * speaker's voice (`speechVoice` on its spec), as `SpeechUtterance.audio`, and its `say` lasts as long as the clip. A
 * line with no voice, past {@link TTSOptions.maxPending}, or with no speech model, stays text and lasts as before.
 */
export class TTSFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:TTSOptions = {};
	/** Lines whose voices are being made or wait to be. */
	private _pending = 0;
	/** When a speech model that failed may be asked again (`performance.now()`). */
	private _restsUntil = 0;

	constructor() {
		super();
		hand(this, {
			voice: (line, manner) => this.voiceLine(line, manner),
		} satisfies Omit<TTSFields<TEntity>, keyof FeatureFields<TEntity>>);
	}

	public configure(options:TTSOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	/** Whether lines can be voiced now: there is a speech model, and it has not failed lately. */
	public get isAvailable():boolean {
		return this.director.models.canSpeak() && performance.now() >= this._restsUntil;
	}

	/** `text` said aloud in `voice` (default the model's first), or nothing when it cannot be: for a game's own use. */
	public speak(text:string, voice?:string):Promise<SpeechAudio | undefined> {
		return this.isAvailable ? this.make({ text, voice }) : Promise.resolve(undefined);
	}

	private voiceLine(line:SpeechUtterance, manner:string | undefined):Promise<SpeechAudio | undefined> | undefined {
		const own = internalsOf(this.director).runners.specs.get(line.speakerID)?.speechVoice;
		const voice = (this._options.voice ?? defaultVoice)(line, own);
		if (voice === undefined || !this.isAvailable || this._pending >= (this._options.maxPending ?? DEFAULT_MAX_PENDING)) {
			return undefined;
		}
		return this.make({ text: line.text, voice, speakerID: line.speakerID, instructions: manner });
	}

	/** The voice for `req`, or nothing when it failed or took too long, after which the model rests. */
	private async make(req:Omit<SpeakRequest, 'model'>):Promise<SpeechAudio | undefined> {
		this._pending += 1;
		try {
			return await this.director.models.speak({ ...req, ...defined({ language: this._options.language, speed: this._options.speed }), signal: AbortSignal.timeout(VOICE_TIMEOUT_MS) });
		}
		catch {
			this._restsUntil = performance.now() + REST_MS;
			return undefined;
		}
		finally {
			this._pending -= 1;
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link TTSFeature}: `withTTS({ voice: (line, own) => (isNearPlayer(line.speakerID) ? own : undefined) })`. */
		withTTS(options?:TTSOptions):this;
		getTTS():TTSFeature<TEntity> | undefined;
	}
}
export function withTTS<TEntity>(this:ArcDirector<TEntity>, options:TTSOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(TTSFeature<TEntity>, () => new TTSFeature<TEntity>(), (tts) => tts.configure(options));
}
