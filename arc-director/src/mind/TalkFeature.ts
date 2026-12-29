import { sameWords, upperFirst, wordsOf } from '../text.js';
import { arcSteps, firstStep, type Arc, type ArcResult, type Step } from '../arc/arc-types.js';
import { argBase, groupTargets } from '../arc/stock-verbs.js';
import { sayToOf, type ArcRunner } from '../character/arc-runner.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { callEach } from '../director/director-types.js';
import { Feature, mannerText, type FeatureFields, type FeatureTick, type WatchKernels } from '../director/Feature.js';
import { textOf } from '../expr/eval.js';
import type { ExprVal } from '../expr/expr-types.js';
import type { Feeling } from '../character/feeling.js';
import { isRecord } from '../json.js';
import { idsIn, namedText, personOf, showNamingText, textSegments, parseTextWithIDs, showTextWithIDs, voiceOf, type NamingText, type TextWithIDs } from '../character/text-with-ids.js';
import { personSegments, showInPerson } from '../character/person.js';
import { wayBlocked } from '../world/geometry-kernels.js';
import { poseOf } from '../world/lookup.js';
import { noWayTo } from '../world/route.js';
import { approachOf } from '../world/mover.js';
import { Approach } from '../world/world-types.js';
import { cosToward, distance, showsFace } from '../world/vec.js';
import { Knows, type NameBook } from '../character/NameBook.js';
import type { Mind } from './mind.js';
import type { ArcFormat, HeldTurn, Manner, MindEvent, Sense, ToolSpec } from './mind-types.js';
import { SenseReading } from './SenseReading.js';
import { hand, internalsOf } from '../internals.js';
import { blockedAgainHint, echoHint, sayRangeHint } from './prompt.js';
import {
	addressees,
	DEFAULT_TALK_CONFIG,
	heardLine,
	isNamed,
	EchoHandling,
	SAY_TONES,
	secondsToSay,
	listenerNames,
	saidBy,
	saysLine,
	speechMentionsName,
	talkLine,
	uniqueNames,
	type Muffled,
	type RelayedLine,
	type RelayHearer,
	type SayTone,
	type SayToneDef,
	type SayResult,
	type SayTo,
	type SpeechUtterance,
	type TalkConfig,
	type TalkSense,
} from './talk.js';
import { compact, defined, getOrAdd, pickBy, sortBy, toMap, uniq } from '../utils/collections.js';
import { secondsOf, type SpeechAudio } from '../inference/speech-audio.js';
import type { TranscriptionOptions } from '../speech/STTFeature.js';
import { languageLine } from './language.js';

/** Lines kept to tell a repeat from something new. */
const SAID_CAP = 6;
/** Share of a new line's content words an earlier line already had that makes the new line old news. */
const REPEAT_OVERLAP = 0.8;
/** Lines each character made out that `heard(...)` asks of. */
const HEARD_CAP = 16;
/** Seconds a line made out stays `heard(...)`. */
const HEARD_WINDOW = 2;
/** Most of whom a mind heard over a relay earshot names. */
const HEARD_ON = 8;
/** Content words a line needs before it can be old news: one with fewer is never turned down. */
const REPEAT_MIN_WORDS = 2;
/** What an echo's mind is told. The line itself is left out, so a small model does not copy it back. */
const ECHO = 'not said again: they already heard you say that';
/** How squarely two characters must face each other to be talking face to face: within 45° of each other. */
const FACING = Math.SQRT1_2;
/** Seconds a way found or not stays the answer for a speaker and a listener: a streamed reply is checked at every word. */
const WAY_MEMO = 2;
/** Long words that carry no content of their own. */
const FILLER = new Set(['about', 'again', 'already', 'could', 'excuse', 'hello', 'might', 'perhaps', 'please', 'really', 'should', 'sorry', 'still', 'thank', 'thanks', 'their', 'there', 'these', 'those', 'where', 'which', 'while', 'would']);

/**
 * The content words of a line, to tell a repeat from something new however it is reworded. Each word is cut
 * to its first five letters, a crude stem that makes "lowering" and "lower" the same word.
 */
function gistOf(text:string):Set<string> {
	return new Set(text.toLowerCase().split(/[^a-z0-9]+/)
		.filter((w) => w.length >= 5 && !FILLER.has(w))
		.map((w) => w.slice(0, 5)));
}

/** A line a mind's voice said, with who heard it clearly. */
type SaidLine = { gist:Set<string>; text:string; heard:Set<string> };

/**
 * What a mind's voice said lately, and those lines said before its thought under way began (a reply's lines run as it is
 * written), whom its running arc asked something of, and the `verb id` pairs it found no way for.
 */
type Spoken = { said:SaidLine[]; saidBefore:SaidLine[]; replyTo:string[]; noWay:Set<string> };

/** `text` as `mind` reads it, in its own names. */
function shown(mind:Pick<Mind<unknown>, 'nameOf'>, text:NamingText):string {
	return showNamingText(text, (id) => mind.nameOf(id));
}

/** A label of the speaker's, as `TalkOptions.labelAloud` is asked to say it: whose it is, and whether it is said to them. */
export interface SpokenLabel { kind:'stranger' | 'voice' | 'figure'; addressed:boolean; speakerID:string; id:string }

/** {@link TalkOptions.labelAloud}'s default. */
function labelAloud({ kind, addressed }:SpokenLabel):string {
	return addressed ? (kind === 'stranger' ? 'stranger' : 'you there') : `that ${kind}`;
}

/** What `withTalk` takes: who is in range and how speakers and listeners act (its sense), and who hears every line. */
export interface TalkOptions extends TalkSense, Partial<TalkConfig> {
	/** Every line said, as it is said: a bubble, a voice. Adds a listener. */
	onSpoke?:(utterance:SpeechUtterance)=>void;
	/**
	 * Every line as each character in earshot made it out, minded or not, one call per listener: the player's own log
	 * of what they heard, a scripted listener with no model, a recording. `line.text` is display-ready, in that
	 * listener's names (the speaker `someone` when it cannot tell who spoke), its words muffled when `clarity` is
	 * `muffled`, its tone and feeling told as heard: `Old Bram shouts angrily to you: "Run!"`. Adds a listener; with none,
	 * nothing of it is worked out.
	 */
	onHeard?:(listenerID:string, line:Omit<SpeechUtterance, 'heardBy'> & { clarity:'clear' | 'muffled' })=>void;
	/** Tones of the host's own, by name (`growl: { says: 'growls', words: 0.3 }`). Adds to the stock ones ({@link SAY_TONES}) and those set before. */
	tones?:{ readonly [name:string]:SayToneDef };
	/**
	 * How a label the speaker's mind has for someone (`StrangerA`, `VoiceA`, `FigureA`) is said aloud, for it is no name
	 * anyone else knows: to the one it stands for, and of anyone else. Default: `stranger` / `that stranger`, `you there` /
	 * `that voice` / `that figure`. A game says it its own way (`the woman in red`), or in another language.
	 */
	labelAloud?:(label:SpokenLabel)=>string;
	/**
	 * The seconds a line takes to say, or a promise of them for a voice that knows only once it is made (speech
	 * synthesis): its `say` step lasts that long from then, in game time, so what follows it waits for the voice and a
	 * stopped arc cuts it short. Everyone in earshot hears the line as it is said. Default {@link secondsToSay}, from its
	 * syllables; `() => 0` ends the step as the line is said.
	 */
	lasts?:(utterance:SpeechUtterance)=>number | Promise<number>;
}

/** What talk's constructor hands the library besides a feature's own. */
export interface TalkFields<TEntity> extends FeatureFields<TEntity> {
	/** Listen through solo character `runner` while it is on no director (`soloCharacter`). */
	listen(runner:ArcRunner<TEntity>):void;
	/**
	 * Tell `line` to each of `hearers` over its relay, once each mind, by the clearest way: never to one who made out its
	 * words where it was said, nor muffled to one who heard it there. It wakes a mind as a line in the room does; lines
	 * meant for no one it listens through wait, at most `limit` a thought. Gives who made out its words.
	 */
	tellOver(line:RelayedLine, hearers:readonly RelayHearer[], limit:number, utterance?:SpeechUtterance):string[];
}

/**
 * NPC-to-NPC talk (`withTalk({ inRange, others, onSpoke })`): `say` reaches whoever the host says is in range, as a
 * `HeardSpeech` event for the mind that listens through them, and speakers and listeners face and approach (`face`, `approach`).
 * Every mind gets the `earshot` sense and tool, the sense ending in how its voice talks unasked (its spec's `talk`, else
 * `withTalk({ instructions })`; `TalkInstructions`); a reply's `say` to someone out of earshot with no way there, or a verb
 * toward someone it found no way to while the way is still blocked, goes back to it. Added to a director it listens
 * through the runners' minds; on its own, through the solo characters handed it ({@link TalkFields.listen}). The rules:
 * the README's Talk and map.
 */
export class TalkFeature<TEntity = unknown> extends Feature<TEntity> {
	/** The solo characters it listens through while on no director, by id. */
	private readonly _listeners = new Map<string, ArcRunner<TEntity>>();
	private readonly _muffled = new Map<string, Muffled[]>();
	/** Each speaker's last line, by {@link wordsOf}, where someone made out its words: one no one did may be said again. */
	private readonly _lastSaid = new Map<string, string>();
	/** The last {@link HEARD_CAP} lines each character made out, by {@link wordsOf}: who said them, when, and over what relay. */
	private readonly _heard = new Map<string, { speakerID:string; words:string; at:number; via?:string }[]>();
	/** How many relayed lines meant for no one it listens through each listener was told: what {@link overheardKey} counts. */
	private readonly _overheard = new WeakMap<ArcRunner<TEntity>, number>();
	/** When a line to no one in particular last woke each listener. */
	private readonly _wokeAt = new WeakMap<ArcRunner<TEntity>, number>();
	private readonly _minds = new WeakMap<Mind<TEntity>, Spoken>();
	/** What {@link recentWays} found, by speaker and listener, and when. */
	private readonly _recentWays = new Map<string, { at:number; why:NamingText | undefined }>();
	/** The line {@link spoke} is saying, by its speaker: the `say` that says it marks it `isSpoken`, as a step carries no mark. */
	private readonly _spokenAloud = new Map<string, string>();
	private readonly _onSpoke:((utterance:SpeechUtterance)=>void)[] = [];
	private readonly _onHeard:NonNullable<TalkOptions['onHeard']>[] = [];
	private _labelAloud:NonNullable<TalkOptions['labelAloud']> = labelAloud;
	private _lasts:NonNullable<TalkOptions['lasts']> = (utterance) => secondsToSay(utterance.text);
	private readonly _tones = new Map<string, SayToneDef>(Object.entries(SAY_TONES));
	public readonly config:TalkConfig = { ...DEFAULT_TALK_CONFIG };

	private _sense:TalkSense;

	constructor(options:TalkOptions) {
		super();
		this._sense = options;
		this.configure(options);
		hand(this, {
			listen: (runner) => {
				this._listeners.set(runner.id, runner);
			},
			tellOver: (line, hearers, limit, utterance) => this.tellOver(line, hearers, limit, utterance),
		} satisfies Omit<TalkFields<TEntity>, keyof FeatureFields<TEntity>>);
	}

	/** Who is in range, and how speakers and listeners face and approach (`TalkSense`). */
	public get sense():TalkSense {
		return this._sense;
	}

	/** Talk through this sense from now on; the config it names is set, its tones added, and its listener added once. */
	public configure({ onSpoke, onHeard, tones, labelAloud, lasts, ...options }:TalkOptions):this {
		this._labelAloud = labelAloud ?? this._labelAloud;
		this._lasts = lasts ?? this._lasts;
		const config = Object.keys(DEFAULT_TALK_CONFIG);
		// A second call adds to the first, as every `with*` does: `withTalk({ onSpoke })` keeps the range given before.
		this._sense = { ...this._sense, ...pickBy(options, (value, key) => !config.includes(key) && value !== undefined) } as TalkSense;
		Object.assign(this.config, pickBy(options, (value, key) => config.includes(key) && value !== undefined));
		if (onSpoke && !this._onSpoke.includes(onSpoke)) {
			this._onSpoke.push(onSpoke);
		}
		if (onHeard && !this._onHeard.includes(onHeard)) {
			this._onHeard.push(onHeard);
		}
		Object.entries(tones ?? {}).forEach(([name, tone]) => this._tones.set(name, tone));
		if (tones && this.attached) {
			this.verbsChanged();
		}
		return this;
	}

	public override readonly order = 40;

	public override install():void {
		this.director.withSenses((s) => s.add('earshot', this.earshot)).withTools((t) => t.add('earshot', this.tool));
	}

	/** `say`'s `as` is one of the tones registered, stock and the host's, in its help and its reply schema alike. */
	public override verbsChanged():void {
		this.director.verbs.argNames('say', 'as', [...this._tones.keys()]);
	}

	/** What the tone `as` names is, plainly (none) without one or for a name no tone has. */
	private toneOf(as?:SayTone):SayToneDef | undefined {
		return as === undefined ? undefined : this._tones.get(as);
	}

	/** The feeling character `id` shows as it speaks, where there are feelings. */
	private feelingOf(id:string):Feeling | undefined {
		return this.attached ? this.director.getFeelings()?.of(id) : undefined;
	}

	/**
	 * How a line is said in a tone `as` and a `feeling`, in every feature's words (`Feature.manner`): `shouts angrily`; none
	 * said plainly. A relay it came over is told apart.
	 */
	private mannerOf({ as, feeling }:Manner):string | undefined {
		const how = defined({ as, feeling });
		return mannerText(this.attached ? internalsOf(this.director).features : [this], how) || undefined;
	}

	/** A line said in a tone, said so: `Wolf (growls, to you): …`. */
	public override manner(turn:Manner):string | undefined {
		return this.toneOf(turn.as)?.says;
	}

	public override afterMoves({ now }:FeatureTick):void {
		this.tick(now);
	}

	/**
	 * Each listener by a character it listens through: on a director, the runner whose mind thinks for each of them
	 * (`ArcRunner.owner`). A collective listens through each of its characters, and hears each line once, from whichever
	 * heard it best.
	 */
	private listeners():[string, ArcRunner<TEntity>][] {
		if (!this.attached) {
			return [...this._listeners];
		}
		return [...this.director.characters(), ...this.director.collectives(), ...this.director.gamemasters()].flatMap((runner) => (runner.owner ? [[runner.id, runner.owner] as [string, ArcRunner<TEntity>]] : []));
	}

	/** A character it listens through, or a host-facing name that `names()` maps back to one (`Herbalist` for Fern). */
	private listenerFor(id:string):ArcRunner<TEntity> | undefined {
		const listeners = this.listeners();
		return listeners.find(([key]) => key === id)?.[1]
			?? (id.trim() ? listeners.find(([key]) => sameWords(key, id) || listenerNames(this.sense, key).some((n) => sameWords(n, id)))?.[1] : undefined);
	}

	/** `id` as `observerID`'s mind names it. */
	private label(observerID:string, id:string):string {
		return this.listenerFor(observerID)?.mind?.nameOf(id) ?? id;
	}

	/** Ids currently close enough to talk to `speakerID`: every character, for one with no body. */
	public nearby(speakerID:string):string[] {
		if (this.bodiless(speakerID)) {
			return this.director.characters().map((c) => c.id).filter((id) => id !== speakerID);
		}
		return this.sense.others(speakerID).filter((id) => id && id !== speakerID && this.sense.inRange(speakerID, id));
	}

	/**
	 * Whether `id` speaks with no body (a gamemaster's narration): never out of range, its words reach whom it names, else
	 * everyone the host lets hear it, and no one turns to it. How it is shown is the host's (`onSpoke`). It hears, from
	 * anywhere, what is said to it by name (a player's request to the gamemaster).
	 */
	private bodiless(id:string):boolean {
		return this.attached && internalsOf(this.director).runners.rows.get(id)?.runner.embodied === false;
	}

	/**
	 * Why `hearer` did not hear `speakerID`'s line: out of earshot. A speaker with no mind (a thing) is not who reads it, so
	 * it is named, with what came of it: `Bram is not in earshot of Cage, so nothing reached Bram`.
	 */
	private outOfEarshot(speakerID:string, hearer:string):NamingText {
		const speaker = this.attached ? internalsOf(this.director).runners.rows.get(speakerID)?.runner : undefined;
		return speaker && !speaker.mind ? (named) => `${named(hearer)} is not in earshot of ${named(speakerID)}, so nothing reached ${named(hearer)}` : (named) => `${named(hearer)} is not in earshot`;
	}

	/**
	 * Whether `listenerID` would make out `speakerID`'s words said `as` a tone, not just hear them muffled, where they
	 * stand; for a relay (`addRelays`), whether it takes them in.
	 */
	public clear(speakerID:string, listenerID:string, as?:SayTone):boolean {
		const relays = this.relays();
		return this.clearHere(speakerID, listenerID, as) || (!!relays && internalsOf(relays).takesIn(speakerID, listenerID));
	}

	/**
	 * Where `speakerID` says a line to `to` from: near them where they are in talking range, seen, or never heard over a
	 * relay; else at the relay it heard them over (`addRelays`), whoever holds its far end now.
	 */
	public whereToSay(speakerID:string, to:string):string {
		const relays = this.relays();
		const relay = relays && internalsOf(relays).relayFor(speakerID, to);
		return relay === undefined || (relay !== to && (this.inRangeHere(speakerID, to) || this.director.getSight()?.sees(speakerID, to) === true)) ? to : relay;
	}

	/** Whether `speakerID` may say a line to `listenerID` where they stand: one of them has no body, or the host has them in range. */
	private inRangeHere(speakerID:string, listenerID:string):boolean {
		return this.bodiless(speakerID) || this.bodiless(listenerID) || this.sense.inRange(speakerID, listenerID);
	}

	/** Whether `listenerID` would make out `speakerID`'s words said `as` a tone where they stand, with no relay. */
	private clearHere(speakerID:string, listenerID:string, as?:SayTone):boolean {
		return this.heardAs(speakerID, listenerID, as) === 'words';
	}

	/** The relays (`addRelays`), where there are any. */
	private relays():ReturnType<ArcDirector<TEntity>['getRelays']> {
		return this.attached ? this.director.getRelays() : undefined;
	}

	/** How `listenerID` hears a line `speakerID` says `as` a tone: the host's `heardAs`, else hearing's, else every word. */
	private heardAs(speakerID:string, listenerID:string, as?:SayTone):'words' | 'muffled' | undefined {
		if (this.bodiless(speakerID) || this.bodiless(listenerID)) {
			return 'words';
		}
		const hearing = this.hearing();
		return this.sense.heardAs ? this.sense.heardAs(speakerID, listenerID, as) : hearing ? hearing.speech(speakerID, listenerID, this.toneOf(as)) : 'words';
	}

	/** Hearing, where there is a world for it to measure lines in. */
	private hearing():ReturnType<ArcDirector<TEntity>['getHearing']> {
		return this.attached && this.director.world ? this.director.getHearing() : undefined;
	}

	/**
	 * Whether character `from` can tell who `id` is: it makes them out by sight now (or nothing sees), or they spoke
	 * within hearing of its `mind` lately, a voice it can answer by its name for that voice ({@link NameBook.hear}).
	 */
	private canTell(from:string, id:string, mind?:Mind<TEntity>):boolean {
		return this.sees(from, id) || !!mind?.memory.heardFrom(id);
	}

	/** Whether `from` makes `id` out by sight now; where nothing sees, yes. */
	private sees(from:string, id:string):boolean {
		return !this.attached || this.director.getSight()?.sees(from, id) !== false;
	}

	/** `id` in talking range of `mind`'s voice, as it names them: by sight while it makes them out, else by their voice. */
	private nameIn(mind:Mind<TEntity>, id:string):string {
		return mind.nameOf(this.sees(mind.thinkThread(), id) ? id : voiceOf(id));
	}

	/**
	 * `spoken` with each label of `book`'s (the speaker's) as it is said aloud ({@link TalkOptions.labelAloud}): no one else
	 * knows it. `StrangerA, meet Joe.` said to StrangerA is `Stranger, meet Joe.`; capitalized where a sentence starts.
	 */
	private aloud(speakerID:string, spoken:string, book:NameBook, targets:readonly string[]):string {
		return spoken.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (word:string, at:number) => {
			const label = book.labelOf(word);
			if (!label) {
				return word;
			}
			const said = this._labelAloud({ ...label, addressed: targets.includes(label.id), speakerID });
			return /(^|[.!?])\s*$/.test(spoken.slice(0, at)) ? upperFirst(said) : said;
		});
	}

	/** `line`, by id from the words of the speaker whose book is `book`, as `listener` takes it (`AcquaintanceFields.hearsay`). */
	private saidTo(listener:ArcRunner<TEntity>, line:TextWithIDs, book:NameBook | undefined):TextWithIDs {
		const acquaintance = this.attached ? this.director.getAcquaintance() : undefined;
		const hears = listener.mind?.persona.names;
		return acquaintance && hears && book ? internalsOf(acquaintance).hearsay(line, book, hears) : line;
	}

	/**
	 * Whether `from` sees `id`'s face: makes them out by sight while they face it (or which way they face is unknown).
	 * Where nothing sees, yes.
	 */
	private seesFace(from:string, id:string):boolean {
		const world = this.attached && this.director.getSight() ? this.director.world : undefined;
		const [them, me] = world ? [poseOf(world, id), poseOf(world, from)] : [];
		return this.sees(from, id) && (!them || !me || showsFace(them.facing, them.point, me.point));
	}

	/**
	 * Whether `from` sees `id` speak, so the voice it hears is theirs: their face as they do, or any of them it makes out
	 * where `book` can tell who they are on sight, as one knows a friend from behind.
	 */
	private seesSpeak(from:string, id:string, book:NameBook):boolean {
		return this.seesFace(from, id) || (book.tells(id) && this.sees(from, id));
	}

	/**
	 * What each mind that hears `speakerID` (through `heardBy`), and each of its characters that does, makes of the voice
	 * ({@link NameBook.hear}): its own character's, always theirs; another's, tied to their look where it sees them speak
	 * ({@link seesSpeak}), and to their name where the line introduces them (`introduced`) and that one made out the words
	 * (`clear`); others the line introduces, it learns by name where it also sees their face. What each mind is to be told
	 * of a name it learned, once, after the line (`AcquaintanceFields.learning`).
	 */
	private place(speakerID:string, heardBy:readonly string[], clear:(id:string)=>boolean = () => false, introduced:readonly string[] = []):(()=>void)[] {
		const acquaintance = this.attached ? this.director.getAcquaintance() : undefined;
		const tells:(()=>void)[] = [];
		const hear = (book:NameBook, by:readonly string[], own:boolean, learner:string):(()=>void)[] => {
			const heard = by.filter(clear);
			const learn = ():Knows[] => book.hear(speakerID, { face: own || by.some((id) => this.seesSpeak(id, speakerID, book)), named: !own && heard.length > 0 && introduced.includes(speakerID) });
			if (!acquaintance) {
				learn();
				return [];
			}
			// Others it introduces: whoever made out the words, and sees their face, learns their name, tied to it.
			const others = introduced.filter((other) => other !== speakerID && !by.includes(other) && heard.some((id) => this.seesFace(id, other)));
			return compact([
				internalsOf(acquaintance).learning(learner, book, speakerID, learn),
				...others.map((other) => internalsOf(acquaintance).learning(learner, book, other, () => book.learn(other, [Knows.Name, Knows.Look]))),
			]);
		};
		for (const listener of uniq(heardBy.map((id) => this.listenerFor(id)))) {
			const its = heardBy.filter((id) => this.listenerFor(id) === listener);
			// A character no mind listens through is no one's own.
			const own = !!listener && this.listenerFor(speakerID) === listener;
			if (listener?.mind) {
				tells.push(...hear(listener.mind.persona.names, its, own, listener.id));
			}
			for (const id of its) {
				const persona = (this.attached ? this.director.character(id) : this._listeners.get(id))?.persona;
				if (persona && persona !== listener?.mind?.persona) {
					hear(persona.names, [id], own, id);
				}
			}
		}
		return tells;
	}

	/** Who of `nearby` (in talking range of `mind`'s voice) it can tell, and how many more it cannot make out, in words. */
	private named(mind:Mind<TEntity>, nearby:readonly string[]):{ known:string[]; strangers:string[] } {
		const known = nearby.filter((id) => !this.attached || this.canTell(mind.thinkThread(), id, mind));
		const n = nearby.length - known.length;
		return { known, strangers: n === 0 ? [] : [n === 1 ? 'someone you cannot make out' : `${n} people you cannot make out`] };
	}

	/**
	 * Whether `say` would deliver, without speaking: whoever it is `to` in range. A line to no one in particular is always
	 * said, `isUnheard` where no one is in earshot to hear it.
	 */
	public canSay(speakerID:string, to?:SayTo):{ ok:boolean; reason?:string; nearby:string[]; isUnheard?:boolean } {
		const check = this.sayCheck(speakerID, to);
		return { ...check, reason: check.reason && showNamingText(check.reason, (id) => this.label(speakerID, id)) };
	}

	/** As {@link canSay}, its reason naming by id. */
	private sayCheck(speakerID:string, to?:SayTo):{ ok:boolean; reason?:NamingText; nearby:string[]; isUnheard?:boolean } {
		const nearby = this.nearby(speakerID);
		const targets = addressees(to);
		if (targets.includes(speakerID)) {
			return { ok: false, reason: 'talking to yourself', nearby };
		}
		// A line to no one in particular is said, heard or not: what comes after it goes on.
		if (targets.length === 0) {
			return { ok: true, nearby, ...nearby.length === 0 ? { isUnheard: true } : {} };
		}
		const mind = this.attached ? this.director.character(speakerID)?.mind : undefined;
		const world = this.attached ? this.director.world : undefined;
		const relays = this.relays();
		for (const name of targets) {
			const relay = relays && internalsOf(relays).relayFor(speakerID, name);
			// One of the cast is someone, though the world finds no body for them now (parked far off).
			if (world && relay === undefined && !internalsOf(this.director).runners.rows.has(name) && world.find(name) === undefined) {
				return { ok: false, reason: (named) => `there is no ${named(name)}`, nearby };
			}
			const here = this.inRangeHere(speakerID, name);
			// Into a relay, a line goes to whoever it heard on it, as far as it knows.
			if (!here && relay === undefined) {
				return { ok: false, reason: this.outOfEarshot(speakerID, name), nearby };
			}
			if (here && mind && !this.bodiless(name) && !this.canTell(mind.thinkThread(), name, mind)) {
				return { ok: false, reason: `no one you can make out here answers to ${mind.persona.names.peek(name) ?? name}; get closer first`, nearby };
			}
		}
		return { ok: true, nearby };
	}

	/** `speakerID` says `text`, to `to` or whomever it addresses, at game time `timestamp` (default now). */
	public say(speakerID:string, text:string, to?:SayTo, timestamp = this.attached ? this.director.time : 0, as?:SayTone):SayResult {
		const spoken = text.trim();
		if (!spoken) {
			return { status: 'failed', verb: 'say', reason: 'nothing to say' };
		}
		const check = this.sayCheck(speakerID, to);
		if (!check.ok) {
			return { status: 'failed', verb: 'say', reason: check.reason };
		}
		const parrot = this.parrot(speakerID, spoken);
		if (parrot) {
			return { status: 'failed', verb: 'say', reason: parrot };
		}
		const isSpoken = this._spokenAloud.get(speakerID) === spoken;
		this._spokenAloud.delete(speakerID);
		const targets = addressees(to ?? this.addressee(speakerID, timestamp));
		const heardBy = this.hearers(speakerID, targets, as);
		// Asked before anyone turns to anyone for this line.
		const facing = heardBy.filter((id) => this.faceToFace(speakerID, id));
		const tone = this.toneOf(as);
		const feeling = this.feelingOf(speakerID);
		const how = { ...tone ? { as } : {}, ...feeling ? { feeling } : {} };
		// Kept by id from the speaker's words once: each listener hears its own names, a screen the speaker's.
		const book = this.attached ? internalsOf(this.director).runners.rows.get(speakerID)?.runner.mind?.persona.names : undefined;
		// A voice's name stays a word: said aloud, it names no one the listener could tell.
		const line = book ? parseTextWithIDs(this.aloud(speakerID, spoken, book, targets), (word) => [book.idOf(word)].find((id) => id === undefined || personOf(id) === id)) : [spoken];
		const display = (id:string):string => book?.display(id) ?? id;
		const utterance:SpeechUtterance = {
			speakerID, text: showTextWithIDs(line, display), segments: () => textSegments(line, display), to: targets.length > 1 ? targets : targets[0], heardBy, timestamp, ...how, ...isSpoken ? { isSpoken } : {},
		};
		// Voiced once, before anyone is told of it: every listener shares the one clip.
		const tts = this.attached ? this.director.getTTS() : undefined;
		const audio = tts && internalsOf(tts).voice(utterance, this.mannerOf(how));
		if (audio) {
			utterance.audio = audio;
		}
		this.attend(speakerID, targets, heardBy);
		const clearness = toMap(heardBy, (id) => id, (id) => this.clearHere(speakerID, id, as));
		// Whom the line introduces, its speaker or others it points out: whoever makes out the words learns their names.
		const acquaintance = this.attached ? this.director.getAcquaintance() : undefined;
		const introduced = acquaintance ? internalsOf(acquaintance).introduced(speakerID, spoken, targets) : [];
		const tells = this.place(speakerID, heardBy, (id) => clearness.get(id) === true, introduced);
		callEach('onSpoke', this._onSpoke, [utterance], this.attached ? (entry) => this.director.log(entry) : undefined);
		const clearly:string[] = [];
		const reached = new Set<ArcRunner<TEntity>>();
		// Clear hearers first, so a mind listening through several characters takes the clearest.
		for (const id of sortBy(heardBy, (id) => Number(clearness.get(id)), 'desc')) {
			const clear = clearness.get(id) === true;
			if (clear && id !== speakerID) {
				clearly.push(id);
			}
			if (this._onHeard.length > 0 && id !== speakerID) {
				this.tellHeard(id, utterance, line, spoken, clear);
			}
			const listener = this.listenerFor(id);
			if (!listener || reached.has(listener) || saidBy(listener, speakerID)) {
				continue;
			}
			reached.add(listener);
			const names = this.namesFor(listener);
			const mentioned = speechMentionsName(spoken, names.ours);
			const addressed = isNamed(targets, names.you);
			const said = this.saidTo(listener, line, book);
			const heard = heardLine(voiceOf(speakerID), said, addressed, targets, clear, mentioned, this.mannerOf(how));
			// Said to any of its characters, it is meant for this mind, though only its voice is "you".
			const meant = addressed || mentioned || isNamed(targets, names.ours) || !!tone?.wakes || facing.includes(id);
			// Its characters that heard it as this one did, clearly or muffled, and its speaker, when it is one of them and the
			// line is clear: what others caught of it muffled is never what it said.
			const knownBy = [...clear && this.listenerFor(speakerID) === listener ? [speakerID] : [], ...heardBy.filter((other) => other !== speakerID && clearness.get(other) === clear && this.listenerFor(other) === listener)];
			this.hear(listener, knownBy, speakerID, targets, heard, this.wakes(listener, meant, targets, clear, timestamp), timestamp, clear ? { speakerID, to: targets, text: said, ...how } : undefined);
			if (!clear && this.config.rehear > 0) {
				getOrAdd(this._muffled, id, () => []).push({ speakerID, spoken, said: line, targets, until: timestamp + this.config.rehear, ...how });
			}
		}
		// Told after the line that taught it.
		tells.forEach((tell) => tell());
		const relays = this.relays();
		const relayed = relays ? internalsOf(relays).carry({ speakerID, spoken, said: line, targets, timestamp, heardBy, clearly: [...clearly], ...how }, utterance, tone?.words) : [];
		this.hearing()?.spoke(speakerID, spoken, tone);
		const words = wordsOf(spoken);
		// A line no one made out is no repeat: said again, it may yet be heard.
		if (clearly.length > 0 || relayed.length > 0) {
			this._lastSaid.set(speakerID, words);
		}
		else {
			this._lastSaid.delete(speakerID);
		}
		clearly.forEach((id) => this.keepHeard(id, { speakerID, words, at: timestamp }));
		// Who it was for and could not make out the words, so the speaker knows the line did not land.
		const muffled = (targets.length > 0 ? targets : heardBy.filter((id) => this.sense.addresses?.(speakerID, id) ?? true)).filter((id) => id !== speakerID && heardBy.includes(id) && !clearly.includes(id) && !relayed.includes(id));
		const reason = (name:(id:string)=>string):string => {
			const names = (ids:string[]):string => ids.map(name).join(', ');
			const said = targets.length > 0 ? `to ${names(targets)}` : clearly.length > 0 ? `heard by ${names(clearly)}` : check.isUnheard ? 'no one in earshot heard it' : 'no one made out the words';
			return muffled.length > 0 ? `${said}; too far for ${names(muffled)} to make out the words: get closer` : said;
		};
		// A voiced line lasts as long as its clip, from when it is made; one already said into a microphone, no time.
		const lasts = audio ? audio.then((clip) => (clip ? secondsOf(clip) : this._lasts(utterance))) : isSpoken ? 0 : this._lasts(utterance);
		return { status: 'ok', verb: 'say', reason, heard: [...clearly, ...relayed.filter((id) => !clearly.includes(id))], to: targets, lasts };
	}

	/**
	 * A line `speakerID` spoke aloud, said as that character's `say` step, as a typed line is: to whom `to` names, else as
	 * talk addresses a line to no one in particular. `audio` is written down by `withSTT` as `options` say over its own;
	 * words the game already has (a platform's dictation) skip that. Its result, or why it could not be said: no words made
	 * out, or none at all. Ends at once, with nothing said, when the game takes the line (`STTOptions.transcribed`). Throws
	 * without `withSTT` for a clip, or for a speaker the director does not have.
	 */
	public async spoke(speakerID:string, audio:SpeechAudio | string, { to, as, ...options }:TranscriptionOptions & { to?:SayTo; as?:SayTone } = {}):Promise<SayResult> {
		const stt = this.attached ? this.director.getSTT() : undefined;
		if (!stt && typeof audio !== 'string') {
			throw new Error('ArcDirector: spoke needs withSTT');
		}
		const transcript = typeof audio === 'string' ? { text: audio } : await stt!.transcribe(audio, speakerID, options);
		if (transcript === undefined) {
			return { status: 'failed', verb: 'say', reason: 'your words could not be made out' };
		}
		const { text } = transcript;
		const heard = { speakerID, text, ...defined({ to, as }) };
		const line = text.trim() ? (stt ? internalsOf(stt).transcribed(heard, transcript) : heard) : undefined;
		if (!text.trim() || !line) {
			return text.trim() ? { status: 'stopped', verb: 'say', reason: 'the game took the line' } : { status: 'failed', verb: 'say', reason: typeof audio === 'string' ? 'nothing to say' : 'no words were heard' };
		}
		const runner = internalsOf(this.director).runners.rows.get(line.speakerID)?.runner;
		if (!runner) {
			throw new Error(`ArcDirector: no character '${line.speakerID}'`);
		}
		const said = line.text.trim();
		this._spokenAloud.set(line.speakerID, said);
		try {
			return await runner.perform({ verb: 'say', args: { text: said, ...defined({ to: line.to, as: line.as }) } }, runner.body, true);
		}
		finally {
			if (this._spokenAloud.get(line.speakerID) === said) {
				this._spokenAloud.delete(line.speakerID);
			}
		}
	}

	/**
	 * An offer `speakerID` makes aloud (`offer`), told as `event`: to whom it is `to`, else to everyone who makes out its
	 * words. It wakes them as a line would ({@link wakes}): one to them at once, an open one at most once a cooldown.
	 */
	public offered(speakerID:string, to:string | undefined, event:MindEvent, timestamp = this.attached ? this.director.time : 0):void {
		const targets = to === undefined ? [] : [to];
		const reached = new Set<ArcRunner<TEntity>>();
		const hearers = to === undefined ? this.hearers(speakerID, []).filter((id) => this.clearHere(speakerID, id)) : targets;
		// Said aloud: its speaker by voice, as a line names them; whom it is about stays who they are.
		const tells = this.place(speakerID, hearers);
		const text:NamingText = (name) => showNamingText(event.text, (id) => name(id === speakerID ? voiceOf(id) : id));
		const who = event.who ?? uniq(idsIn(namedText(event.text)));
		for (const id of hearers) {
			const listener = this.listenerFor(id);
			if (listener?.mind && !reached.has(listener) && !saidBy(listener, speakerID)) {
				reached.add(listener);
				// Every character of its that heard it.
				const knownBy = hearers.filter((other) => this.listenerFor(other) === listener);
				listener.mind.pushEvent({ ...event, text, who, knownBy, timestamp, major: this.wakes(listener, targets.length > 0, targets, true, timestamp) });
			}
		}
		tells.forEach((tell) => tell());
	}

	/**
	 * Whom `speakerID`'s line to no one in particular is said to (`TalkConfig.replyWindow`): whoever it last heard say
	 * something lately, still in earshot, else the only one in earshot; no one when neither, or it could not say it to them.
	 */
	private addressee(speakerID:string, now:number):string | undefined {
		const nearby = this.nearby(speakerID);
		const last = this.lastHeardHere(speakerID);
		const to = last && now - last.at < this.config.replyWindow && nearby.includes(last.speakerID) ? last.speakerID : nearby.length === 1 ? nearby[0] : undefined;
		return to && this.sayCheck(speakerID, to).ok ? to : undefined;
	}

	/**
	 * Whether a line wakes `listener` (`TalkConfig`): at once when it is `meant` for it (to it, naming it, in a tone that
	 * wakes, or face to face); one to no one in particular, heard `clear`ly, at most once a cooldown; one to others, never.
	 */
	private wakes(listener:ArcRunner<TEntity>, meant:boolean, targets:readonly string[], clear:boolean, now:number):boolean {
		if (meant) {
			return true;
		}
		if (targets.length > 0 || !clear || now - (this._wokeAt.get(listener) ?? -Infinity) < this.config.untargetedWakeCooldown) {
			return false;
		}
		this._wokeAt.set(listener, now);
		return true;
	}

	/** Whether `a` and `b` stand within `TalkConfig.faceToFaceRange` of each other, each facing the other: talking to each other. */
	private faceToFace(a:string, b:string):boolean {
		const world = this.attached && this.config.faceToFaceRange > 0 ? this.director.world : undefined;
		const [pa, pb] = world ? [poseOf(world, a), poseOf(world, b)] : [];
		return !!pa?.facing && !!pb?.facing && distance(pa.point, pb.point) <= this.config.faceToFaceRange
			&& cosToward(pa.facing, pa.point, pb.point) >= FACING && cosToward(pb.facing, pb.point, pa.point) >= FACING;
	}

	/**
	 * `onHeard` for character `id`, if the library knows it: `utterance` as it made it out, in its names, `line` (what
	 * was `spoken`, by id) told as it heard it, clearly or not, as its mind is told; `over` a relay, how it came.
	 */
	private tellHeard(id:string, { heardBy, ...said }:SpeechUtterance, line:TextWithIDs, spoken:string, clear:boolean, over?:TextWithIDs):void {
		const runner = this.attached ? this.director.character(id) : this._listeners.get(id);
		if (!runner) {
			return;
		}
		const { speakerID } = said;
		const targets = addressees(said.to);
		const own = this.namesOf([id]);
		const heard = heardLine(voiceOf(speakerID), line, isNamed(targets, own), targets, clear, speechMentionsName(spoken, own), this.mannerOf(said), over);
		const thinker = runner.owner ?? runner;
		// A mind's book names the voice; with none, a voice is someone unless it sees them.
		const shown = (who:string):string | undefined => (thinker.mind || personOf(who) === who ? who : this.sees(id, speakerID) ? speakerID : undefined);
		const name = (who:string, start:boolean):string => {
			const as = shown(who);
			return as === undefined ? (start ? 'Someone' : 'someone') : thinker.persona.names.display(as);
		};
		const made = { ...said, text: showInPerson(heard, (who) => who === id, name), segments: () => personSegments(heard, (who) => who === id, name), clarity: clear ? 'clear' as const : 'muffled' as const };
		callEach('onHeard', this._onHeard, [id, made], this.attached ? (entry) => this.director.log(entry) : undefined);
	}

	/** Deliver muffled lines in full to listeners who came close enough. On a director, every tick does. */
	public tick(now:number):void {
		for (const [id, list] of this._muffled) {
			const keep = list.filter((row) => {
				if (now >= row.until) {
					return false;
				}
				const listener = this.listenerFor(id);
				if (listener && saidBy(listener, row.speakerID)) {
					return false;
				}
				if (!listener || !this.clearHere(row.speakerID, id, row.as)) {
					return !!listener;
				}
				const names = this.namesFor(listener);
				const addressed = isNamed(row.targets, names.you);
				const meant = addressed || isNamed(row.targets, names.ours) || speechMentionsName(row.spoken, names.ours) || !!this.toneOf(row.as)?.wakes || this.faceToFace(row.speakerID, id);
				this.keepHeard(id, { speakerID: row.speakerID, words: wordsOf(row.spoken), at: now });
				const acquaintance = this.attached ? this.director.getAcquaintance() : undefined;
				const book = this.attached ? this.director.character(row.speakerID)?.mind?.persona.names : undefined;
				const tells = this.place(row.speakerID, [id], () => true, acquaintance ? internalsOf(acquaintance).introduced(row.speakerID, row.spoken, row.targets) : []);
				const said = this.saidTo(listener, row.said, book);
				const text = saysLine(voiceOf(row.speakerID), said, row.targets, ', now clear', this.mannerOf(row));
				this.hear(listener, [id], row.speakerID, row.targets, text, this.wakes(listener, meant, row.targets, true, now), now, { speakerID: row.speakerID, to: row.targets, text: said, ...row.as ? { as: row.as } : {}, ...row.feeling ? { feeling: row.feeling } : {} });
				tells.forEach((tell) => tell());
				return false;
			});
			if (keep.length > 0) {
				this._muffled.set(id, keep);
			}
			else {
				this._muffled.delete(id);
			}
		}
	}

	/** Why `spoken` would only parrot: `speakerID`'s own last line again, or the last line it heard. None while `repeats`. */
	private parrot(speakerID:string, spoken:string):NamingText | undefined {
		const rule = this.config.repeats;
		if (rule === true) {
			return undefined;
		}
		const words = wordsOf(spoken);
		const heard = this.lastHeardHere(speakerID);
		const flagged = !words
			? undefined
			: this._lastSaid.get(speakerID) === words
				? 'you already said this, and it was heard: saying it again changes nothing, it was not wrong. You are not a parrot: say something new, or nothing. Remember, actions speak louder than words.'
				: heard?.words === words && heard.speakerID !== speakerID
					? (name:(id:string)=>string) => `${name(heard.speakerID)} just said this, and it was heard: saying it again changes nothing, it was not wrong. You are not a parrot: say something of your own, or nothing. Remember, actions speak louder than words.`
					: undefined;
		const verdict = flagged && typeof rule === 'function' ? rule(speakerID, spoken) : false;
		return verdict === true ? undefined : typeof verdict === 'string' ? verdict : flagged;
	}

	/** Keeps `line` as one character `id` made out, the last {@link HEARD_CAP}. */
	private keepHeard(id:string, line:{ speakerID:string; words:string; at:number; via?:string }):void {
		const lines = getOrAdd(this._heard, id, () => []);
		lines.push(line);
		lines.splice(0, lines.length - HEARD_CAP);
	}

	/** The last line character `id` made out where it stands, not over a relay: whom its next line answers. */
	private lastHeardHere(id:string):{ speakerID:string; words:string; at:number } | undefined {
		return this._heard.get(id)?.filter((line) => line.via === undefined).at(-1);
	}

	/**
	 * `heard(Aldous, "wolves")`: whether `runner`, or any character it listens through, made out in the last
	 * {@link HEARD_WINDOW} seconds a line each name said or came over, holding each string's words. A string names someone
	 * where it is one of the cast or a relay; else it is words.
	 */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		const isName = (id:string):boolean => internalsOf(this.director).runners.rows.has(id) || !!this.relays()?.getRelay(id);
		const idsOf = (arg:ExprVal):string[] => (arg.kind === 'entity' ? [arg.value.id] : arg.kind === 'list' ? arg.value.flatMap(idsOf) : [personOf(runner.mind?.persona.names.resolve(textOf(arg)) ?? textOf(arg))]);
		const heard = (args:ExprVal[]):boolean => {
			const keys = args.map((arg) => ({ ids: idsOf(arg), isName: arg.kind !== 'string' || isName(idsOf(arg)[0]), words: wordsOf(textOf(arg)) }));
			const ears = [runner.id, ...this.listeners().filter(([, owner]) => owner === runner).map(([id]) => id)];
			return ears.some((id) => (this._heard.get(id) ?? []).some((line) => this.director.time - line.at <= HEARD_WINDOW
				&& keys.every((key) => (key.isName ? key.ids.includes(line.speakerID) || key.ids.includes(line.via ?? '') : ` ${line.words} `.includes(` ${key.words} `)))));
		};
		return { functions: { heard: (args) => ({ kind: 'bool', value: heard(args) }) } };
	}

	/** The names a line uses when it is for `listener`: any character it listens through (`ours`), or its voice (`you`). */
	private namesFor(listener:ArcRunner<TEntity>):{ ours:string[]; you:string[] } {
		const listening = this.listeners().filter(([, m]) => m === listener).map(([id]) => id);
		return { ours: this.namesOf([listener.id, ...listening]), you: this.namesOf([listener.voice.id, listener.id]) };
	}

	/** `ids` and every name the host gives them (`names`). */
	private namesOf(ids:string[]):string[] {
		return uniqueNames(ids.flatMap((id) => [id, ...listenerNames(this.sense, id)]));
	}

	/**
	 * Tell `listener`'s mind a line its characters `knownBy` heard, kept by id as the library keeps it; one with a `key`
	 * takes the place of a waiting one with the same key.
	 */
	private hear(listener:ArcRunner<TEntity>, knownBy:string[], speakerID:string, targets:string[], text:TextWithIDs, major:boolean, timestamp:number, turn?:HeldTurn, key?:string):void {
		if (listener.mind) {
			internalsOf(listener.mind).hold({ kind: 'HeardSpeech', text, who: [speakerID, ...targets], knownBy, tags: ['speech'], major, timestamp, remember: true, turn, ...key === undefined ? {} : { key } });
		}
	}

	/** See {@link TalkFields.tellOver}. */
	private tellOver(line:RelayedLine, hearers:readonly RelayHearer[], limit:number, utterance?:SpeechUtterance):string[] {
		const { speakerID, spoken, said, timestamp, as, feeling } = line;
		// A line said to a relay is to no one in particular at the far end.
		const targets = line.targets.filter((id) => !this.relays()?.getRelay(id));
		const how = defined({ as, feeling });
		const book = this.attached ? internalsOf(this.director).runners.rows.get(speakerID)?.runner.mind?.persona.names : undefined;
		const display = (id:string):string => book?.display(id) ?? id;
		const told = utterance ?? { speakerID, text: showTextWithIDs(said, display), segments: () => textSegments(said, display), to: targets.length > 1 ? targets : targets[0], heardBy: line.heardBy, timestamp, ...how };
		const acquaintance = this.attached ? this.director.getAcquaintance() : undefined;
		const introduced = acquaintance ? internalsOf(acquaintance).introduced(speakerID, spoken, targets) : [];
		// Who made it out where it was said is not told again; who heard it there muffled is told only a clearer line.
		const skips = (id:string, clear:boolean):boolean => line.clearly.includes(id) || (!clear && line.heardBy.includes(id));
		const skipsMind = (listener:ArcRunner<TEntity>, clear:boolean):boolean => line.heardBy.some((id) => this.listenerFor(id) === listener && skips(id, clear));
		const clearly:string[] = [];
		const reached = new Set<ArcRunner<TEntity>>();
		for (const { listenerID: id, via, isClear: clear, over } of sortBy(hearers, (hearer) => Number(hearer.isClear), 'desc')) {
			if (id === speakerID || skips(id, clear)) {
				continue;
			}
			if (clear) {
				clearly.push(id);
				this.keepHeard(id, { speakerID, words: wordsOf(spoken), at: timestamp, via });
			}
			if (this._onHeard.length > 0) {
				this.tellHeard(id, { ...told, via }, said, spoken, clear, over);
			}
			const listener = this.listenerFor(id);
			if (!listener || reached.has(listener) || saidBy(listener, speakerID) || skipsMind(listener, clear)) {
				continue;
			}
			reached.add(listener);
			const names = this.namesFor(listener);
			const mentioned = speechMentionsName(spoken, names.ours);
			const addressed = isNamed(targets, names.you);
			const meant = addressed || mentioned || isNamed(targets, names.ours);
			if (!meant && limit <= 0) {
				continue;
			}
			const heard = this.saidTo(listener, said, book);
			const text = heardLine(voiceOf(speakerID), heard, addressed, targets, clear, mentioned, this.mannerOf(how), over);
			const knownBy = hearers.filter((other) => other.isClear === clear && this.listenerFor(other.listenerID) === listener && !skips(other.listenerID, clear)).map((other) => other.listenerID);
			const tells = this.place(speakerID, [id], () => clear, introduced);
			this.hear(listener, knownBy, speakerID, targets, text, this.wakes(listener, meant, targets, clear, timestamp), timestamp, clear ? { speakerID, to: targets, text: heard, ...how, via } : undefined, meant ? undefined : this.overheardKey(listener, limit));
			tells.forEach((tell) => tell());
		}
		return clearly;
	}

	/** The key of a relayed line not meant for `listener`'s mind: the newest `limit` of them wait for its next thought. */
	private overheardKey(listener:ArcRunner<TEntity>, limit:number):string {
		const n = this._overheard.get(listener) ?? 0;
		this._overheard.set(listener, n + 1);
		return `overheard ${n % limit}`;
	}

	/**
	 * Who hears a line `speakerID` says `as` a tone: in range, let by the host's `hears`, and not drowned or out of earshot.
	 * A line said to those with no body alone (a player's request to the gamemaster) is said out of the world: no one near overhears it.
	 */
	private hearers(speakerID:string, targets:string[], as?:SayTone):string[] {
		const nearby = targets.length > 0 && targets.every((id) => this.bodiless(id)) ? [] : this.nearby(speakerID);
		const allow = this.sense.hears;
		// One it is said to over a relay alone hears it there, not here.
		return [...nearby, ...targets.filter((name) => !nearby.includes(name) && this.inRangeHere(speakerID, name))]
			.filter((id) => (!allow || allow(speakerID, id)) && (id === speakerID || this.heardAs(speakerID, id, as) !== undefined));
	}

	/**
	 * Whom a line is to (everyone who heard it, when to no one) and its speaker turn to each other, but one it reaches only
	 * over a relay; others who heard it, to the speaker.
	 */
	private attend(speakerID:string, targets:readonly string[], heardBy:readonly string[]):void {
		for (const id of targets.length > 0 ? targets.filter((target) => this.inRangeHere(speakerID, target)) : heardBy) {
			this.oneWay(speakerID, id);
			this.oneWay(id, speakerID);
		}
		for (const id of targets.length > 0 ? heardBy.filter((other) => !targets.includes(other)) : []) {
			this.oneWay(id, speakerID);
		}
	}

	private oneWay(who:string, toward:string):void {
		if (!who || !toward || who === toward || this.bodiless(who) || this.bodiless(toward)) {
			return;
		}
		this.sense.face?.(who, toward);
		this.sense.approach?.(who, toward);
	}

	// ---- Each mind's half ----

	/** Who a mind's voice can talk to now. Never news: what is said comes as events, and the rest is how to talk and in what language. */
	public readonly earshot:Sense<TEntity> = (body, mind) => (mind.voice.embodied ? new SenseReading([this.earshotText(mind), this.talkOf(mind), languageLine(mind.setting('language'))].filter(Boolean).join('\n'), []) : undefined);

	/** How its voice talks unasked: its own {@link TalkStyle}, else the director's instructions; none without either. */
	private talkOf(mind:Mind<TEntity>):string | undefined {
		return talkLine(this.attached ? internalsOf(this.director).runners.specs.get(mind.thinkThread())?.talk : undefined, this.config.instructions);
	}

	public get tool():ToolSpec<TEntity> {
		return {
			description: 'Who is in range right now. Who you can say(to) is this list. Pass to to check one name before you arc a `say`. Out of range: error, no speech; get closer first. Omit to to list everyone in range.',
			parameters: { type: 'object', additionalProperties: false, properties: { to: { type: 'string' } } },
			offered: (mind) => mind.voice.embodied,
			handler: (body, args, mind) => {
				const to = isRecord(args) && typeof args.to === 'string' ? args.to.trim() : '';
				const { known, strangers } = this.named(mind, this.nearby(mind.thinkThread()));
				const nearby = [...known.map((id) => this.nameIn(mind, id)), ...strangers];
				if (!to) {
					return nearby.length > 0 ? nearby : 'No one in talking range.';
				}
				const check = this.canSay(mind.thinkThread(), mind.persona.names.resolve(to));
				return check.ok ? { ok: true, inRange: true, nearby } : { error: check.reason, inRange: false, nearby };
			},
		};
	}

	/** Its last verb found no way: the same verb toward the same one is refused while the way stays blocked. */
	public override promptPart(mind:Mind<TEntity>):undefined {
		const spoken = this.spoken(mind);
		const { verb, unreachable } = mind.lastResult ?? {};
		if (verb && unreachable) {
			spoken.noWay.add(`${verb} ${unreachable}`);
		}
		spoken.saidBefore = spoken.said;
		return undefined;
	}

	public override replyCheck(mind:Mind<TEntity>, arc:Arc, format:ArcFormat):{ reason:string; hint:string } | undefined {
		const say = this.unreachableSay(mind, arc);
		if (say) {
			return { reason: say.reason, hint: sayRangeHint(say.reason, say.nearby, format) };
		}
		const again = this.blockedAgain(mind, arc);
		if (again !== undefined) {
			return { reason: again, hint: blockedAgainHint(again, format) };
		}
		const echo = arcSteps(arc).find((step) => step.verb === 'say' && !groupTargets(step, mind.voice.verbs)
			// Against the lines said before this thought only: the reply's own lines have run as it was written.
			&& this.echoHandling(mind, step, this.spoken(mind).saidBefore) === EchoHandling.Repair);
		return echo ? { reason: ECHO, hint: echoHint(ECHO, format) } : undefined;
	}

	/**
	 * How `step`, a `say` of `mind`'s voice, is handled as an echo ({@link EchoHandling}): a line whose content words
	 * mostly repeat one of `lines` that everyone it is meant for (the addressees, or everyone in earshot) heard clearly. None
	 * when it is no echo: telling someone new or adding something is no repeat.
	 */
	private echoHandling(mind:Mind<TEntity>, step:Step, lines:readonly SaidLine[]):EchoHandling | undefined {
		const text = String(step.args.text ?? '').trim();
		const gist = gistOf(text);
		const meantFor = gist.size >= REPEAT_MIN_WORDS ? [sayToOf(step.args) ?? this.nearby(mind.thinkThread())].flat() : [];
		const isEcho = meantFor.length > 0 && lines.some((line) => [...gist].filter((w) => line.gist.has(w)).length / gist.size >= REPEAT_OVERLAP
			&& meantFor.every((id) => line.heard.has(id)));
		const rule = this.config.echoes;
		return !isEcho ? undefined : typeof rule === 'function' ? rule(mind.thinkThread(), text) : rule;
	}

	/**
	 * `step`, a `say`, as `runner` says it (`ArcRunner.speak`). An echo ({@link echoHandling}) is not said: its step fails,
	 * or succeeds with {@link EchoHandling.Skip}, and its mind is told why. It keeps each line it says in its conversation.
	 */
	public async speak(runner:ArcRunner<TEntity>, step:Step):Promise<SayResult> {
		const mind = runner.isVoice ? runner.mind! : undefined;
		const text = String(step.args.text ?? '').trim();
		const handling = mind && this.echoHandling(mind, step, this.spoken(mind).said);
		if (handling !== undefined) {
			return { status: handling === EchoHandling.Skip ? 'ok' : 'failed', verb: 'say', reason: `${ECHO}. Act on it, or say something new` };
		}
		const said = await runner.speak(step);
		// The step lasts as long as the line takes to say; stopped meanwhile, the line was still said.
		const seconds = said.status === 'ok' ? await said.lasts : undefined;
		const voiced = seconds ? await runner.execute?.({ verb: 'wait', args: { seconds } }, runner.body) : undefined;
		const result:SayResult = { ...said, ...seconds === undefined ? {} : { lasts: seconds }, ...voiced && voiced.status !== 'ok' ? { status: voiced.status } : {} };
		// Kept by the mind it speaks for once the line is said: the one it spoke for may have gone meanwhile (its own mind, as
		// `think_for_yourself` ended), and what that one held moved to the mind that thinks for it now.
		const keeper = runner.isVoice ? runner.mind : undefined;
		if (keeper && said.status === 'ok' && text) {
			const spoken = this.spoken(keeper);
			spoken.said = [...spoken.said, { gist: gistOf(text), text, heard: new Set(result.heard ?? []) }].slice(-SAID_CAP);
			const as = typeof step.args.as === 'string' ? step.args.as : undefined;
			const feeling = this.feelingOf(keeper.thinkThread());
			keeper.memory.noteConversation({ speakerID: keeper.thinkThread(), to: result.to ?? [], text,...as ? { as } : {}, ...feeling ? { feeling } : {} });
		}
		return result;
	}

	/** A finished step of `voice`'s that asks other characters something (`VerbDef.reply`): its arc's end waits for their answer. */
	public noteReply(voice:ArcRunner<TEntity>, step:Step):void {
		// A line to a group, like one to no one, waits for no answer.
		if (!voice.verbs.get(step.verb)?.reply || groupTargets(step, voice.verbs)) {
			return;
		}
		const replyTo = this.spoken(voice.mind!).replyTo;
		const people = otherCharacters(voice, this);
		for (const [key, arg] of Object.entries(voice.verbs.get(step.verb)?.args ?? {})) {
			const id = step.args[key];
			if (argBase(arg.kind) === 'id' && typeof id === 'string' && id !== voice.id && people.has(id) && !replyTo.includes(id)) {
				replyTo.push(id);
			}
		}
	}

	/** `voice`'s arc waits for no answer: a new one began, or what asked ran beside its program. */
	public forgetReplies(voice:ArcRunner<TEntity>):void {
		this.spoken(voice.mind!).replyTo = [];
	}

	/** After `voice`'s arc, unless it was stopped, it waits for whoever it asked something of and is still in earshot. */
	public async awaitReplies(voice:ArcRunner<TEntity>, result:ArcResult):Promise<void> {
		const spoken = this.spoken(voice.mind!);
		// A narrator holds its arc for no one's answer.
		const asked = result.status === 'stopped' || this.bodiless(voice.id) ? [] : spoken.replyTo;
		const near = asked.length > 0 ? new Set(this.nearby(voice.id)) : undefined;
		const who = asked.filter((id) => near!.has(id));
		spoken.replyTo = [];
		if (who.length > 0 && voice.execute) {
			await voice.execute({ verb: 'wait', args: { seconds: 20, reply: who.length === 1 ? who[0] : who } }, voice.body);
		}
	}

	/** In earshot is not in reach (across a river) or clear (a mumble); unmarked, the voice walks into the river or talks to no avail. */
	private earshotText(mind:Mind<TEntity>):string {
		const voiceID = mind.thinkThread();
		const { known, strangers } = this.named(mind, this.nearby(voiceID));
		const ways = this.ways(voiceID, known);
		const names = [...known.map((id, i) => {
			const blocked = ways?.[i];
			const marks = [
				!this.clearHere(voiceID, id) && 'too far to make out your words',
				blocked !== undefined && (blocked ? `unreachable, blocked on the way: ${shown(mind, blocked)}` : 'unreachable'),
			].filter(Boolean);
			return marks.length > 0 ? `${this.nameIn(mind, id)} (${marks.join('; ')})` : this.nameIn(mind, id);
		}), ...strangers];
		// Where the world can tell whether there is a way, say(to) walks up to them first.
		const walks = ways !== undefined;
		const over = this.overText(mind);
		if (mind.compact) {
			// Only what this host does differently: say(to) cannot walk up to anyone.
			const range = names.length > 0 ? `In talking range: ${names.join(', ')}.` : 'No one in talking range.';
			return compact([range, walks ? undefined : 'say(to) only those names.', over]).join(' ');
		}
		if (names.length === 0) {
			return compact([walks ? 'No one in talking range. say(to) walks up to them first.' : 'No one in talking range. say(to) will fail until you are closer.', over]).join(' ');
		}
		return compact([walks
			? `In talking range: ${names.join(', ')}. say(to) walks up to them first. Far-off speech is muffled.`
			: `In talking range: ${names.join(', ')}. say(to) only those names; get closer to anyone else first. Far-off speech is muffled.`, over]).join(' ');
	}

	/**
	 * A sentence for each relay that takes in `mind`'s voice here or that it heard anyone over: how a line goes over it, and
	 * whom it heard on it (never who else listens), the last {@link HEARD_ON}: `Charm1 is open: all you say here goes over it,
	 * so say(to=Kell) needs no walk. Heard on it: Kell.` None when there are none.
	 */
	private overText(mind:Mind<TEntity>):string | undefined {
		const relays = this.relays();
		return (relays ? internalsOf(relays).relaysOf(mind.thinkThread()) : []).map(({ via, ids, takesIn, isPushToTalk }) => {
			const names = ids.slice(-HEARD_ON).map((id) => this.nameIn(mind, id));
			const relay = mind.nameOf(via);
			const heard = names.length > 0 ? ` Heard on it: ${names.join(', ')}.` : '';
			const last = names.at(-1);
			return (!takesIn
				? `${relay}: say(to=${relay}) walks up to it first.`
				: isPushToTalk
					? `${relay} is push-to-talk: only say(to=${relay})${last ? ` or say(to=${last})` : ''} goes over it.`
					: `${relay} is open: all you say here goes over it${last ? `, so say(to=${last}) needs no walk` : ''}.`) + heard;
		}).join(' ') || undefined;
	}

	/** Why the arc's first step would fail again: the same verb toward someone it found no way to, asked of the live world, so a lowered bridge lets it through. */
	private blockedAgain(mind:Mind<TEntity>, arc:Arc):string | undefined {
		const head = firstStep(arc);
		const noWay = this.spoken(mind).noWay;
		for (const arg of Object.values(head?.args ?? {})) {
			const id = typeof arg === 'string' ? arg : '';
			const key = `${head?.verb} ${id}`;
			if (!noWay.has(key)) {
				continue;
			}
			const [why] = this.ways(mind.thinkThread(), [id]) ?? [];
			if (why === undefined) {
				noWay.delete(key);
				continue;
			}
			return shown(mind, noWayTo((name) => name(id), why));
		}
		return undefined;
	}

	/** Why the arc's first step, a `say` to someone, cannot reach them, with who is in earshot: out of earshot is only a walk away, unless there is no way there. */
	private unreachableSay(mind:Mind<TEntity>, arc:Arc):{ reason:string; nearby:string[] } | undefined {
		const head = firstStep(arc);
		if (head?.verb !== 'say') {
			return undefined;
		}
		const aimed = mind.voice.aimGroup(head);
		// A group is not refused here: running, it speaks to whoever of them it can, or says why it cannot.
		if ('status' in aimed || groupTargets(aimed, mind.voice.verbs)) {
			return undefined;
		}
		const voiceID = mind.thinkThread();
		const to = sayToOf(aimed.args);
		const check = this.canSay(voiceID, to);
		if (check.ok) {
			return undefined;
		}
		const { known, strangers } = this.named(mind, check.nearby);
		const nearby = [...known.map((id) => this.nameIn(mind, id)), ...strangers];
		const ids = [to ?? []].flat();
		const world = this.attached ? this.director.world : undefined;
		// Where the game has it say it from here, out of earshot it fails as it is; where it refuses going there, with why.
		const approach = world && ids.length > 0 && !ids.includes(voiceID) ? approachOf(world, voiceID, 'say', to!) : undefined;
		if (approach !== undefined) {
			return { reason: approach === Approach.FromHere ? check.reason ?? 'not in earshot' : shown(mind, approach), nearby };
		}
		const ways = to !== undefined && !ids.includes(voiceID) ? this.recentWays(voiceID, ids) : undefined;
		if (ways) {
			const i = ways.findIndex((why) => why !== undefined);
			return i < 0 ? undefined : { reason: shown(mind, noWayTo((name) => name(ids[i]), ways[i]!)), nearby };
		}
		return { reason: check.reason ?? 'not in earshot', nearby };
	}

	/** {@link ways}, each answer kept for {@link WAY_MEMO} seconds: a route search can take long in a large built world. */
	private recentWays(from:string, ids:readonly string[]):(NamingText | undefined)[] | undefined {
		const now = this.attached ? this.director.time : 0;
		for (const [key, { at }] of this._recentWays) {
			if (now - at >= WAY_MEMO || now < at) {
				this._recentWays.delete(key);
			}
		}
		const keyOf = (id:string):string => `${from}
${id}`;
		const asked = ids.filter((id) => !this._recentWays.has(keyOf(id)));
		const found = asked.length > 0 ? this.ways(from, asked) : [];
		if (!found) {
			return undefined;
		}
		asked.forEach((id, i) => this._recentWays.set(keyOf(id), { at: now, why: found[i] }));
		return ids.map((id) => this._recentWays.get(keyOf(id))!.why);
	}

	/** Why there is no way from `from` to each of `ids` (`wayBlocked`), one look for all; unknown while it is on no director. */
	protected ways(from:string, ids:readonly string[]):(NamingText | undefined)[] | undefined {
		const world = this.attached ? this.director.world : undefined;
		return !this.attached ? undefined : world ? wayBlocked(world, from, ids) : ids.map(() => undefined);
	}

	private spoken(mind:Mind<TEntity>):Spoken {
		const spoken = this._minds.get(mind) ?? { said: [], saidBefore: [], replyTo: [], noWay: new Set<string>() };
		this._minds.set(mind, spoken);
		return spoken;
	}
}

/** Living characters besides the one acting: the catalog's `others`, and anyone talk can address. */
function otherCharacters<TEntity>(voice:ArcRunner<TEntity>, talk:TalkFeature<TEntity>):Set<string> {
	const listed = voice.catalog?.()?.names.get('others');
	const seen = listed?.kind === 'list' ? listed.value.flatMap((row) => (row.kind === 'entity' ? [row.value.id] : [])) : [];
	return new Set([...seen, ...talk.sense.others(voice.id)].filter((id) => id && id !== voice.id));
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link TalkFeature}: `withTalk({ inRange, others, face, onSpoke, onHeard, rehear: 5 })`. */
		withTalk(options:TalkOptions):this;
		getTalk():TalkFeature<TEntity> | undefined;
	}
}
export function withTalk<TEntity>(this:ArcDirector<TEntity>, options:TalkOptions):ArcDirector<TEntity> {
	return this.configureFeature(TalkFeature<TEntity>, () => new TalkFeature<TEntity>(options), (talk) => talk.configure(options));
}
