import { arcFromJSON } from '../arc/wire.js';
import type { Arc, Step } from '../arc/arc-types.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { parse } from '../expr/expr-parse.js';
import type { Ast } from '../expr/expr-types.js';
import { eachNode, unboundCalls } from '../expr/eval.js';
import { WorldbuildingFeature } from '../world/WorldbuildingFeature.js';
import { internalsOf } from '../internals.js';
import { isRecord } from '../json.js';
import { compact, groupBy, isEqual, maxBy, sum, uniq } from '../utils/collections.js';
import type { QuestRecord } from './QuestsFeature.js';
import { ThreadState, type Story, type StoryGate, type StoryKit, type StoryProblem, type StoryRepeat, type StoryStep, type StoryThread, type ThreadStanding } from './story-types.js';

/** The ending a thread with none of its own ends at, as it begins. */
export const DONE_ENDING = 'done';
/** The ending a thread `within` another reaches when that one ends first. */
export const LAPSED_ENDING = 'lapsed';
/** The ending a thread reaches when the last it was for gives it up (`drop_quest`, as `QuestsOptions.refusesGivingUp` lets them). */
export const GIVEN_UP_ENDING = 'givenUp';

/** Every field of each part of a story file, so one a type lacks (`chanse`) is found. */
const FIELDS = {
	story: ['story', 'for', 'gamemaster', 'judge', 'conditions', 'characters', 'threads', 'note', 'data'],
	thread: ['name', 'objective', 'narrative', 'for', 'giver', 'on', 'each', 'within', 'isDraft', 'repeats', 'starts', 'steps', 'endings', 'kit', 'memories', 'note', 'data'],
	repeats: ['limit', 'attempts', 'interval', 'regularity', 'resetWhen'],
	gate: ['name', 'after', 'order', 'when', 'chance', 'judge', 'do', 'remember', 'note', 'data'],
	step: ['text', 'until', 'after', 'data', 'all', 'any', 'path', 'steps'],
	kit: ['verbs', 'kinds', 'dials'],
} as const satisfies { story:readonly (keyof Story)[]; thread:readonly (keyof StoryThread)[]; repeats:readonly (keyof StoryRepeat)[]; gate:readonly (keyof StoryGate)[]; kit:readonly (keyof StoryKit)[]; step:readonly string[] };

/** Each part of a story file as a problem names it. */
const PART_WORDS:{ readonly [part in keyof typeof FIELDS]:string } = { story: 'a story', thread: 'a thread', repeats: 'repeats', gate: 'a start or an ending', step: 'a step', kit: 'a kit' };

/** The functions that read how quests ended, each of whose args names a quest (`"Ride.carriage"`): `hasEnded` reads its own. */
const ENDED_FUNCTIONS = ['hasEnded', 'timesEnded', 'hasEndedInOrder'];

/** A word, as a thread's, a gate's and a story's name must be. */
const WORD = /^[A-Za-z_]\w*$/;

/** A wire as a story writes it, read: the thread it names, and the ending, if it names one. */
export function wireOf(wire:string):{ thread:string; ending?:string } {
	const dot = wire.indexOf('.');
	return dot < 0 ? { thread: wire } : { thread: wire.slice(0, dot), ending: wire.slice(dot + 1) };
}

/** The threads of `story` in play: all but its drafts. */
export function threadsOf(story:Story):StoryThread[] {
	return (story.threads ?? []).filter((thread) => !thread.isDraft);
}

/** Every wire of a thread's starts: the threads it waits on. */
function waitsOn(thread:StoryThread):string[] {
	return uniq((thread.starts ?? []).flatMap((gate) => [...gate.after ?? [], ...gate.order ?? []]).map((wire) => wireOf(wire).thread));
}

/** The endings `thread` may reach: its own, `done` with none, and `lapsed` within another. */
export function endingsOf(thread:StoryThread):string[] {
	const own = thread.endings?.length ? thread.endings.map((gate) => gate.name) : [DONE_ENDING];
	return thread.within ? [...own, LAPSED_ENDING] : own;
}

/** Whether a wire may name `ending` of `thread`: one of {@link endingsOf}, or `givenUp`, which no wire without it reads. */
function isEndingOf(thread:StoryThread, ending:string):boolean {
	return ending === GIVEN_UP_ENDING || endingsOf(thread).includes(ending);
}

/** `story`'s threads in play, each after those it waits on, else in file order; a loop's threads last. */
export function inWireOrder(story:Story):StoryThread[] {
	const threads = threadsOf(story);
	const byName = new Map(threads.map((thread) => [thread.name, thread]));
	const out:StoryThread[] = [];
	const seen = new Set<string>();
	const visit = (thread:StoryThread):void => {
		if (seen.has(thread.name)) {
			return;
		}
		seen.add(thread.name);
		waitsOn(thread).forEach((name) => byName.has(name) && visit(byName.get(name)!));
		out.push(thread);
	};
	threads.forEach(visit);
	return out;
}

/** A name as a watch reads it as text. */
function quoted(text:string):string {
	return JSON.stringify(text);
}

/**
 * The watch a gate's wires and `when` make: `first` where given, each thread `after` names has ended (at one of the
 * endings named for it), those `order` names in that order, and `when`. None where it has none of them.
 */
export function gateWatch({ after = [], order = [], when }:Pick<StoryGate, 'after' | 'order' | 'when'>, first?:string):string | undefined {
	const ended = [...groupBy(after.map(wireOf), (wire) => wire.thread)].map(([thread, wires]) => {
		const endings = compact(wires.map((wire) => wire.ending));
		return endings.length === 0 || endings.length < wires.length
			? `hasEnded(${quoted(thread)})`
			: endings.map((ending) => `hasEnded(${quoted(thread)}, ${quoted(ending)})`).join(' || ');
	});
	const parts = [...first === undefined ? [] : [first], ...ended, ...order.length > 0 ? [`hasEndedInOrder(${order.map(quoted).join(', ')})`] : [], ...when ? [when] : []];
	return parts.length > 1 ? parts.map((part) => `(${part})`).join(' && ') : parts[0];
}

/** The args of the `quest` a story's thread is posted as ({@link threadQuest}). */
export interface ThreadQuest {
	name:string;
	text:string;
	for?:string;
	giver?:string;
	on?:string;
	each?:boolean;
	repeats?:boolean;
	arc:Arc;
}

/** Whom `thread` of `story` is for, by id, as its file says or its story's `for` where it is up on no board. */
function forOf(thread:StoryThread, story:Story):readonly string[] | undefined {
	const who = thread.for ?? (thread.on === undefined ? story.for : undefined);
	return who === undefined ? undefined : typeof who === 'string' ? [who] : who;
}

/**
 * Whom `thread`, within `parent`, asks that one is under way for, by id: none where they share whom they are for (or
 * `parent` names no one), which is its own taker.
 */
export function withinWho(thread:StoryThread, parent:StoryThread, story:Story):readonly string[] | undefined {
	const theirs = forOf(parent, story);
	return theirs === undefined || isEqual(theirs, forOf(thread, story)) ? undefined : theirs;
}

/**
 * `thread` of `story` as the args of the `quest` its gamemaster `gamemasterID` posts: its starts and endings as
 * `starting` and `ending` with their wires as watches and their `do` read as Arc JSON with `verbs`, granted whatever its
 * runner's kit, and its steps as `step`, `all`, `any` and `path`. Throws where a `do` does not read.
 */
export function threadQuest(thread:StoryThread, story:Story, gamemasterID:string, verbs:VerbRegistry):ThreadQuest {
	const written = (who:readonly string[] | undefined):string | undefined => (who === undefined ? undefined : who.length === 1 ? who[0] : `[${who.join(', ')}]`);
	const forWhom = written(forOf(thread, story));
	const whom = forWhom === gamemasterID ? 'me' : forWhom;
	const parent = thread.within ? threadsOf(story).find((one) => one.name === thread.within) : undefined;
	// It begins only while the thread it is within is under way, for its own holder where they share one; a
	// gamemaster's own by its id, as its quests read it where `me` is whom they are for. Asked first, so nothing else is
	// read while that one is not under way.
	const inside = parent ? `isOnQuest(${written(withinWho(thread, parent, story)) ?? 'me'}, ${quoted(parent.name)})` : undefined;
	const gate = (verb:string, one:StoryGate, also?:string):Step => {
		const watch = gateWatch(one, also);
		// One drawn comes up as soon as its list is read; an ending with nothing to wait on is reached only by word.
		const isDrawn = one.chance !== undefined || one.judge !== undefined;
		const when = watch ?? (isDrawn ? 'true' : verb === 'ending' ? 'false' : undefined);
		const block = one.do?.length ? arcFromJSON([...one.do], verbs).map((step) => ({ ...step, granted: true })) : [];
		return { verb, args: { name: one.name, ...when === undefined ? {} : { when }, ...block.length > 0 ? { arc: block } : {} } };
	};
	const starts = (thread.starts ?? []).map((one) => gate('starting', one, inside));
	const endings = thread.endings?.length ? thread.endings.map((one) => gate('ending', one)) : [{ verb: 'ending', args: { name: DONE_ENDING, when: 'true' } }];
	const arc:Arc = [
		...inside && starts.length === 0 ? [{ verb: 'starting', args: { name: 'within', when: inside } }] : starts,
		...(thread.steps ?? []).map(stepOf),
		...endings,
		...parent ? [{ verb: 'ending', args: { name: LAPSED_ENDING, when: `hasEnded(${quoted(parent.name)})` } }] : [],
	];
	return {
		name: thread.name,
		text: thread.objective,
		...whom === undefined ? {} : { for: whom },
		...thread.giver === undefined ? {} : { giver: thread.giver },
		...thread.on === undefined ? {} : { on: thread.on, each: thread.each === true },
		...thread.repeats ? { repeats: true } : {},
		arc,
	};
}

/** A step of a story as a quest's part. */
function stepOf(step:StoryStep):Step {
	if ('all' in step) {
		return { verb: 'all', args: { arc: step.all.map(stepOf) } };
	}
	if ('any' in step) {
		return { verb: 'any', args: { arc: step.any.map(stepOf) } };
	}
	if ('path' in step) {
		return { verb: 'path', args: { text: step.path, arc: step.steps.map(stepOf) } };
	}
	return { verb: 'step', args: { text: step.text, until: gateWatch({ after: step.after, when: step.until }) ?? 'false' } };
}

/** The steps of `steps`, groups opened. */
function stepsIn(steps:readonly StoryStep[]):Extract<StoryStep, { text:string }>[] {
	return steps.flatMap((step) => ('all' in step ? stepsIn(step.all) : 'any' in step ? stepsIn(step.any) : 'path' in step ? stepsIn(step.steps) : [step]));
}

/**
 * The names `src` reads where it reads a yes or no: the whole of it, either side of `&&` and `||`, what `!` turns, and a
 * question's condition. Each is a watch or a named condition.
 */
function yesOrNoNames(ast:Ast):string[] {
	switch (ast.type) {
		case 'ident':
			return [ast.name];
		case 'binary':
			return ['&&', '||'].includes(ast.op) ? [...yesOrNoNames(ast.left), ...yesOrNoNames(ast.right)] : [];
		case 'unary':
			return ast.op === '!' ? yesOrNoNames(ast.expr) : [];
		default:
			return [];
	}
}

/**
 * The quests `ast` reads: those it asks how they ended, as wires (`Ride.carriage`), and those it asks are under way
 * (`isOnQuest(who?, quest)`), by name. `isWho` says whether a name is someone's, so a first arg naming someone is read
 * as whom.
 */
export function questsReadIn(ast:Ast, isWho:(name:string)=>boolean):{ ended:string[]; underWay:string[] } {
	const ended:string[] = [];
	const underWay:string[] = [];
	eachNode(ast, (node) => {
		if (node.type !== 'call' || node.callee.type !== 'ident') {
			return;
		}
		const words = node.args.map((arg) => (arg.type === 'lit' && arg.value.kind === 'string' ? arg.value.value : arg.type === 'ident' ? arg.name : undefined));
		if (node.callee.name === 'isOnQuest') {
			underWay.push(...compact([words.at(-1)]));
		}
		if (!ENDED_FUNCTIONS.includes(node.callee.name)) {
			return;
		}
		if (node.callee.name !== 'hasEnded') {
			ended.push(...compact(words));
			return;
		}
		// `hasEnded(who?, quest, ending?)`: its first arg is whom where it names someone, or it has three.
		const first = node.args[0];
		const hasWho = node.args.length >= 3 || first?.type === 'array' || (first?.type === 'ident' && isWho(first.name));
		const [quest, ending] = hasWho ? words.slice(1) : words;
		if (quest !== undefined) {
			ended.push(ending === undefined ? quest : `${quest}.${ending}`);
		}
	});
	return { ended, underWay };
}

/**
 * Every problem of `story`, each with where it is: its shape (a field no part of it has), its wires (each to a thread of
 * the story or a quest the director has, and one of its endings; no thread waiting on itself), the quests its conditions
 * ask how they ended, and each condition and `do` that does not read. With `director`, also each condition's watches
 * and functions, each `do`'s verbs and each kit's verbs, kinds and dials, against the game's, and each thread's name
 * against every name the game has. Advice (`isAdvice`) marks what is likely a mistake and no fault.
 */
export function storyProblems<TEntity>(story:Story, director?:ArcDirector<TEntity>):StoryProblem[] {
	const problems:StoryProblem[] = [];
	const say = (thread:string | undefined, part:string, message:string, isAdvice = false):void => {
		problems.push({ ...thread === undefined ? {} : { thread }, part, message, ...isAdvice ? { isAdvice } : {} });
	};
	if (!WORD.test(story.story ?? '')) {
		say(undefined, 'story', 'a story needs a name of one word');
	}
	const threads = threadsOf(story);
	const byName = new Map(threads.map((thread) => [thread.name, thread]));
	const drafts = new Set((story.threads ?? []).filter((thread) => thread.isDraft).map((thread) => thread.name));
	const quests = director?.getQuests();
	const gamemaster = director && (story.gamemaster === undefined ? director.gamemasters()[0] : director.gamemaster(story.gamemaster));
	if (director && !gamemaster) {
		say(undefined, 'gamemaster', story.gamemaster === undefined ? 'a story needs a gamemaster to follow it: addGamemaster' : `${story.gamemaster} is no gamemaster of the game's`);
	}
	const catalog = gamemaster && internalsOf(director!).watches.catalog(gamemaster);
	const isCondition = (name:string):boolean => ['true', 'false'].includes(name) || Object.hasOwn(story.conditions ?? {}, name) || !!internalsOf(director!).watches.gameWatches.has(name) || catalog?.names.get(name) !== undefined || !!catalog?.watches?.[name];
	/** Why condition `src` does not read: it does not parse, or names what the game does not have. */
	const unread = (src:string):string | undefined => {
		let ast:Ast;
		try {
			ast = parse(src).ast;
		}
		catch (err) {
			return err instanceof Error ? err.message : String(err);
		}
		if (!catalog) {
			return undefined;
		}
		const calls = unboundCalls(src, catalog).filter((name) => !Object.hasOwn(story.conditions ?? {}, name));
		const names = yesOrNoNames(ast).filter((name) => !isCondition(name));
		return calls.length > 0 ? `${calls.map((name) => `${name}()`).join(', ')} is not a function` : names.length > 0 ? `${names.join(', ')} is no watch of the game's` : undefined;
	};
	const isCharacter = (name:string):boolean => !!director?.character(name) || Object.hasOwn(story.characters ?? {}, name);
	const asked = (thread:string | undefined, part:string, src:string):void => {
		let ast:Ast;
		try {
			ast = parse(src).ast;
		}
		catch {
			return;
		}
		for (const { thread: named, ending } of questsReadIn(ast, isCharacter).ended.map(wireOf)) {
			const target = byName.get(named);
			if (!target && !quests?.isKnown(named)) {
				say(thread, part, `${named} is no thread of this story nor a quest of the game's: it never ends`, true);
			}
			else if (target && ending !== undefined && !isEndingOf(target, ending)) {
				say(thread, part, `${named} has no ending "${ending}": ${endingsOf(target).join(', ')}`);
			}
		}
	};
	const condition = (thread:string | undefined, part:string, src:string | undefined):void => {
		const why = src === undefined ? undefined : unread(src);
		if (why !== undefined) {
			say(thread, part, `${src}: ${why}`);
		}
		else if (src !== undefined) {
			asked(thread, part, src);
		}
	};
	const fields = (thread:string | undefined, part:string, value:unknown, kind:keyof typeof FIELDS):void => {
		const known:readonly string[] = FIELDS[kind];
		for (const key of isRecord(value) ? Object.keys(value).filter((one) => !known.includes(one)) : []) {
			say(thread, part ? `${part}.${key}` : key, `${key} is no field of ${PART_WORDS[kind]}`);
		}
	};
	const stepFields = (thread:string, steps:readonly StoryStep[] | undefined):void => {
		for (const step of steps ?? []) {
			fields(thread, 'steps', step, 'step');
			stepFields(thread, 'all' in step ? step.all : 'any' in step ? step.any : 'path' in step ? step.steps : []);
		}
	};
	// A thread's name read in a watch is the thread: none of the game's names may be it.
	const isTaken = (name:string):boolean => {
		const bound = catalog?.names.get(name);
		const isOwnRecord = !!quests?.quests.some((q) => q.name === name && q.story === story.story);
		return Object.hasOwn(story.conditions ?? {}, name) || (!!director && (internalsOf(director).watches.gameWatches.has(name) || director.dials.has(name) || director.verbs.has(name) || !!catalog?.fns.has(name) || (bound !== undefined && !isOwnRecord)));
	};
	fields(undefined, '', story, 'story');
	Object.entries(story.conditions ?? {}).forEach(([name, src]) => condition(undefined, `conditions.${name}`, src));
	const wire = (thread:string, part:string, wires:readonly string[] | undefined):void => {
		for (const { thread: named, ending } of (wires ?? []).map(wireOf)) {
			const target = byName.get(named);
			if (drafts.has(named)) {
				say(thread, part, `${named} is a draft, out of play`);
			}
			else if (!target && !quests?.quests.some((q) => q.name === named)) {
				say(thread, part, `${named} is no thread of this story`);
			}
			else if (target && ending !== undefined && !isEndingOf(target, ending)) {
				say(thread, part, `${named} has no ending "${ending}": ${endingsOf(target).join(', ')}`);
			}
			else if (target && !target.repeats && (target.starts ?? []).length > 0 && (target.starts ?? []).every((gate) => gate.chance !== undefined || gate.judge !== undefined)) {
				say(thread, part, `${named} may never begin; ${thread} would wait on it`, true);
			}
		}
	};
	const gates = (thread:StoryThread, list:'starts' | 'endings'):void => {
		const own = thread[list] ?? [];
		const chances = own.flatMap((one) => (typeof one.chance === 'number' ? [one.chance] : []));
		if (sum(chances) > 1) {
			say(thread.name, list, `its chances come to ${sum(chances)}, past 1: the last of them may never pass`, true);
		}
		for (const one of own) {
			const part = `${list}.${one.name}`;
			wire(thread.name, `${part}.after`, one.after);
			wire(thread.name, `${part}.order`, one.order);
			condition(thread.name, `${part}.when`, one.when);
			condition(thread.name, `${part}.chance`, typeof one.chance === 'string' ? one.chance : undefined);
			if (typeof one.chance === 'number' && !(one.chance >= 0 && one.chance <= 1)) {
				say(thread.name, `${part}.chance`, 'a chance is from 0 to 1');
			}
			if (one.remember?.some((memory) => memory.pinned && (memory.tags ?? []).length < 2)) {
				say(thread.name, `${part}.remember`, 'a pinned memory needs two tags, its key, so the next one like it replaces it');
			}
			try {
				if (director && one.do?.length) {
					arcFromJSON([...one.do], director.verbs);
				}
			}
			catch (err) {
				say(thread.name, `${part}.do`, err instanceof Error ? err.message : String(err));
			}
		}
	};
	for (const [name, count] of groupBy(threads, (thread) => thread.name)) {
		if (count.length > 1) {
			say(name, 'name', `two threads are called ${name}`);
		}
	}
	for (const thread of threads) {
		const { name } = thread;
		if (!WORD.test(name ?? '')) {
			say(name, 'name', 'a thread needs a name of one word');
		}
		if (isCharacter(name)) {
			say(name, 'name', `${name} is a character: a thread needs a name of its own`);
		}
		else if (isTaken(name)) {
			say(name, 'name', `the game reads ${name} as something else: a thread needs a name of its own`);
		}
		fields(name, '', thread, 'thread');
		fields(name, 'repeats', thread.repeats, 'repeats');
		fields(name, 'kit', thread.kit, 'kit');
		[...thread.starts ?? [], ...thread.endings ?? []].forEach((one) => fields(name, `${thread.starts?.includes(one) ? 'starts' : 'endings'}.${one.name}`, one, 'gate'));
		stepFields(name, thread.steps);
		if (!thread.objective?.trim()) {
			say(name, 'objective', 'a thread needs an objective, written to whom it is for');
		}
		const gateNames = [...thread.starts ?? [], ...thread.endings ?? []].map((one) => one.name);
		const twice = gateNames.find((one, i) => gateNames.indexOf(one) !== i);
		if (twice !== undefined) {
			say(name, 'endings', `two of its starts and endings are called ${twice}`);
		}
		if (thread.within !== undefined && !byName.has(thread.within)) {
			say(name, 'within', `${thread.within} is no thread of this story`);
		}
		gates(thread, 'starts');
		gates(thread, 'endings');
		for (const step of stepsIn(thread.steps ?? [])) {
			wire(name, 'steps', step.after);
			condition(name, 'steps', step.until);
			if (step.until === undefined && !step.after?.length) {
				say(name, 'steps', `"${step.text}" needs until or after`);
			}
		}
		const repeat = thread.repeats ?? {};
		// With no interval, a drawn start that missed is drawn again as its watch comes to hold anew, or, with none and
		// with attempts, after a rest; with neither, never.
		const isRetried = thread.repeats !== undefined && repeat.attempts !== 1 && repeat.interval === undefined;
		for (const one of isRetried ? (thread.starts ?? []).filter((gate) => gate.chance !== undefined || gate.judge !== undefined) : []) {
			if (one.when !== undefined) {
				say(name, `starts.${one.name}`, `with no interval, ${one.name} is tried again only once its when stops holding and holds again: give repeats an interval to try it on a schedule`, true);
			}
			else if (repeat.attempts === undefined) {
				say(name, `starts.${one.name}`, `with no when, interval nor attempts, ${one.name} is never tried again once it missed: give repeats an interval or attempts`, true);
			}
		}
		[repeat.limit, repeat.attempts, repeat.interval, repeat.regularity, repeat.resetWhen].forEach((one) => condition(name, 'repeats', typeof one === 'string' ? one : undefined));
		const giver = thread.giver;
		const watches = [...thread.starts ?? [], ...thread.endings ?? []].map((one) => one.when ?? '').join(' ');
		if (giver !== undefined && (director?.character(giver) || Object.hasOwn(story.characters ?? {}, giver)) && !watches.includes(`hasFallen(${giver})`)) {
			say(name, 'giver', `${name} names ${giver} and has no gate for their fall: hasFallen(${giver})`, true);
		}
		if (director) {
			const kit = thread.kit ?? {};
			(kit.verbs ?? []).filter((verb) => !director.verbs.has(verb)).forEach((verb) => say(name, 'kit.verbs', `${verb} is no verb of the game's`));
			(kit.dials ?? []).filter((dial) => !director.dials.has(dial)).forEach((dial) => say(name, 'kit.dials', `${dial} is no dial of the game's`));
			const builder = director.getFeature(WorldbuildingFeature<TEntity>);
			(builder ? kit.kinds ?? [] : []).filter((kind) => !builder!.isKind(kind)).forEach((kind) => say(name, 'kit.kinds', `${kind} is no kind the game spawns`));
		}
	}
	// No thread waits on itself, straight or round a loop.
	const state = new Map<string, 'open' | 'done'>();
	const loops = (thread:StoryThread):boolean => {
		if (state.get(thread.name) === 'done') {
			return false;
		}
		if (state.get(thread.name) === 'open') {
			return true;
		}
		state.set(thread.name, 'open');
		const looped = waitsOn(thread).some((named) => byName.has(named) && loops(byName.get(named)!));
		state.set(thread.name, 'done');
		return looped;
	};
	threads.filter((thread) => loops(thread)).slice(0, 1).forEach((thread) => say(thread.name, 'starts', `${thread.name} waits on itself, round a loop of wires`));
	return problems;
}

/** The ending `quest` reached last, and when: its end, or the latest of one that repeats. */
function lastEnding(quest:QuestRecord):{ ending:string; at:number } | undefined {
	const reached = Object.entries(quest.reached ?? {}).map(([ending, { at }]) => ({ ending, at }));
	return maxBy([...reached, ...quest.ended ? [quest.ended] : []], (one) => one.at);
}

/**
 * Where each thread of `story` stands by `records`, its quests: under way, ended, waiting, or missed (each of its starts
 * waits on an ending that can no longer happen, the thread it is within ended before it began, or its tries are spent).
 */
export function threadStates(story:Story, records:readonly QuestRecord[]):{ [thread:string]:ThreadStanding } {
	const out:{ [thread:string]:ThreadStanding } = {};
	const byName = new Map(threadsOf(story).map((thread) => [thread.name, thread]));
	// A wire can no longer hold where the thread it names is missed, ended once and for good at another ending, or, a
	// wire that names no ending, given up having reached no other.
	const isDead = ({ thread, ending }:{ thread:string; ending?:string }):boolean => {
		const standing = out[thread];
		if (standing?.state === ThreadState.Missed) {
			return true;
		}
		if (standing?.state !== ThreadState.Ended) {
			return false;
		}
		return ending === undefined
			? Object.keys(standing.endings ?? {}).every((one) => one === GIVEN_UP_ENDING)
			: !byName.get(thread)?.repeats && standing.ending !== ending;
	};
	const isDeadGroup = (wires:readonly string[]):boolean => [...groupBy(wires.map(wireOf), (wire) => wire.thread).values()].some((group) => group.every(isDead));
	const byThread = groupBy(records, (quest) => quest.name);
	for (const thread of inWireOrder(story)) {
		const own = byThread.get(thread.name) ?? [];
		const endings:{ [ending:string]:number } = {};
		for (const quest of own) {
			const counts = quest.reached ? Object.entries(quest.reached).map(([ending, { times }]):[string, number] => [ending, times]) : quest.ended ? [[quest.ended.ending, 1] as [string, number]] : [];
			counts.forEach(([ending, times]) => {
				endings[ending] = (endings[ending] ?? 0) + times;
			});
		}
		const open = own.filter((quest) => !quest.ended);
		const underWay = open.find((quest) => quest.holders.length > 0);
		const last = maxBy(compact(own.map(lastEnding)), (one) => one.at);
		const parent = thread.within === undefined ? undefined : out[thread.within]?.state;
		const starts = thread.starts ?? [];
		const isMissed = open.some((quest) => quest.tries?.isClosed) || parent === ThreadState.Ended || parent === ThreadState.Missed
			|| (starts.length > 0 && starts.every((gate) => isDeadGroup(gate.after ?? []) || (gate.order ?? []).map(wireOf).some(isDead)));
		const state = underWay ? ThreadState.UnderWay : open.length > 0 || own.length === 0 ? (isMissed ? ThreadState.Missed : ThreadState.Waiting) : ThreadState.Ended;
		const quest = underWay ?? open[0] ?? own.at(-1);
		out[thread.name] = { state, ...last ? { ending: last.ending } : {}, ...Object.keys(endings).length > 0 ? { endings } : {}, ...quest ? { quest } : {} };
	}
	return out;
}
