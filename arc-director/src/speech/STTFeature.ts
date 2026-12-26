import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureFields } from '../director/Feature.js';
import { cutAudio, secondsOf, type SpeechAudio } from '../inference/speech-audio.js';
import { hand } from '../internals.js';
import type { SayTo, SayTone } from '../mind/talk.js';
import { defined } from '../utils/collections.js';

/** Wall-clock milliseconds a clip may take to be written down before it counts as not made out. */
const TRANSCRIBE_TIMEOUT_MS = 15_000;
/** Wall-clock milliseconds a transcription model that failed is not asked. */
const REST_MS = 30_000;
/** A clip shorter than this many seconds is no words: a click of the key. */
const SHORTEST = 0.3;
/** Only a clip's first this many seconds are written down. */
const LONGEST = 30;

/** A line spoken into a microphone, as it was made out, before it is said. */
export interface SpokenLine {
	speakerID:string;
	text:string;
	to?:SayTo;
	as?:SayTone;
}

/** How spoken lines are written down: what `withSTT` takes. */
export interface STTOptions {
	/**
	 * A spoken line as it was made out, before it is said: the line to say, changed or not (whom it is `to`), or nothing,
	 * and the library says nothing, the game having taken the text (to show it first). Default: said as made out, at once.
	 */
	transcribed?:(line:SpokenLine)=>SpokenLine | undefined;
	/** The language lines are spoken in (`en`), where the model takes one. Default: the model makes it out. */
	language?:string;
}

/** What speech to text's constructor hands the library besides a feature's own. */
export interface STTFields<TEntity> extends FeatureFields<TEntity> {
	/** {@link STTOptions.transcribed} for `line`, or the line as it is. */
	transcribed(line:SpokenLine):SpokenLine | undefined;
}

/**
 * Speech to text (`withSTT()`): the director's transcription model (`ModelSpec.transcription`) writes down what a
 * player says into a microphone, and talk says it as that character's line (`TalkFeature.spoke`), as a typed one is.
 */
export class STTFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:STTOptions = {};
	/** When a transcription model that failed may be asked again (`performance.now()`). */
	private _restsUntil = 0;

	constructor() {
		super();
		hand(this, {
			transcribed: (line) => (this._options.transcribed ? this._options.transcribed(line) : line),
		} satisfies Omit<STTFields<TEntity>, keyof FeatureFields<TEntity>>);
	}

	public configure(options:STTOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	/** Whether clips can be written down now: there is a transcription model, and it has not failed lately. */
	public get isAvailable():boolean {
		return this.director.models.canTranscribe() && performance.now() >= this._restsUntil;
	}

	/**
	 * What was said in `audio` (its first 30 seconds), spoken by `speakerID` for the log: `''` for a clip too short to
	 * hold words, nothing when it could not be made out (no model, a failed request, or one too slow).
	 */
	public async transcribe(audio:SpeechAudio, speakerID?:string):Promise<string | undefined> {
		if (secondsOf(audio) < SHORTEST) {
			return '';
		}
		if (!this.isAvailable) {
			return undefined;
		}
		try {
			return await this.director.models.transcribe({ audio: cutAudio(audio, LONGEST), ...defined({ language: this._options.language, speakerID }), signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) });
		}
		catch {
			this._restsUntil = performance.now() + REST_MS;
			return undefined;
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link STTFeature}: `withSTT({ transcribed: (line) => ({ ...line, to: faced(line.speakerID) }) })`. */
		withSTT(options?:STTOptions):this;
		getSTT():STTFeature<TEntity> | undefined;
	}
}
export function withSTT<TEntity>(this:ArcDirector<TEntity>, options:STTOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(STTFeature<TEntity>, () => new STTFeature<TEntity>(), (stt) => stt.configure(options));
}
