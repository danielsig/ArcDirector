import type { SightClause } from '../perception/perception-types.js';
import { isRecord, type JsonValue } from '../json.js';
import { SenseReading } from './SenseReading.js';
import { cosine, keptText, mergeTags, nameTags, restsOnFact, union, type Meaning, type MemoryRecord, type MemoryStore, type RestsOn } from '../memory/store.js';
import { seeded } from '../random.js';
import { idsIn, joinTextWithIDs, namedText, readTextWithIDs, parseTextWithIDs, showTextWithIDs, type NamingText, type TextWithIDs } from '../character/text-with-ids.js';
import { hand, internalsOf } from '../internals.js';
import { ago, nothingRecalled } from './prompt.js';
import type { Mind, MindJSON } from './mind.js';
import type { HeldEvent, HeldTurn, Manner, TurnDraft } from './mind-types.js';
import { feelingsIn, type FeelingLevels, type Mood } from '../character/feeling.js';
import { centroid, dot, sub, unit } from '../world/vec.js';
import type { Vec } from '../world/world-types.js';
import { showInPerson, writerToID } from '../character/person.js';
import { avg, compact, groupBy, range, sortBy, sumBy, uniq } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';

const RECENT_CAP = 8;
/** Most things it is told changed in one thought. */
const MAX_CHANGES = 3;
const RECENT_SUMMARY_MAX = 600;
const RECENT_SEPARATOR = '; ';
/** Most memories recall shows, however short: those it fits by length are taken from these. */
const RECALL_ROWS = 16;
/** The most of `recallLetters` the memories kept in mind take ({@link MemoryHooks.keptInMind}): recall has the rest. */
const HELD_SHARE = 0.5;
const BARE_RESULT = new Set(['ok', 'failed', 'stopped']);
/** Thoughts a muffled line stays in short-term memory. */
const MUFFLED_THOUGHTS = 2;
const SEEN = 'seen:';
/** The tag of a sighting of a thing found gone from where it was seen. */
const GONE = 'gone';
/**
 * Memories of nothing in particular: how close what a mind perceives comes to them, on average, is where a memory's
 * meaning starts to count ({@link Meaning}). It puts every embedding model on one scale.
 */
const PLAIN_MEMORIES = ['I remember an ordinary day.', 'I once walked down a road.', 'I met someone at the market once.', 'I used to live in a house.', 'I sold something to a man once.', 'I talked with a friend.'];

/** `text` on one line: its runs of space as one, none at either end. */
function tidy(text:TextWithIDs):TextWithIDs {
	const out = text.map((part, i) => (i % 2 === 1 ? part : part.replace(/\s+/g, ' ')));
	out[0] = out[0].trimStart();
	out[out.length - 1] = out[out.length - 1].trimEnd();
	return out;
}

/** A recent line, by id, the game time of what it tells, the characters that know it, and the fact it rests on. */
interface KeptLine { text:TextWithIDs; at:number; knownBy:string[]; restsOn?:RestsOn }

/** A recent line as a save keeps it. */
export interface KeptLineJSON { text:JsonValue; at:number; knownBy:string[]; restsOn?:RestsOn }

/** A turn of the conversation, the game time it was said, and the characters that heard it. */
interface KeptTurn extends HeldTurn {
	at:number;
	knownBy:string[];
}

/** The folded summary's lines with `overflow` added, the oldest whole lines dropped past the cap. */
function foldRecent(prev:readonly KeptLine[], overflow:readonly KeptLine[]):KeptLine[] {
	const lines = [...prev, ...overflow].map((line) => ({ ...line, text: tidy(line.text) })).filter((line) => showTextWithIDs(line.text).length > 0);
	let letters = sumBy(lines, (line) => showTextWithIDs(line.text).length + RECENT_SEPARATOR.length) - RECENT_SEPARATOR.length;
	while (lines.length > 1 && letters > RECENT_SUMMARY_MAX) {
		letters -= showTextWithIDs(lines.shift()!.text).length + RECENT_SEPARATOR.length;
	}
	return lines;
}

function lineToJSON({ text, at, knownBy, restsOn }:KeptLine):KeptLineJSON {
	return { text: [...text], at, knownBy: [...knownBy], ...restsOn ? { restsOn } : {} };
}

function lineFromJSON({ text, at, knownBy, restsOn }:KeptLineJSON):KeptLine {
	return { text: readTextWithIDs(text), at, knownBy: [...knownBy], ...restsOn ? { restsOn } : {} };
}

/**
 * One quarter of the context window, in letters. English runs about 4 letters a token, so this is
 * `contextTokens / 4 * 4`. An unknown window is unlimited. 0 shows none.
 */
export function conversationCapFor(contextTokens:number | undefined):number {
	if (contextTokens === undefined || !Number.isFinite(contextTokens)) {
		return Number.POSITIVE_INFINITY;
	}
	if (contextTokens <= 0) {
		return 0;
	}
	return Math.floor(contextTokens / 4 * 4);
}

/** The `query` of `recall`'s `args`, `''` without one. */
export function recallQuery(args:unknown):string {
	return isRecord(args) && typeof args.query === 'string' ? args.query : '';
}

/** A result that says nothing past how it went (`ok`, `wait: 5s`), its verb aside. */
function isBareResult(text:string):boolean {
	const t = text.trim().toLowerCase().replace(/^\w+: /, '');
	return !t || BARE_RESULT.has(t) || /^\d+s$/.test(t);
}

/** What only its mind can tell its memory: the events it holds, who is the mind itself, and what embeds a memory. */
export interface MemoryHooks {
	/** The events it holds for its next thought. */
	events():readonly HeldEvent[];
	isSelf(id:string):boolean;
	/** Who knows what only the mind did or decided: its voice, which writes its notes, then its owner. */
	ownKnowers():string[];
	/** The collective it thinks for, whose words for itself (`we`) its notes keep as its id. */
	group():string | undefined;
	/** Whether character `id` has fallen, so it is no longer worth remembering where it was last seen. */
	hasFallen(id:string):boolean;
	controls(id:string):boolean;
	embed():((texts:string[])=>Promise<number[][]>) | undefined;
	/** The vectors of {@link PLAIN_MEMORIES}, each feeling's memories (`FeelingDef.memories`) and each interest (`PersonaSpec.interests`), by text. */
	vectors():Map<string, number[]>;
	/** Character `id`'s mood (`FeelingFeature.moodOf`): its voice's, or one of its collective's characters'. */
	moodOf(id:string):Mood | undefined;
	/** Its character `id` feels each of `levels` that much more (`FeelingFeature.stir`): what a memory that comes back stirs. */
	stir(id:string, levels:FeelingLevels):void;
	/** How a turn was said, in words (`growls angrily`), or `''` plainly. */
	manner(turn:Manner):string;
	/** Which memories its features keep in mind now (`Feature.keptInMind`); none where they keep none. */
	keptInMind():((record:MemoryRecord)=>boolean) | undefined;
}

/**
 * What a mind's memory hands its mind (`internalsOf`): taking events in (by default all it holds for its next thought),
 * each once, and whether it took one in, which a thought that ends well drops.
 */
export interface MindMemoryFields<TEntity> {
	absorb(events?:readonly HeldEvent[]):void;
	absorbed(event:HeldEvent):boolean;
	/** Takes from `from` what character `id` knows of its recent lines and conversation; `from` keeps what others of its still know. */
	adopt(from:MindMemory<TEntity>, id:string):void;
	/** Its thought ended well: each sighting keeps the state it saw, so a thought that fails is told the change again. */
	commitSeen():void;
	/** It forgets what rests on `fact`, now that it is so no more: its recent lines of it, and its memories. */
	forgetRestingOn(fact:RestsOn):void;
}

/** `id`'s part of `lines`, taken out: what only it knew goes, what others knew too stays known by them. */
export function takeOut<T extends { knownBy:string[] }>(lines:readonly T[], id:string):{ taken:T[]; left:T[] } {
	const taken = lines.filter((line) => line.knownBy.includes(id));
	const left = lines.flatMap((line) => {
		const rest = line.knownBy.filter((who) => who !== id);
		return !line.knownBy.includes(id) ? [line] : rest.length > 0 ? [{ ...line, knownBy: rest }] : [];
	});
	return { taken, left };
}

/**
 * Whether `line` is one of `held` again, the same text at the same time (and `alike`), come a second way: a waiting
 * event or a line moved back from a mind that thought for one of its characters for a while. Then its knowers join it.
 */
function joinHeld<T extends { text:TextWithIDs; at:number; knownBy:string[] }>(held:readonly T[], line:T, alike:(had:T)=>boolean = ():boolean => true):boolean {
	const shown = showTextWithIDs(line.text);
	const had = held.find((old) => old.at === line.at && alike(old) && showTextWithIDs(old.text) === shown);
	if (had) {
		had.knownBy = union(had.knownBy, line.knownBy);
	}
	return had !== undefined;
}

/** `records` newest first, as recall shows them: a small model acts on the first it reads, so what is current comes first. */
function newestFirst<T extends { timestamp:number }>(records:readonly T[]):T[] {
	return sortBy(records, (r) => r.timestamp, 'desc');
}

/** The tag of every "last saw" memory of `id`. */
export function seenTag(id:string):string {
	return SEEN + id;
}

/** Whom a "last saw" memory is of; undefined for any other memory. */
function seenID(record:MemoryRecord):string | undefined {
	return record.tags.find((tag) => tag.startsWith(SEEN) && tag.length > SEEN.length)?.slice(SEEN.length);
}

/** Every "last saw" memory its holders know, found without reading the rest. */
function sightingsIn(memory:MemoryStore):MemoryRecord[] {
	return internalsOf(memory).tagged('seen');
}

/** `seer`'s own sightings in `memory` of things that are no character, where it saw each, as far as it knows still there. */
export function placedSightings(memory:MemoryStore, seer:string):{ id:string; at:Vec; record:MemoryRecord }[] {
	return sightingsIn(memory).flatMap((record) => {
		const id = seenID(record);
		const own = record.knownBy.length === 1 && record.knownBy[0] === seer;
		return id && own && record.at && !record.tags.includes(GONE) ? [{ id, at: record.at, record }] : [];
	});
}

/** A part of what a sense shows that is news when it changes: `key`, what it is compared by, under its sense's name; `text`, as it reads. */
interface NewsPart {
	key:string;
	text:string;
}

/**
 * The news sense `name` gives in `value`: a reading's parts as written ({@link SenseReading}); a plain value's sentences
 * or lines (an object's fields), numbers aside.
 */
function newsOf(name:string, value:JsonValue | SenseReading):NewsPart[] {
	if (value instanceof SenseReading) {
		return value.news.map((text) => ({ key: `${name}:${text}`, text }));
	}
	const texts = typeof value === 'string'
		? value.split(/(?<=[.!?])\s+|\n/)
		: isRecord(value) ? Object.entries(value).map(([field, v]) => `${field}: ${typeof v === 'string' ? v : JSON.stringify(v)}`) : [JSON.stringify(value)];
	return texts.map((text) => text.trim()).filter(Boolean).map((text) => ({ key: `${name}:${numbersAside(text)}`, text }));
}

/** `text` with each number, and the plural of the word after it, as one: `1 pace` and `3 paces` read `# pace`. */
function numbersAside(text:string):string {
	return text.replace(/\d+(?:\.\d+)?(?:(\s*[a-z]+?)s?\b)?/gi, (whole:string, unit:string | undefined) => `#${unit ?? ''}`);
}

/** `seer`'s own last sighting of `id` in `memory`: the one only it knows. */
export function ownSighting(memory:MemoryStore, id:string, seer:string):MemoryRecord | undefined {
	return internalsOf(memory).tagged(seenTag(id)).find((r) => r.knownBy.length === 1 && r.knownBy[0] === seer);
}

/** What a look showed beside its clauses ({@link MindMemory.sighted}), each thing by id. */
export interface Sighted {
	/** How much each thing before the mind should bring its memories to mind. */
	salience?:ReadonlyMap<string, number>;
	/** The state each thing was seen in (`SeenObject.state`). */
	states?:ReadonlyMap<string, { readonly [key:string]:string }>;
	/** Where each thing that is no character was seen. */
	points?:ReadonlyMap<string, Vec>;
	/** Sightings of things the look now shows nothing of, where it makes out clearly the spot they were seen at. */
	gone?:readonly MemoryRecord[];
}

/**
 * A memory that comes back stirs what it was felt with this strongly, by its weight (half, at weight 1). By meaning alone
 * (no `MemoryRecord.felt`), by the square of how far it leans toward each feeling, so the faint lean every memory has by
 * meaning stirs next to nothing and only one plainly of a feeling stirs it enough to show.
 */
const STIR = 0.5;
/**
 * Where a memory starts coming to mind more readily for being like its mind's interests (plain memories 0, the interest
 * lines 1), and where twice as readily. Everything with meaning leans their way a little, so the bar sits above that lean:
 * most memories of an interest pass it and few others do.
 */
const CARES_FROM = 0.45;
const CARES_FULL = 0.65;

/** How strong `levels` are together: the length of their vector. */
function strengthOf(levels:FeelingLevels | undefined):number {
	return Math.hypot(...feelingsIn(levels).map(([, level]) => level));
}

/** How much more readily a memory naming each one comes to mind, by id: 1 plus what it feels toward them (`toward`), summed. */
function bondsOf(toward:ReadonlyMap<string, FeelingLevels>):{ [name:string]:number } {
	return Object.fromEntries([...toward].map(([id, levels]) => [id, 1 + sumBy(feelingsIn(levels), ([, level]) => level)]));
}

/** How memories lean toward a mind's mood and what it cares about: what tints what comes to mind, and what it stirs. */
export interface MemoryLens {
	/** How much more readily `record` comes to mind unbidden (1: no more). */
	boost(record:MemoryRecord):number;
	/** What `record` stirs as it comes back in each of the mind's characters who holds it, by id. */
	stirs(record:MemoryRecord):ReadonlyMap<string, FeelingLevels>;
	/** How much more readily a memory naming each one comes to mind, by id ({@link bondsOf}). */
	bonds:{ readonly [name:string]:number };
}

/** A memory as a prompt shows it: in the mind's names. */
export interface ShownMemory extends Omit<MemoryRecord, 'text' | 'segments'> {
	text:string;
}

/** What a prompt shows of a mind's memory: what it recalls, its recent lines and their summary, the conversation. */
export interface MemoryLines { recalled:ShownMemory[]; recent:string[]; recentSummary:string; conversation:string[] }

/**
 * A mind's memory and conversation: its recent lines, Current Conversation, the sightings and facts it keeps in its
 * persona's long-term memory, and what it recalls for a prompt. Every mind has one (`mind.memory`). Long-term memory
 * is its persona's view of the runners' pool, by who knows each record, so nothing is copied when a character joins or
 * leaves a collective; what it holds for the moment moves with the character (`adopt`). Each mind reads it in its own
 * names, itself as "you".
 */
export class MindMemory<TEntity = unknown> {
	private _recent:KeptLine[] = [];
	private _recentSummary:KeptLine[] = [];
	/** Its recent lines that are speech it could not make out: who said each, and how many more thoughts it stays. */
	private readonly _muffled = new Map<KeptLine, { speakerID:string; thoughts:number }>();
	private _conversation:KeptTurn[] = [];
	/** The events it took in. */
	private readonly _absorbed = new WeakSet<HeldEvent>();
	/** What its sight showed since it last noted sightings. */
	private _sighted:readonly SightClause[] = [];
	/** What else its last look showed: each thing's state and point, and the things it found gone. */
	private _seen:Sighted = {};
	/** The state each sighting of this thought's look saw, kept once the thought ends well ({@link MindMemoryFields.commitSeen}). */
	private _seenStates:{ record:MemoryRecord; state:{ readonly [key:string]:string } | undefined }[] = [];
	/** The sightings of things this thought's look found gone, marked so once the thought ends well. */
	private _gone:MemoryRecord[] = [];
	/** Whether its last prompt (`lines`) shows a memory already, so `recall` need not bring it back. */
	private _onScreen:(record:MemoryRecord)=>boolean = () => false;
	/** What came to mind unbidden this thought ({@link intrude}): its prompt shows it so, not again among what it recalls. */
	private _unbidden:MemoryRecord[] = [];
	/**
	 * The news its senses gave at its last thought that ended well, each part under its sense's name ({@link noteNew}):
	 * what is news to it no more. None before that thought, so its first finds nothing new.
	 */
	private _sensed:Set<string> | undefined;
	/** The news its senses give this thought, kept as {@link _sensed} once the thought ends well. */
	private _sensing:string[] | undefined;
	public lastIntrusionTimestamp = Number.NEGATIVE_INFINITY;

	constructor(private readonly _mind:Mind<TEntity>, private readonly _hooks:MemoryHooks) {
		hand(this, { absorb: (events) => this.absorb(events), absorbed: (event) => this._absorbed.has(event), adopt: (from, id) => this.adopt(from, id), commitSeen: () => this.commitSeen(), forgetRestingOn: (fact) => this.forgetRestingOn(fact) } satisfies MindMemoryFields<TEntity>);
	}

	private get now():number {
		return this._mind.now;
	}

	/**
	 * Its own words (`text`, in its names) as kept: each name it gave as that one's id, read once. A vague label
	 * (`FigureA`) stays a word: kept as who it is, it would name them once recalled.
	 */
	private inIDs(text:string):TextWithIDs {
		return parseTextWithIDs(text, (word) => this._mind.persona.names.idOf(word));
	}

	/**
	 * Long-term memory in its names and its own person ("you"), never in vague labels, which would tell who a vague
	 * figure is: one it never made out has the naming rule's name.
	 */
	private inNames(text:TextWithIDs, writer?:string):string {
		return showInPerson(text, (id) => this._hooks.isSelf(id), (id) => this._mind.nameOf(id, false), writer);
	}

	/**
	 * A memory as it reads it, {@link inNames}. A note that does not name its writer has the writer's name in front for
	 * anyone else: `Cy: Player owes 5 gold for boots`.
	 */
	private recordText(record:MemoryRecord):string {
		const text = keptText(record);
		const writer = record.writer;
		const bare = writer !== undefined && !idsIn(text).includes(writer) && !this._hooks.isSelf(writer);
		return bare ? `${this._mind.nameOf(writer, false)}: ${this.inNames(text, writer)}` : this.inNames(text, writer);
	}

	/** What it heard or did lately, in its names for them now, its vague labels too, and its own person. */
	private shown(text:TextWithIDs):string {
		return showInPerson(text, (id) => this._hooks.isSelf(id), (id) => this._mind.nameOf(id));
	}

	/**
	 * A query in its words with ids for its names, as its memory is searched, each name read as an id kept beside it too: a
	 * stranger who says "I am Dave" is the one its book now calls Dave, and still brings back the Dave its memories name
	 * in words.
	 */
	private query(text:string):string {
		const names:string[] = [];
		const ids = showTextWithIDs(parseTextWithIDs(text, (word) => {
			const id = this._mind.persona.names.idOf(word);
			if (id !== undefined && id !== word) {
				names.push(word);
			}
			return id;
		}));
		return [ids, ...uniq(names)].join(' ');
	}

	/** Every id its memories, recent lines, conversation and last sight still name: whose names its book must keep. */
	public ids():string[] {
		return [
			...this._mind.persona.memory.all().flatMap((r) => idsIn(keptText(r))),
			...[...this._recent, ...this._recentSummary].flatMap((line) => idsIn(line.text)),
			...this._conversation.flatMap((turn) => [turn.speakerID, ...turn.to ?? [], ...idsIn(turn.text)]),
			...this._sighted.flatMap((clause) => clause.claimedIDs),
		];
	}

	/** Its persona's pinned memories and its voice's own (a commander's, who speaks for its collective), in its names. */
	public pinned():ShownMemory[] {
		return this._mind.persona.memory.pinned(this._hooks.ownKnowers()).map((r) => ({ ...r, text: this.recordText(r) }));
	}

	/** What its sight showed this thought, by id, and what else the look found ({@link Sighted}). */
	public sighted(clauses:readonly SightClause[], seen:Sighted = {}):void {
		this._sighted = clauses;
		this._seen = seen;
	}

	/** Takes `events`, by default all it holds for its next thought, into recent lines, the conversation and long-term memory: each once. */
	private absorb(events = this._hooks.events()):void {
		const persona = this._mind.persona;
		for (const e of events.filter((event) => !this._absorbed.has(event))) {
			this._absorbed.add(e);
			const at = e.timestamp ?? this.now;
			// Kept as held, everyone by id, and tagged with whom it is about.
			const fact = e.text;
			const factTags = mergeTags(e.tags, e.who);
			const text = this.shown(fact).trim();
			if (!text) {
				continue;
			}
			const factLine = showTextWithIDs(fact).trim();
			// go_to is a walk. It is not a line of chat, and it does not fill short-term or Current Conversation.
			const walk = e.tags?.includes('go_to') === true;
			if (e.kind === 'arc_result') {
				if (isBareResult(text)) {
					continue;
				}
				if (!walk && !e.tags?.includes('said')) {
					this.noteRecent(fact, e.knownBy, at, e.restsOn);
				}
				if (e.remember) {
					this.keepFact(fact, mergeTags(['result'], factTags, nameTags(factLine)), e.knownBy, e.restsOn);
				}
				continue;
			}
			const who = e.who;
			// Speech it could not make out (no turn): a newer line from its speaker takes its place.
			const muffled = e.kind === 'HeardSpeech' && !e.turn;
			if (e.kind === 'HeardSpeech') {
				this.dropMuffled((line) => line.speakerID === who[0]);
			}
			// A deed between one of its own and another, worth keeping (a gift, a trade), reads as part of the
			// conversation; a passing one (a blow in a fight) is only short-term memory.
			const betweenUs = !muffled && !e.turn && e.remember === true && who.length >= 2 && who.some((id) => this._hooks.controls(id));
			// A walk with no spoken turn is not chat. Speech still is, even beside a walk tag.
			if (!(walk && !e.turn)) {
				if (betweenUs) {
					this.keepTurn({ speakerID: '', text: fact, at, knownBy: e.knownBy });
				}
				else if (e.turn) {
					this.keepTurn({ ...e.turn, at, knownBy: e.knownBy });
				}
				else {
					const line = this.noteRecent(fact, e.knownBy, at, e.restsOn);
					if (line && muffled) {
						this._muffled.set(line, { speakerID: who[0], thoughts: MUFFLED_THOUGHTS });
					}
				}
			}
			if (e.remember || (betweenUs && !walk)) {
				const tags = betweenUs ? mergeTags(factTags, ['act'], nameTags(factLine)) : mergeTags(factTags, nameTags(factLine));
				internalsOf(persona.memory).perceive({ category: 'episodic', text: tidy(fact), knownBy: e.knownBy, tags, timestamp: at, restsOn: e.restsOn }, at);
			}
		}
	}

	/**
	 * Takes from `from` what character `id` knows of its recent lines, their summary and the conversation, after its
	 * own: what a mind held for the moment moves with the character when another mind thinks for it.
	 */
	private adopt(from:MindMemory<TEntity>, id:string):void {
		const recent = takeOut(from._recent, id);
		const summary = takeOut(from._recentSummary, id);
		const turns = takeOut(from._conversation, id);
		from._recent = recent.left;
		from._recentSummary = summary.left;
		from._conversation = turns.left;
		const lines = [...this._recent, ...this._recentSummary];
		this._recentSummary = foldRecent(this._recentSummary, summary.taken.filter((line) => !joinHeld(lines, line)));
		recent.taken.forEach((line) => this.noteRecent(line.text, line.knownBy, line.at));
		turns.taken.forEach((turn) => this.keepTurn(turn));
		// What `id` sensed with `from` is no news to it here either; a mind that has not thought yet finds nothing new anyway.
		if (this._sensed && from._sensed) {
			this._sensed = new Set([...this._sensed, ...from._sensed]);
		}
	}

	/**
	 * A line said, in the conversation it shows: its text in this mind's names, as its model wrote it (as {@link remember}
	 * reads it). Gives what rewrites it where it stands.
	 */
	public noteConversation(turn:Omit<TurnDraft, 'text'> & { text:string }):(text:string)=>void {
		const kept = this.keepTurn({ ...turn, text: this.inIDs(turn.text), at: this.now, knownBy: this._hooks.ownKnowers() });
		return (text) => {
			kept.text = this.inIDs(text);
		};
	}

	/** Keeps `turn`, and drops oldest messages past the letter budget. A cap of 0 still keeps the window's quarter, so raising it shows them. */
	private keepTurn(turn:KeptTurn):KeptTurn {
		const kept = { ...turn, text: tidy(turn.text) };
		const shown = showTextWithIDs(kept.text);
		const last = this._conversation.at(-1);
		// The same line again at once: known by whoever heard it now too.
		if (shown && last?.speakerID === turn.speakerID && showTextWithIDs(last.text) === shown) {
			last.knownBy = union(last.knownBy, turn.knownBy);
			return last;
		}
		if (!shown || joinHeld(this._conversation, kept, (had) => had.speakerID === turn.speakerID)) {
			return kept;
		}
		this._conversation.push(kept);
		const cap = this._mind.setting('conversationCap');
		const budget = cap !== undefined && cap > 0 ? cap : conversationCapFor(this._mind.thinksWith.contextTokens);
		const fits = this.turnsWithin(this._conversation, budget);
		const start = fits.length > 0 ? this._conversation.length - fits.length : this._conversation.length - 1;
		this._conversation.splice(0, Math.max(0, start));
		return kept;
	}

	/** The newest whole messages whose rendered lines fit in `cap` letters. */
	private turnsWithin(turns:readonly KeptTurn[], cap:number):KeptTurn[] {
		if (cap <= 0) {
			return [];
		}
		let used = 0;
		let start = turns.length;
		for (let i = turns.length - 1; i >= 0; i--) {
			const n = this.conversationLine(turns[i]).length;
			if (used + n > cap) {
				break;
			}
			used += n;
			start = i;
		}
		return turns.slice(start);
	}

	/** The turns Current Conversation shows, oldest first. */
	private shownTurns():KeptTurn[] {
		const cap = this._mind.setting('conversationCap') ?? conversationCapFor(this._mind.thinksWith.contextTokens);
		return this.turnsWithin(this._conversation, cap);
	}

	/**
	 * `Me (to Forager): …`, `Wolf (growls, to you): …`, `Guard (angrily): …` to everyone, with how it was said. Each id is
	 * named as this mind knows it now.
	 */
	private conversationLine(turn:HeldTurn):string {
		if (!turn.speakerID) {
			return this.shown(turn.text);
		}
		const named = (id:string, self:string):string => (this._hooks.isSelf(id) ? self : this._mind.nameOf(id));
		const to = (turn.to ?? []).map((id) => named(id, 'you'));
		const notes = [this._hooks.manner(turn), to.length > 0 && `to ${to.join(', ')}`].filter(Boolean);
		// Its speaker as heard: by a voice it does not know yet, else by name. What was said keeps its speaker's words: every
		// name in it stays a name, as within a remembered line's quotes.
		return `${named(this._mind.persona.names.heardAs(turn.speakerID), 'Me')}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}: ${showTextWithIDs(turn.text, (id) => this._mind.nameOf(id))}`;
	}

	/** The newest line someone else said in its conversation, as its prompt shows it: what it was asked last. */
	public lastHeard():string | undefined {
		const turn = [...this.shownTurns()].reverse().find((t) => t.speakerID !== undefined && !this._hooks.isSelf(t.speakerID));
		return turn && this.conversationLine(turn);
	}

	private conversationLines():string[] {
		return this.shownTurns().map((turn) => this.conversationLine(turn));
	}

	/** Whether character `id` said something it heard clearly lately: a line of `id`'s is still in its conversation, or waits for its next thought. */
	public heardFrom(id:string):boolean {
		return this._conversation.some((turn) => turn.speakerID === id) || this._hooks.events().some((event) => event.turn?.speakerID === id);
	}

	/** What was said and heard lately, as its prompt shows it: short-term memory, then the conversation. */
	public talkedOf():string[] {
		return [...this._recent.map((line) => this.shown(line.text)), ...this.conversationLines()];
	}

	/** `line`, known by `knownBy`, among its recent lines, as kept; none when it is empty or the last one again. */
	private noteRecent(line:TextWithIDs, knownBy:string[], at:number, restsOn?:RestsOn):KeptLine | undefined {
		const kept:KeptLine = { text: tidy(line), at, knownBy, ...restsOn ? { restsOn } : {} };
		const shown = showTextWithIDs(kept.text);
		const last = this._recent.at(-1);
		// The last line again: known by these too.
		if (shown && last && showTextWithIDs(last.text) === shown) {
			last.knownBy = union(last.knownBy, knownBy);
			return undefined;
		}
		if (!shown || joinHeld([...this._recent, ...this._recentSummary], kept)) {
			return undefined;
		}
		this._recent.push(kept);
		if (this._recent.length > RECENT_CAP) {
			// A muffled line is never summed up.
			const overflow = this._recent.splice(0, this._recent.length - RECENT_CAP).filter((old) => !this._muffled.delete(old));
			this._recentSummary = foldRecent(this._recentSummary, overflow);
		}
		return kept;
	}

	/** A thought ended: each muffled line has one thought fewer to stay, and leaves short-term memory at none. */
	public thoughtEnded():void {
		this.dropMuffled((line) => --line.thoughts <= 0);
	}

	/** Drops each muffled line `gone` says from its recent lines. */
	private dropMuffled(gone:(line:{ speakerID:string; thoughts:number })=>boolean):void {
		for (const [text, line] of this._muffled) {
			if (gone(line)) {
				this._muffled.delete(text);
				this._recent = this._recent.filter((kept) => kept !== text);
			}
		}
	}

	private keepFact(text:TextWithIDs, tags:string[], knownBy:string[], restsOn?:RestsOn):void {
		const line = tidy(text);
		if (showTextWithIDs(line)) {
			internalsOf(this._mind.persona.memory).perceive({ category: 'semantic', text: line, knownBy, tags, timestamp: this.now, restsOn }, this.now);
		}
	}

	/** {@link MindMemoryFields.forgetRestingOn}. */
	private forgetRestingOn(fact:RestsOn):void {
		this._recent = this._recent.filter((line) => !restsOnFact(line, fact));
		this._recentSummary = this._recentSummary.filter((line) => !restsOnFact(line, fact));
		this._mind.persona.memory.forgetRestingOn(fact);
	}

	/**
	 * Notes the news its senses give (`sensed`, by sense) and returns, a line each, what of it its last thought that ended
	 * well did not have: what walks up, comes into view, changes or is handed over, never what stood before it all along.
	 * Its first thought finds nothing new, and neither does a thought after a load that stood before the save; a host that
	 * wants it surprised says what it last saw (`lastSeen`) or what just happened (an event). A thought cut off or failed
	 * keeps nothing, so the next finds the same news.
	 */
	public noteNew(sensed:{ readonly [name:string]:JsonValue | SenseReading }):string {
		const news = Object.entries(sensed).flatMap(([name, value]) => newsOf(name, value));
		this._sensing = uniq(news.map((part) => part.key));
		const known = this._sensed;
		return known ? uniq(news.filter((part) => !known.has(part.key)).map((part) => part.text)).join('\n') : '';
	}

	/**
	 * One "last saw" memory per id its sight showed and character that saw it, kept to the latest clause it was seen in;
	 * none for what it could not make out (its clause names no one), and none kept of anyone fallen. What it finds
	 * changed since it last saw it comes back, field by field, each once (`Bridge was raised when you last saw it. Now it
	 * is lowered.`), and so does what it finds gone from where it saw it (`Cart is gone from where you last saw it.`), at
	 * most {@link MAX_CHANGES} in all.
	 */
	public noteSeen():string[] {
		const memory = this._mind.persona.memory;
		const { states, points, gone = [] } = this._seen;
		this._seenStates = [];
		for (const record of sightingsIn(memory)) {
			const seen = seenID(record);
			if (seen && this._hooks.hasFallen(seen)) {
				memory.remove(record.id);
			}
		}
		// What fell is forgotten, not gone.
		this._gone = gone.filter((record) => record.knownBy.length > 0);
		// A clause names only whom it claims, so only their names in it are read back as them.
		const sightings = this._sighted.flatMap((clause) => {
			const claimed = new Map(clause.claimedIDs.map((id) => [this._mind.nameOf(id), id]));
			const snippet = parseTextWithIDs(clause.text.trim(), (word) => claimed.get(word));
			return clause.claimedIDs.map((id) => ({ id, snippet, seers: clause.knownBy ?? [this._mind.thinkThread()] }));
		});
		this._sighted = [];
		const changes = new Map<string, string>();
		for (const { id, snippet, seers } of sightings) {
			if (this._hooks.isSelf(id) || !showTextWithIDs(snippet) || this._hooks.hasFallen(id)) {
				continue;
			}
			// Each seer's own: `You last saw Joe: …` to it, `Ann last saw Joe: …` to anyone else.
			const state = states?.get(id);
			for (const seer of seers) {
				const line = joinTextWithIDs(['', seer, ''], ' last saw ', ['', id, ''], ': ', snippet);
				const had = ownSighting(memory, id, seer);
				for (const [field, was] of Object.entries(state ? had?.state ?? {} : {}).filter(([key, value]) => state![key] !== undefined && state![key] !== value)) {
					changes.set(`${id}.${field}`, this.shown(joinTextWithIDs(['', id, ''], ` was ${was} when `, ['', seer, ''], ` last saw it. Now it is ${state![field]}.`)));
				}
				// Where it was, not how it felt: no feeling of the moment is kept with it ({@link MemoryRecord.felt}).
				const record = !had
					? internalsOf(memory).add({ category: 'semantic', text: line, knownBy: [seer], tags: mergeTags([seenTag(id), id, 'seen'], nameTags(showTextWithIDs(snippet))), timestamp: this.now, feelings: {} }, this.now)
					: had.text === showTextWithIDs(line) ? had : internalsOf(memory).rewrite(had.id, line)!;
				record.timestamp = this.now;
				record.at = points?.get(id);
				// Seen again: no longer gone.
				record.tags = record.tags.filter((tag) => tag !== GONE);
				this._seenStates.push({ record, state });
			}
		}
		for (const record of this._gone) {
			const id = seenID(record)!;
			changes.set(`${id}.${GONE}`, this.shown(joinTextWithIDs(['', id, ''], ' is gone from where ', ['', record.knownBy[0], ''], ' last saw it.')));
		}
		return [...changes.values()].slice(0, MAX_CHANGES);
	}

	/** What the thought's look saw is kept: each sighting's state, and each thing found gone is so, told no more. */
	private commitSeen():void {
		this._seenStates.forEach(({ record, state }) => {
			record.state = state;
		});
		for (const record of this._gone) {
			const kept = internalsOf(this._mind.persona.memory).rewrite(record.id, joinTextWithIDs(keptText(record), ' Later it was gone from there.'));
			if (kept) {
				kept.tags = mergeTags(kept.tags, [GONE]);
				kept.at = undefined;
			}
		}
		this._seenStates = [];
		this._gone = [];
		if (this._sensing) {
			this._sensed = new Set(this._sensing);
			this._sensing = undefined;
		}
	}

	/**
	 * What its prompt recalls by: its goals and `about`, read once from its words, and its recent lines and conversation,
	 * kept in ids already. Its own id is no search term: every memory of its own would match it.
	 */
	private recallQuery(about:string):string {
		// Each one's name beside its id, as in {@link query}: a memory may name them in words.
		const searched = (text:TextWithIDs):string => {
			const others = uniq(idsIn(text)).filter((id) => !this._hooks.isSelf(id));
			const names = others.map((id) => this._mind.nameOf(id, false)).filter((name, i) => name !== others[i]);
			return [showTextWithIDs(text, (id) => (this._hooks.isSelf(id) ? '' : id)), ...names].join(' ');
		};
		return [...this._mind.persona.goals.map((g) => this.query(g.text)), this.query(about), ...[...this._recent, ...this._recentSummary].map((line) => searched(line.text)), ...this._conversation.map((turn) => searched(turn.text))]
			.filter((text) => text.trim().length > 0).join(' ');
	}

	/**
	 * What its prompt shows of its memory, in its names: what `scene` and its goals and `about` bring to mind (by their
	 * `meaning` too, from {@link meanings}), then its recent lines and the conversation.
	 */
	public lines(scene = '', about = '', meaning:Meaning = {}, lens?:MemoryLens):MemoryLines {
		const persona = this._mind.persona;
		const conversation = this.conversationLines();
		const query = this.recallQuery(about);
		const recent = this._recent.map((line) => this.shown(line.text));
		const pins = persona.memory.pinned(this._hooks.ownKnowers());
		// A pinned memory is in every prompt: each one a use, so once its pin runs out it fades from then on.
		persona.memory.used(pins, this.now);
		const pinnedIds = new Set(pins.map((r) => r.id));
		const shown = this.shownAlready(recent, conversation);
		const skip = (r:MemoryRecord):boolean => {
			if (r.pinned || pinnedIds.has(r.id) || shown(r) || this._unbidden.includes(r)) {
				return true;
			}
			// Where it last saw what it makes out now, or what its scene names, says nothing sight does not.
			const seen = seenID(r);
			return !!seen && (!!this._seen.salience?.has(seen) || scene.includes(this.inNames(['', seen, ''])));
		};
		// What its features keep in mind is taken first, in its share of the room: the newest of each quest's, then the
		// next newest of each, so one that ended many times leaves room for the others. Recall fills the rest.
		const letters = this._mind.setting('recallLetters');
		const keeps = this._hooks.keptInMind();
		const byQuest = keeps ? [...groupBy(sortBy(persona.memory.all().filter((r) => keeps(r) && !skip(r)), (r) => r.timestamp, 'desc'), (r) => r.quest).values()] : [];
		const kept = range(Math.max(0, ...byQuest.map((rows) => rows.length))).flatMap((i) => compact(byQuest.map((rows) => rows[i])));
		const held = this.fitted(kept, letters * HELD_SHARE);
		const heldIDs = new Set(held.map((r) => r.id));
		const found = !query.trim() ? [] : persona.memory.recall({
			query,
			k: RECALL_ROWS,
			salience: this._seen.salience,
			bonds: lens?.bonds,
			skip: (r) => heldIDs.has(r.id) || skip(r),
			...meaning,
		});
		const fit = this.fitted(found, letters - sumBy(held, (r) => r.text.length), held);
		persona.memory.used([...kept.slice(0, held.length), ...found.slice(0, fit.length - held.length)], this.now);
		// Kept rows mixed in by age, so none is first for being kept.
		const recalled = newestFirst(fit);
		const listed = new Set(recalled.map((r) => r.id));
		this._onScreen = (r) => listed.has(r.id) || skip(r);
		return { recalled, recent, recentSummary: this._recentSummary.map((line) => this.shown(line.text)).join(RECENT_SEPARATOR), conversation };
	}

	/**
	 * Whether a memory is on screen already: one of its `recent` lines, or speech or an act still in the `conversation` it
	 * shows.
	 */
	private shownAlready(recent:readonly string[], conversation:readonly string[]):(record:MemoryRecord)=>boolean {
		const lines = new Set(recent);
		const acts = new Set(conversation);
		const quoting = this.shownTurns().map((turn) => this.inNames(joinTextWithIDs('"', turn.text, '"')));
		return (record) => {
			const text = this.recordText(record);
			return lines.has(text) || (record.tags.includes('speech') && quoting.some((quote) => text.endsWith(quote))) || (record.tags.includes('act') && acts.has(text));
		};
	}

	/**
	 * What `stimulus` (what is new to its senses, what it heard and what happened) and the `tags` of what happened bring
	 * to mind unbidden, at most once a cooldown: by words and tags they share, and where its director has an embedding
	 * model, by meaning (a memory's `weight`), its mood and interests tinting which (`lens`); each stirs again what it was
	 * felt with. One memory, its voice's; for a collective with no commander, up to one of each of {@link voices}, from its
	 * own memories, tinted by its own feelings and interests and stirring its own feelings.
	 */
	public intrude(stimulus:string, tags:string[], meaning:Meaning = {}, lens?:MemoryLens):string[] {
		this._unbidden = [];
		if (this.now - this.lastIntrusionTimestamp < this._mind.setting('intrusionCooldown')) {
			return [];
		}
		const memory = this._mind.persona.memory;
		const query = this.query(stimulus);
		const members = this._mind.thinkThread() === this._mind.id ? this._mind.owner.characters ?? [] : [];
		// What is before it already (a line said a moment ago) does not come to mind unbidden, nor where it last saw a thing.
		const shown = this.shownAlready(this._recent.map((line) => this.shown(line.text)), this.conversationLines());
		const came = this._unbidden;
		for (const voice of members.length > 0 ? this.voices(members) : [undefined]) {
			const its = !voice ? lens : this.lens(this._hooks.moodOf(voice.id), voice.persona.interests, memory.feelingsToward(this.now, voice.id), voice.id);
			const hit = memory.intrusion({ query, ...meaning, tags, boost: its?.boost, bonds: its?.bonds, now: this.now, threshold: this._mind.setting('intrusionThreshold'), skip: (r) => came.includes(r) || shown(r) || r.tags.includes('seen') || (voice !== undefined && !r.knownBy.includes(voice.id)) });
			if (!hit) {
				continue;
			}
			came.push(hit);
			memory.used([hit], this.now);
			for (const [id, levels] of its?.stirs(hit) ?? []) {
				if (voice === undefined || id === voice.id) {
					this._hooks.stir(id, levels);
				}
			}
		}
		if (came.length > 0) {
			this.lastIntrusionTimestamp = this.now;
		}
		return came.map((record) => this.recordText(record));
	}

	/**
	 * Who of a collective's characters brings a memory to mind as its mind looks: the one that feels most strongly now (the
	 * length of its feelings), then one picked by how strongly it feels, a little at random, then any one at all, so the
	 * strongest feelings come first without always being the only ones. Seeded by the game time: the same moment picks the
	 * same ones, so a run can be made again.
	 */
	private voices<T extends { id:string }>(members:readonly T[]):T[] {
		const random = seeded(Math.round(this.now * 1000));
		const strength = (member:T):number => strengthOf(this._hooks.moodOf(member.id)?.levels);
		const left = [...members];
		const picked:T[] = [];
		for (const score of [strength, (member:T):number => strength(member) * (0.5 + random()), ():number => random()]) {
			if (left.length === 0) {
				break;
			}
			const scores = left.map(score);
			const best = scores.indexOf(Math.max(...scores));
			picked.push(...left.splice(best, 1));
		}
		return picked;
	}

	/**
	 * What it perceives (`perceptionText`) and what its prompt recalls by (its goals, `about` and recent lines: {@link lines}),
	 * each by meaning (nothing without an embedding model), for {@link intrude} and {@link lines}, with how its mood, its
	 * interests and its feelings toward others tint them.
	 */
	public async meanings(perceptionText:string, about = ''):Promise<{ seen:Meaning; recalled:Meaning; lens:MemoryLens }> {
		const mood = this._hooks.moodOf(this._mind.thinkThread());
		const interests = this._mind.voice.persona.interests;
		// Its characters' interests too: each of a collective's tints what it brings to mind ({@link intrude}).
		const allInterests = [...interests, ...(this._mind.owner.characters ?? []).flatMap((c) => c.persona.interests)];
		const [seen = {}, recalled = {}] = await this.meaning(this.query(perceptionText), this.recallQuery(about), ...feelingsIn(mood?.memories).flatMap(([, memories]) => memories), ...allInterests);
		const toward = this._mind.persona.memory.feelingsToward(this.now, this._mind.thinkThread());
		return { seen, recalled, lens: this.lens(mood, interests, toward) };
	}

	/**
	 * How far a meaning lies from `against`'s memories (their means' mean; plain memories without them) toward `toward`'s:
	 * a plain memory 0, one like `toward`'s own 1. None until all of it is embedded.
	 */
	private axis(toward:readonly string[], against:readonly (readonly string[])[]):((v:number[])=>number) | undefined {
		const of = (texts:readonly string[]):number[][] => this.kept(texts).map((v) => unit(v) ?? v);
		const plains = of(PLAIN_MEMORIES);
		const own = of(toward);
		const others = against.map(of).filter((vs) => vs.length > 0);
		if (own.length === 0 || plains.length === 0) {
			return undefined;
		}
		const average = (vectors:number[][]):number[] => centroid(vectors) ?? [];
		const axis = sub(average(own), others.length > 0 ? average(others.map(average)) : average(plains));
		const along = (v:number[]):number => dot(unit(v) ?? v, axis);
		const plain = avg(plains.map(along))!;
		const full = avg(own.map(along))!;
		return full === plain ? undefined : (v) => (along(v) - plain) / (full - plain);
	}

	/**
	 * How each memory leans toward `mood`'s feelings and toward `interests`. One kept with what its voice felt
	 * (`MemoryRecord.felt`) leans as it was felt; one with none, by how its meaning lies toward each feeling's memories
	 * against the other feelings', where there is an embedding model.
	 * - Unbidden, it comes to mind 1 plus its lean times the mood's level more readily, summed over the feelings, so a
	 *   surprise gift in a happy surprise more than either alone; a mood or a lean stronger than 1 together counts as 1
	 *   ({@link strengthOf}), so a memory of many strong feelings is no wildcard that every mood brings back; and up to
	 *   twice as readily as it is like the interests ({@link CARES_FROM}).
	 * - As it comes back it stirs in each of the mind's characters who holds it what that one felt in it, {@link STIR} as
	 *   strongly, times its weight; one kept with no feelings, by the square of its lean by meaning.
	 * - One naming someone or something it feels toward (`toward`) comes to mind 1 plus those feelings, summed, more
	 *   readily, in recall too: a loved one's memories, and a hated one's.
	 */
	private lens(mood:Mood | undefined, interests:readonly string[], toward:ReadonlyMap<string, FeelingLevels>, voice = this._mind.thinkThread()):MemoryLens {
		const sets = feelingsIn(mood?.memories);
		const axes = sets.flatMap(([feeling, memories]) => {
			const along = this.axis(memories, sets.filter(([other]) => other !== feeling).map(([, others]) => others));
			return along ? [[feeling, along] as const] : [];
		});
		const cares = this.axis(interests, []);
		const byMeaning = (record:MemoryRecord):FeelingLevels => (record.embedding ? Object.fromEntries(axes.map(([feeling, along]) => [feeling, along(record.embedding!)])) : {});
		const leans = (record:MemoryRecord):FeelingLevels => record.felt?.[voice] ?? record.felt?.[this._mind.id] ?? byMeaning(record);
		return {
			boost: (record) => {
				const lean = leans(record);
				const moved = sumBy(feelingsIn(mood?.levels), ([feeling, level]) => level * (lean[feeling] ?? 0)) / (Math.max(1, strengthOf(mood?.levels)) * Math.max(1, strengthOf(lean)));
				const cared = cares && record.embedding ? clamp((cares(record.embedding) - CARES_FROM) / (CARES_FULL - CARES_FROM), 0, 1) : 0;
				return Math.max(0, 1 + moved) * (1 + cared);
			},
			stirs: (record) => {
				const by = STIR * (record.weight ?? 1);
				const stirred = (levels:FeelingLevels, felt:boolean):FeelingLevels => Object.fromEntries(feelingsIn(levels).filter(([, lean]) => lean > 0)
					.map(([feeling, lean]) => [feeling, Math.min(1, (felt ? Math.min(1, lean) : Math.min(1, lean) ** 2) * by)]));
				return new Map(record.knownBy.filter((id) => this._hooks.controls(id)).map((id) => {
					const felt = record.felt?.[id];
					return [id, felt ? stirred(felt, true) : stirred(byMeaning(record), false)] as const;
				}));
			},
			bonds: bondsOf(toward),
		};
	}

	/**
	 * `queries` by meaning ({@link Meaning}): each embedded, with its baseline, how close it comes to a plain memory
	 * ({@link PLAIN_MEMORIES}), an empty one with none. Its memories that have no meaning yet are embedded with them, up to
	 * `embedBatch` (a mind setting) a time, a sighting's never (it changes as it is seen). Nothing without an embedding model.
	 */
	private async meaning(query:string, about?:string, ...anchors:string[]):Promise<Meaning[]> {
		const queries = about === undefined ? [query] : [query, about];
		if (!this._hooks.embed()) {
			return [];
		}
		const kept = this._hooks.vectors();
		const unmet = this._mind.persona.memory.all().filter((r) => !r.embedding && !r.pinned && !r.tags.includes('seen')).slice(0, this._mind.setting('embedBatch'));
		const fresh = uniq([...PLAIN_MEMORIES, ...anchors]).filter((text) => !kept.has(text));
		const vectors = await this.embed(...queries.map((q) => q.trim() || '.'), ...unmet.map((r) => r.text), ...fresh);
		if (vectors.length !== queries.length + unmet.length + fresh.length) {
			return [];
		}
		unmet.forEach((r, i) => {
			r.embedding = vectors[queries.length + i];
		});
		fresh.forEach((text, i) => {
			const vector = vectors[queries.length + unmet.length + i];
			if (vector) {
				kept.set(text, vector);
			}
		});
		const plainVectors = this.kept(PLAIN_MEMORIES);
		return queries.map((q, i) => {
			const embedding = vectors[i];
			return q.trim() && embedding ? { embedding, baseline: sumBy(plainVectors, (vector) => cosine(embedding, vector)) / Math.max(1, plainVectors.length) } : {};
		});
	}

	/**
	 * `said`, a note in its names written as "I" by `writer` (a unit) or else its voice, as a fact it knows: kept in ids, its
	 * writer's words for itself as the writer's id, and embedded where its director has an embedding model.
	 */
	public async remember(said:string, tags:string[] = [], timestamp = this.now, writer?:string):Promise<MemoryRecord> {
		// A unit's own note is its, and its collective's; else the voice writes for the mind.
		const by = writer ?? this._mind.thinkThread();
		const knownBy = union([by, this._mind.id]);
		const written = this.inIDs(said);
		const text = writerToID(written, by, writer ? undefined : this._hooks.group());
		const line = showTextWithIDs(text);
		const [embedding] = await this.embed(line);
		const names = this._mind.persona.names;
		// Tagged with whom it names as written, never its writer: every note would come to mind for the writer's name.
		return internalsOf(this._mind.persona.memory).add({ category: 'semantic', text, knownBy, writer: by, tags: mergeTags(tags.map((tag) => names.idOf(tag) ?? tag), nameTags(showTextWithIDs(written))), timestamp, embedding }, timestamp);
	}

	/**
	 * What `recall` with `args` (`query`, `k`) brings back from memory that its prompt does not show already (its last
	 * `lines`): the best matches. None is said plainly by {@link nothingMore}.
	 */
	public async recall(args:unknown):Promise<string[]> {
		const query = recallQuery(args);
		const row = isRecord(args) ? args : {};
		const k = typeof row.k === 'number' ? row.k : RECALL_ROWS;
		const searched = this.query(query);
		const [meaning = {}] = query ? await this.meaning(searched) : [];
		const memory = this._mind.persona.memory;
		const found = memory.recall({ query: searched, k, ...meaning, bonds: bondsOf(memory.feelingsToward(this.now, this._mind.thinkThread())), skip: this._onScreen });
		const shown = this.fitted(found);
		memory.used(found.slice(0, shown.length), this.now);
		return newestFirst(shown).map((r) => r.text);
	}

	/**
	 * `shown`, then of `found`, best first, those it is shown as recall shows them ({@link aged}): whole ones in order until
	 * the next would pass `room` letters (`recallLetters`, a mind setting, by default), the first one always. None is
	 * skipped for a shorter one behind it, so a weak short memory never takes the place of a strong long one.
	 */
	private fitted(found:readonly MemoryRecord[], room = this._mind.setting('recallLetters'), shown:readonly ShownMemory[] = []):ShownMemory[] {
		const fit = [...shown];
		for (const record of found) {
			const text = this.aged(record);
			if (fit.length > shown.length && text.length > room) {
				break;
			}
			room -= text.length;
			fit.push({ ...record, text });
		}
		return fit;
	}

	/**
	 * The `k` memories, of those `which` keeps, that best match `query`, by meaning where there is an
	 * embedding model, as recall shows them: what another reads through this mind, so none counts as used by it.
	 */
	public async recalledFor(query:NamingText, k:number, which:(record:MemoryRecord)=>boolean = () => true):Promise<string[]> {
		const searched = showTextWithIDs(namedText(query));
		if (k <= 0 || !searched.trim()) {
			return [];
		}
		const [meaning = {}] = await this.meaning(searched);
		return newestFirst(this._mind.persona.memory.recall({ query: searched, k, ...meaning, skip: (record) => !which(record) })).map((r) => this.aged(r));
	}

	/**
	 * `record` as recall shows it: how long ago, then its text (`20 minutes ago: You last saw Joe: …`); what was always so
	 * (`timestamp: -Infinity`, a backstory) with no age.
	 */
	private aged(record:MemoryRecord):string {
		const age = this.now - record.timestamp;
		// A save keeps -Infinity as the most negative number: as long ago.
		return age < Number.MAX_VALUE ? `${ago(age, this._mind.setting('timeUnit'))}: ${this.recordText(record)}` : this.recordText(record);
	}

	/** What `recall` with `args` answers when it finds nothing its prompt does not show: so, and where else to look. */
	public nothingMore(args:unknown):string {
		return nothingRecalled(recallQuery(args), this._mind.owner.activeVerbs());
	}

	/** The kept vectors of `texts`, of those that have one. */
	private kept(texts:readonly string[]):number[][] {
		const vectors = this._hooks.vectors();
		return compact(texts.map((text) => vectors.get(text)));
	}

	/** `texts` embedded, or nothing without an embedding model or when it fails. */
	private async embed(...texts:string[]):Promise<(number[] | undefined)[]> {
		try {
			return await this._hooks.embed()?.(texts) ?? [];
		}
		catch {
			return [];
		}
	}

	public toJSON():Pick<MindJSON, 'recent' | 'recentSummary' | 'conversation' | 'lastIntrusionTimestamp' | 'sensed'> {
		return {
			lastIntrusionTimestamp: Number.isFinite(this.lastIntrusionTimestamp) ? this.lastIntrusionTimestamp : undefined,
			sensed: this._sensed && [...this._sensed],
			recent: this._recent.map(lineToJSON),
			recentSummary: this._recentSummary.length > 0 ? this._recentSummary.map(lineToJSON) : undefined,
			conversation: this._conversation.map((turn) => ({ ...turn, text: [...turn.text], knownBy: [...turn.knownBy] })),
		};
	}

	public load(json:MindJSON):void {
		this.lastIntrusionTimestamp = json.lastIntrusionTimestamp ?? Number.NEGATIVE_INFINITY;
		this._sensed = json.sensed && new Set(json.sensed);
		this._recent = (json.recent ?? []).map(lineFromJSON);
		this._recentSummary = (json.recentSummary ?? []).map(lineFromJSON);
		this._conversation = (json.conversation ?? []).map((turn) => ({ ...turn, text: readTextWithIDs(turn.text), knownBy: [...turn.knownBy] }));
		// What it remembers has them already.
		this._hooks.events().forEach((event) => this._absorbed.add(event));
	}
}
