import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureFields } from '../director/Feature.js';
import { RefusedRequestError, type SpeakRequest, type SpeechVoice, type VoicedLine } from '../inference/provider.js';
import type { SpeechAudio } from '../inference/speech-audio.js';
import { hand, internalsOf } from '../internals.js';
import { Language, languageCode } from '../mind/language.js';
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
	 * `line` as it is to be voiced, changed or not, or nothing for a line that stays text; one with no `voice` stays text
	 * too. `voiced` is the request as the library would send it: these options, under its speaker's `speechVoice`, under
	 * the line's words and manner. Asked once per line; `voiced.text` is only what the speech model reads, never what
	 * minds hear. Default: `voiced`, and nothing for a line spoken into a microphone (`line.isSpoken`), which already had
	 * a voice.
	 */
	voice?:(line:SpeechUtterance, voiced:VoicedLine)=>VoicedLine | undefined;
	/** Most lines whose voices are being made or wait to be, all speakers together: a line past them stays text. Default 4. */
	maxPending?:number;
	/** How fast every line is said, 1 the speech model's own pace. */
	speed?:number;
	/**
	 * The language every line is said in (`en`), where the speech model takes one. Default: its speaker's `language`
	 * mind setting (`withMind({ language })`) as its ISO 639-1 code; none for `English` and `Multilingual`, which the model says as it is.
	 */
	language?:string;
	/** Fields of the speech engine's own, sent with every line, under a speaker's own. */
	extra?:{ readonly [field:string]:unknown };
}

/** What text to speech's constructor hands the library besides a feature's own. */
export interface TTSFields<TEntity> extends FeatureFields<TEntity> {
	/** `line`'s voice as it is made, said as `manner` words it; undefined for a line said with none. */
	voice(line:SpeechUtterance, manner:string | undefined):Promise<SpeechAudio | undefined> | undefined;
}

function defaultVoice(line:SpeechUtterance, voiced:VoicedLine):VoicedLine | undefined {
	return line.isSpoken ? undefined : voiced;
}

/** `voice` as an object: a bare name is `{ voice }`. */
function asVoice(voice:string | SpeechVoice | undefined):SpeechVoice {
	return typeof voice === 'string' ? { voice } : voice ?? {};
}

/** `low` under `high`, field by field, and `extra` key by key; `instructions` joined, `low`'s first. */
function layered(low:SpeechVoice, high:SpeechVoice):SpeechVoice {
	const instructions = [low.instructions, high.instructions].filter(Boolean).join('. ');
	const extra = low.extra || high.extra ? { ...low.extra, ...high.extra } : undefined;
	return { ...low, ...defined(high), ...defined({ instructions: instructions || undefined, extra }) };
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

	/**
	 * `text` said aloud as `voice` says (a voice's name, or a {@link SpeechVoice}; default the model's first), over these
	 * options, or nothing when it cannot be: for a game's own use.
	 */
	public speak(text:string, voice?:string | SpeechVoice):Promise<SpeechAudio | undefined> {
		return this.isAvailable ? this.make({ ...layered(this.defaults(this.director.mindDefaults.language), asVoice(voice)), text }) : Promise.resolve(undefined);
	}

	/** What every line is sent with: these options' speed, language and extra, the language the speaker's mind speaks where these set none. */
	private defaults(spoken:Language | undefined):SpeechVoice {
		const language = this._options.language ?? (spoken === undefined || spoken === Language.English ? undefined : languageCode(spoken));
		return defined({ speed: this._options.speed, language, extra: this._options.extra });
	}

	private voiceLine(line:SpeechUtterance, manner:string | undefined):Promise<SpeechAudio | undefined> | undefined {
		const { runners } = internalsOf(this.director);
		const own = asVoice(runners.specs.get(line.speakerID)?.speechVoice);
		const defaults = this.defaults(runners.settingOf(line.speakerID, 'language'));
		const voiced:VoicedLine = { ...layered(layered(defaults, own), defined({ instructions: manner })), text: line.text };
		const asked = (this._options.voice ?? defaultVoice)(line, voiced);
		if (asked?.voice === undefined || !this.isAvailable || this._pending >= (this._options.maxPending ?? DEFAULT_MAX_PENDING)) {
			return undefined;
		}
		return this.make({ ...asked, speakerID: line.speakerID });
	}

	/** The voice for `req`, or nothing when it failed or took too long, after which the model rests unless it turned the line down. */
	private async make(req:Omit<SpeakRequest, 'model'>):Promise<SpeechAudio | undefined> {
		this._pending += 1;
		try {
			return await this.director.models.speak({ ...req, signal: AbortSignal.timeout(VOICE_TIMEOUT_MS) });
		}
		catch (err:unknown) {
			// One line the engine turned down (an unknown voice) says nothing of the engine: every other speaker goes on.
			if (!(err instanceof RefusedRequestError)) {
				this._restsUntil = performance.now() + REST_MS;
			}
			return undefined;
		}
		finally {
			this._pending -= 1;
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link TTSFeature}: `withTTS({ voice: (line, voiced) => (isNearPlayer(line.speakerID) ? voiced : undefined) })`. */
		withTTS(options?:TTSOptions):this;
		getTTS():TTSFeature<TEntity> | undefined;
	}
}
export function withTTS<TEntity>(this:ArcDirector<TEntity>, options:TTSOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(TTSFeature<TEntity>, () => new TTSFeature<TEntity>(), (tts) => tts.configure(options));
}
