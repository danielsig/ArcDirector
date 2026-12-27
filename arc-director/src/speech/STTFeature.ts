import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureFields } from '../director/Feature.js';
import { showNamingText, type NamingText } from '../character/text-with-ids.js';
import { RefusedRequestError, type Transcript } from '../inference/provider.js';
import { cutAudio, speechOf, type SpeechAudio } from '../inference/speech-audio.js';
import { hand, internalsOf } from '../internals.js';
import { Language, languageCode } from '../mind/language.js';
import type { SayTo, SayTone } from '../mind/talk.js';
import { defined } from '../utils/collections.js';

/** Wall-clock milliseconds a clip may take to be written down before it counts as not made out. */
const TRANSCRIBE_TIMEOUT_MS = 15_000;
/** Wall-clock milliseconds a transcription model that failed is not asked. */
const REST_MS = 30_000;
/** Loudness (root mean square, 1 the loudest a sample can be) under which nothing is speech, however quiet the clip. */
const QUIETEST = 0.0002;
/** Only a clip's first this many seconds of speech are written down. */
const LONGEST = 30;
/** {@link STTOptions.maxVocabulary}'s default. */
export const DEFAULT_MAX_VOCABULARY = 50;
/** {@link STTOptions.silence}'s default. */
export const DEFAULT_SILENCE = 0.1;
/** {@link STTOptions.minSpeech}'s default. */
export const DEFAULT_MIN_SPEECH = 0.25;

/** A line spoken into a microphone, as it was made out, before it is said. */
export interface SpokenLine {
	speakerID:string;
	text:string;
	to?:SayTo;
	as?:SayTone;
}

/** How a clip is written down: what `withSTT` sets for every clip, and `spoke` or `transcribe` for one. */
export interface TranscriptionOptions {
	/**
	 * The language it is spoken in (`en`), where the model takes one. Default: its speaker's `language` mind setting
	 * (`withMind({ language })`) as its ISO 639-1 code; for `Multilingual`, the model makes it out.
	 */
	language?:string;
	/**
	 * Words it may hear and would not know, likeliest first: names, each a word or a function handed `name` for someone's
	 * id (`(name) => name('Bram')`), shown in the speaker's own names. A clip's own list replaces this one. Default: none.
	 */
	vocabulary?:NamingText[];
	/** Fields of the transcription engine's own (a temperature), handed to it as they are; a clip's own go over these key by key. */
	extra?:{ readonly [field:string]:unknown };
}

/** How spoken lines are written down: what `withSTT` takes. */
export interface STTOptions extends TranscriptionOptions {
	/**
	 * A spoken line as it was made out, before it is said, beside the engine's whole answer: the line to say, changed or
	 * not (whom it is `to`), or nothing, and the library says nothing, the game having taken the text (to show it first).
	 * Default: said as made out, at once.
	 */
	transcribed?:(line:SpokenLine, transcript:Transcript)=>SpokenLine | undefined;
	/** Most words of a vocabulary sent with a clip, from its front. Default 50. */
	maxVocabulary?:number;
	/**
	 * How quiet, against its loudest moment, a moment of a clip is silence (0–1): silence before and after the speech is
	 * cut, and the speech raised to a set loudness, so a quiet microphone is made out as well as a loud one. Default 0.1.
	 */
	silence?:number;
	/** Fewest seconds of speech a clip holds to be written down; one with less is not sent, and no words are heard. Default 0.25. */
	minSpeech?:number;
}

/** What speech to text's constructor hands the library besides a feature's own. */
export interface STTFields<TEntity> extends FeatureFields<TEntity> {
	/** {@link STTOptions.transcribed} for `line`, or the line as it is. */
	transcribed(line:SpokenLine, transcript:Transcript):SpokenLine | undefined;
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
			transcribed: (line, transcript) => (this._options.transcribed ? this._options.transcribed(line, transcript) : line),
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
	 * What was said in `audio` (its speech, cut of the silence around it, up to 30 seconds), spoken by `speakerID`,
	 * written down as `options` say over `withSTT`'s: the engine's own answer, `{ text: '' }` for a clip with too
	 * little speech ({@link STTOptions.minSpeech}), nothing when it could not be made out (no model, a failed request,
	 * or one too slow).
	 */
	public async transcribe(audio:SpeechAudio, speakerID?:string, options:TranscriptionOptions = {}):Promise<Transcript | undefined> {
		const speech = speechOf(audio, this._options.silence ?? DEFAULT_SILENCE, QUIETEST);
		if (speech.voiced < (this._options.minSpeech ?? DEFAULT_MIN_SPEECH)) {
			return { text: '' };
		}
		if (!this.isAvailable) {
			return undefined;
		}
		const { vocabulary } = { ...this._options, ...defined(options) };
		const language = options.language ?? this._options.language ?? this.spokenIn(speakerID);
		const extra = this._options.extra || options.extra ? { ...this._options.extra, ...options.extra } : undefined;
		const words = vocabulary?.slice(0, this._options.maxVocabulary ?? DEFAULT_MAX_VOCABULARY).map((word) => this.shown(word, speakerID));
		try {
			return await this.director.models.transcribe({
				audio: cutAudio(speech.audio, LONGEST),
				...defined({ language, vocabulary: words?.length ? words : undefined, extra, speakerID }),
				signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
			});
		}
		catch (err:unknown) {
			// A clip the engine turned down says nothing of the engine.
			if (!(err instanceof RefusedRequestError)) {
				this._restsUntil = performance.now() + REST_MS;
			}
			return undefined;
		}
	}

	/** The language `speakerID` speaks, by its mind setting, as the engine takes it; the director's for no one. */
	private spokenIn(speakerID:string | undefined):string | undefined {
		const language = speakerID === undefined ? this.director.mindDefaults.language : internalsOf(this.director).runners.settingOf(speakerID, 'language');
		return languageCode(language ?? Language.English);
	}

	/** `word` in `speakerID`'s own names, so no id reaches the transcriber. */
	private shown(word:NamingText, speakerID:string | undefined):string {
		const mind = speakerID === undefined ? undefined : this.director.character(speakerID)?.mind;
		return showNamingText(word, (id) => mind?.nameOf(id) ?? id);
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
