import { showNamingText, type NamingText } from './text-with-ids.js';
import { catalogEntities, distanceFrom, evaluate, listingAll } from '../expr/eval.js';
import { entityName, Names, type Catalog, type ExprEntity } from '../expr/expr-types.js';
import { argKind, type VerbRegistry } from '../arc/stock-verbs.js';
import { formatArc } from '../arc/arc-format.js';
import { aimArc, pickSlot, type PickSlot } from '../arc/choose.js';
import { eachStep, firstStep, isArc, isCountMap, verbsInside, type Arc, type Step } from '../arc/arc-types.js';
import type { LastChoice, Picked } from '../arc/run.js';
import { compact, sortBy, uniq } from '../utils/collections.js';
import { detailRows, Wording, type Detail } from '../perception/stringifiers.js';
import type { SeenObject } from '../perception/perception-types.js';

/** The most options a decision model is shown at once when its spec says nothing (`ModelSpec.maxOptionsPerPick`). */
export const DEFAULT_MAX_OPTIONS_PER_PICK = 8;

/** How many of a list to pick from the first question names, however long the list: no choice reads longer for having more. */
const PREVIEWED = 2;

/** The game's own code as a choice of `ArcRunner.choose`. */
export interface CodeChoice {
	/** What it is, as the one choosing reads it: its line among the choices. */
	help:NamingText;
	/** Called when it is picked. Without it, the name `choose` answers is all that comes of the pick. */
	run?():void;
}

/**
 * One of the choices `ArcRunner.choose` is given: an Arc its runner runs, as steps or as text not parsed yet, or the
 * game's own code ({@link CodeChoice}).
 */
export type Choice = Arc | string | CodeChoice;

/** What a System One model reads before it picks: who is choosing, what it is doing, and who is nearest. */
export interface ChoiceStateInput {
	id:string;
	/** The verb running before this `choose`, or `''`. */
	verb:string;
	last?:LastChoice;
	catalog?:Catalog;
	/** Rows over `DETAILS` (`withStringifiers`): each told of whom a choice is about where it has words for `Wording.Choice`. */
	details?:{ readonly [detail:string]:Detail };
	/** The characters, things and places the choices name: the nearest body gets its own line only if not one. */
	names:string[];
}

/** One that a list to pick from may come to: the thing, and how far it is and its health where the game says. */
export interface Candidate {
	entity:ExprEntity;
	distance?:number;
	/** `[hp, maxHP]`. */
	hp?:[number, number];
}

/** Which list is being picked from: its verb, its arg, and the list as written. */
export interface PickPlace {
	verb:string;
	arg:string;
	list:string;
}

/** A list a choice leaves for its System One to pick from: what it could be, and those it is shown, in order. */
export interface OpenList extends PickPlace, PickSlot {
	/** How many it could come to. */
	size:number;
	/** Those it is shown, in order: at most the limit. */
	shortlist:Candidate[];
	/** Among all it could come to, the lone lowest in health and the nearest: marked where shown. */
	lowest?:ExprEntity;
	nearest?:ExprEntity;
}

export interface ChoicePromptInput extends Omit<ChoiceStateInput, 'names'> {
	/** Each choice by name: its Arc, or the line a game's own code goes by ({@link CodeChoice}), which is read as it is. */
	choices:{ [choice:string]:Arc | string };
	verbs:VerbRegistry;
	/** Whether each choice shows whom it is about now, with their health and distance. Default true. */
	targets?:boolean;
	/** Its goal, holes filled: whom it names comes early in a list to pick from. */
	goal?:string;
	/** The most options one question shows. Default {@link DEFAULT_MAX_OPTIONS_PER_PICK}. */
	limit?:number;
	/** Those a list may come to in the game's order, handed them in the library's ({@link STANDOUTS}); none keeps it. */
	order?:(place:PickPlace, candidates:Candidate[])=>Candidate[];
}

/** One shown choice: its Arc with the targets it fixes named (or a game's line), and the lists it leaves to pick from. */
export interface ShownChoice {
	arc:Arc | string;
	lists:OpenList[];
}

/** What a System One is asked first: the {@link choiceState} and each shown choice's line beside whom it is about. */
export interface ChoicePrompt {
	state:string;
	criteria:{ [criterion:string]:string };
	/** The choices of `criteria`, by name. */
	shown:{ [choice:string]:ShownChoice };
}

/**
 * The System One question for `choices`, exactly as the director asks it. Each Arc reads as whom it is about now
 * ({@link withTargets}), with their health and distance beside it ({@link targetNotes}). A list in an arg that takes
 * one thing, or marked to pick from (`pick`), is left as written, with how many it could be and the first two of those
 * it would be shown ({@link OpenList}). A choice whose first step picks no one, or whose first verb is cooling down
 * ({@link isReady}), is left out, and one that would do the same as an earlier choice is folded into it. Undefined when
 * no choice can run now.
 */
export function choicePrompt({ choices, verbs, targets = true, goal = '', limit = DEFAULT_MAX_OPTIONS_PER_PICK, order, ...input }:ChoicePromptInput):ChoicePrompt | undefined {
	const { catalog } = input;
	const all = Object.entries(choices);
	const reading:ListReading | undefined = catalog && { verbs, catalog, goal, limit, order, last: input.last };
	const able = all.flatMap(([name, choice]):[string, ShownChoice][] => {
		if (typeof choice === 'string' || !reading) {
			return [[name, { arc: choice, lists: [] }]];
		}
		const aimed = isReady(choice, reading.catalog) ? aimChoice(choice, reading) : undefined;
		return aimed ? [[name, aimed]] : [];
	});
	if (catalog && able.length === 0) {
		return undefined;
	}
	const line = (choice:Arc | string):string => (typeof choice === 'string' ? choice : formatArc(choice, verbs));
	const doing = new Set<string>();
	const shown = able.filter(([, choice]) => {
		const text = line(choice.arc);
		return !doing.has(text) && !!doing.add(text);
	});
	// A line names no one: it reads as an Arc of no steps does.
	const arcs = shown.map(([, choice]) => (typeof choice.arc === 'string' ? [] : choice.arc));
	const notes = catalog && targets ? targetNotes(arcs, verbs, catalog, input.details) : [];
	const listNotes = shown.map(([, choice]) => (catalog && targets ? choice.lists.map((list) => listNote(list, catalog, input.details)) : []));
	return {
		state: choiceState({ ...input, names: namesIn(arcs, verbs) }),
		criteria: Object.fromEntries(shown.map(([name, choice], i) => {
			const said = compact([notes[i] || undefined, ...listNotes[i]]).join('; ');
			return [name, `${line(choice.arc)}${said ? ` — ${said}` : ''}`];
		})),
		shown: Object.fromEntries(shown),
	};
}

/** Asks one question of a decision: its options by key; answers the key picked, or undefined for none. */
export type DecisionQuestion = (criteria:{ [criterion:string]:string })=>Promise<string | undefined>;

/**
 * Which of `prompt`'s choices, then whom each list the picked one leaves open comes to, in the order written: each its
 * own question, one row per one it may come to, worded as the choice aimed at them; a list with no more than it picks
 * needs none. A list picked several of asks once for each. Undefined when a question names nothing it asked.
 */
export async function decide(prompt:ChoicePrompt, verbs:VerbRegistry, catalog:Catalog | undefined, details:ChoiceStateInput['details'], ask:DecisionQuestion):Promise<Picked | undefined> {
	const [only, ...more] = Object.keys(prompt.criteria);
	const name = more.length > 0 ? await ask(prompt.criteria) : only;
	const choice = name === undefined ? undefined : prompt.shown[name];
	if (name === undefined || !choice) {
		return undefined;
	}
	const picks:{ [list:string]:string | string[] } = {};
	const named:{ [list:string]:string | string[] } = {};
	for (const list of choice.lists) {
		const ids:string[] = [];
		for (let n = 0; n < list.count; n++) {
			const left = list.shortlist.filter((c) => !ids.includes(c.entity.id));
			const keyed = keyedCandidates(left);
			const key = left.length > 1 ? await ask(candidateRows(choice.arc, list, keyed, ids, named, verbs, catalog, details)) : Object.keys(keyed)[0];
			const picked = key === undefined ? undefined : keyed[key];
			if (!picked) {
				return left.length === 0 && ids.length > 0 ? { name, picks } : undefined;
			}
			ids.push(picked.entity.id);
			picks[list.list] = list.count === 1 ? ids[0] : [...ids];
			named[list.list] = list.count === 1 ? entityName(picked.entity) : namesOf(ids, list);
		}
	}
	return { name, picks };
}

/**
 * A decision in a few words, for a log: the choice picked, and whom each list it left open came to among how many,
 * under the runner's names (`attack → EnemyHealer (of 5)`, `guard → Orc, Imp (2 of 6)`).
 */
export function decisionText({ name, picks }:Picked, choice:ShownChoice):string {
	const whom = choice.lists.flatMap((list) => {
		const ids = [picks?.[list.list] ?? []].flat();
		return ids.length > 0 ? [`${namesOf(ids, list).join(', ')} (${list.count === 1 ? '' : `${ids.length} `}of ${list.size})`] : [];
	});
	return whom.length > 0 ? `${name} → ${whom.join('; ')}` : name;
}

/** `ids` in `list`'s names. */
function namesOf(ids:string[], list:OpenList):string[] {
	return ids.map((id) => entityName(list.shortlist.find((c) => c.entity.id === id)!.entity));
}

/** Each of `candidates` by its name, a second of one name numbered (`Wolf_2`). */
function keyedCandidates(candidates:Candidate[]):{ [key:string]:Candidate } {
	const out:{ [key:string]:Candidate } = {};
	for (const c of candidates) {
		const base = entityName(c.entity);
		let key = base;
		for (let n = 2; Object.hasOwn(out, key); n++) {
			key = `${base}_${n}`;
		}
		out[key] = c;
	}
	return out;
}

/** The rows of a question of whom `list` comes to: the choice aimed at each, with what is so of them beside it. */
function candidateRows(arc:Arc | string, list:OpenList, keyed:{ [key:string]:Candidate }, ids:string[], named:{ [list:string]:string | string[] }, verbs:VerbRegistry, catalog:Catalog | undefined, details:ChoiceStateInput['details']):{ [criterion:string]:string } {
	return Object.fromEntries(Object.entries(keyed).map(([key, c]) => {
		const name = entityName(c.entity);
		const fill = list.count === 1 ? name : [...namesOf(ids, list), name];
		const line = typeof arc === 'string' ? arc : formatArc(aimArc(arc, verbs, { ...named, [list.list]: fill }), verbs);
		return [key, `${line} — ${candidateNote(c, list, catalog, details)}`];
	}));
}

/**
 * A few short lines, not a sight paragraph: the runner's own health, what it is doing, how its last choice went,
 * and the nearest other body when no choice names it. What each choice is about rides on that choice
 * ({@link targetNotes}), so a fast model reads a target's hp beside the choice that hits it.
 */
export function choiceState({ id, verb, last, catalog, names, details }:ChoiceStateInput):string {
	const health = catalog ? healthText(catalog.me, details) : '';
	const lines = [`You are ${id}${health ? `, ${health}` : ''}.`];
	if (verb) {
		lines.push(`Doing: ${verb}.`);
	}
	if (last) {
		lines.push(`Last choice: ${last.name}, ${last.result.status}${last.result.reason ? ` (${showNamingText(last.result.reason)})` : ''}.`);
	}
	const nearest = catalog && nearestOf('others', catalog);
	if (catalog && nearest && !names.includes(entityName(nearest))) {
		const place = placeOf(nearest, catalog);
		lines.push(`Nearest: ${entityName(nearest)}, ${place ? describe(place, details) : 'not here'}.`);
	}
	return lines.join('\n');
}

/**
 * Whom each of `arcs` is about now, one note per arc: `EnemyHealer 2/12 hp (lowest), 8 away, ahead`, `HealingPotion
 * carried`, or `Keep not in sight`. Among all the arcs' targets the lowest hp (as a share of max hp, so a full
 * healer never reads lowest beside a full knight) and the nearest are marked, so a small model that matches words
 * instead of comparing numbers still reads which is which. Everyone is called what the runner's mind calls them.
 * `''` for an arc that names no one.
 */
export function targetNotes(arcs:Arc[], verbs:VerbRegistry, catalog:Catalog, details?:ChoiceStateInput['details']):string[] {
	const self = entityName(catalog.me);
	const named = arcs.map((arc) => namesIn([arc], verbs).filter((name) => name !== self));
	const places = new Map(uniq(named.flat()).map((name) => [name, placeOf(nearestOf(name, catalog), catalog)]));
	const found = compact(places.values());
	const lowest = loneMin(found, (place) => place.hp && place.hp[0] / place.hp[1]);
	const nearest = loneMin(found, (place) => place.distance);
	return named.map((names) => names.map((name) => {
		const place = places.get(name);
		return `${name} ${place ? describe(place, details, place === lowest, place === nearest) : unseen(name, catalog)}`;
	}).join('; '));
}

/**
 * `arc` with each arg that takes one thing written as an expression (`others.filter("enemy").minBy(u => u.hp)`)
 * replaced by the one it picks now, under the runner's name for them, so a System One reads whom each choice is about.
 * A list there is left as written: its System One is to pick from it. Undefined when its first step picks no one: that
 * choice cannot run now. A later step's stays as written.
 */
export function withTargets(arc:Arc, verbs:VerbRegistry, catalog:Catalog):Arc | undefined {
	return aimChoice(arc, { verbs, catalog, goal: '', limit: DEFAULT_MAX_OPTIONS_PER_PICK })?.arc as Arc | undefined;
}

/** What reading a choice's lists takes: the verbs, its view, its goal, the limit, the game's order and the last pick. */
interface ListReading {
	verbs:VerbRegistry;
	catalog:Catalog;
	goal:string;
	limit:number;
	order?:ChoicePromptInput['order'];
	last?:LastChoice;
}

/** `arc` as {@link withTargets} aims it, with the lists it leaves to pick from, each once; undefined when it cannot run now. */
function aimChoice(arc:Arc, reading:ListReading):ShownChoice | undefined {
	const lists:OpenList[] = [];
	const aimed = aimSteps(arc, reading.verbs, reading, lists, true);
	return aimed && { arc: aimed, lists };
}

function aimSteps(arc:Arc, verbs:VerbRegistry, reading:ListReading, lists:OpenList[], first:boolean):Arc | undefined {
	const aimed:Arc = [];
	for (const [i, step] of arc.entries()) {
		const next = aimStep(step, verbs, reading, lists, first && i === 0);
		if (!next) {
			return undefined;
		}
		aimed.push(next);
	}
	return aimed;
}

function aimStep(step:Step, verbs:VerbRegistry, reading:ListReading, lists:OpenList[], first:boolean):Step | undefined {
	const spec = verbs.get(step.verb);
	const args = { ...step.args };
	for (const [key, value] of Object.entries(args)) {
		if (isArc(value)) {
			const inner = aimSteps(value, verbsInside(step, verbs, key), reading, lists, first);
			if (!inner) {
				return undefined;
			}
			args[key] = inner;
			continue;
		}
		const slot = pickSlot(spec, key, value);
		const read = slot && readList(slot, reading);
		if (!slot || !read) {
			continue;
		}
		if (read.length === 0 && first) {
			return undefined;
		}
		const sorted = read.length > slot.count ? ordered(read, { verb: step.verb, arg: key, list: slot.list }, reading) : read;
		if (read.length > slot.count && !lists.some((list) => list.list === slot.list)) {
			lists.push({
				verb: step.verb, arg: key, ...slot, size: read.length, shortlist: sorted.slice(0, reading.limit),
				lowest: loneMin(read, (c) => c.hp && c.hp[0] / c.hp[1])?.entity, nearest: loneMin(read, (c) => c.distance)?.entity,
			});
		}
		else if (read.length > 0 && read.length <= slot.count) {
			const names = read.map((c) => entityName(c.entity));
			args[key] = slot.count === 1 ? names[0] : names;
		}
	}
	return { ...step, args };
}

/**
 * Those `slot`'s list may come to now, the runner never among them; undefined where it is no list to pick from: a name
 * of one thing (`Wolf` while a thing is called exactly that), or what does not read as anyone. A bare name that names
 * no one thing is the things in sight it is a tag of (`Wolf` the wolves). An expression of one thing is that one.
 */
function readList(slot:PickSlot, { catalog }:ListReading):Candidate[] | undefined {
	const bare = /^[A-Za-z_]\w*$/.test(slot.list);
	const things = bare ? [catalog.me, ...catalogEntities(catalog)] : [];
	if (bare && things.some((e) => e.id === slot.list || e.name === slot.list)) {
		return undefined;
	}
	const r = evaluate(slot.list, listingAll(catalog));
	if (r.error) {
		return bare ? undefined : [];
	}
	const entities = r.value.kind === 'entity' ? [r.value.value] : r.value.kind === 'list' ? r.value.value.flatMap((v) => (v.kind === 'entity' ? [v.value] : [])) : [];
	if (bare && entities.length === 0) {
		return undefined;
	}
	return entities.filter((e) => e.id !== catalog.me.id).map((entity) => ({ entity, distance: distanceFrom(entity, catalog), hp: hpOf(entity) }));
}

/**
 * Why one of a list stands out ahead of the rest, in this order, in the library's order of a list to pick from: the
 * rest follow from the nearest. A new reason is a row.
 */
interface Standout {
	/** Those of `candidates` it puts ahead, in order. */
	find(candidates:readonly Candidate[], reading:ListReading, place:PickPlace):Candidate[];
}

/** The library's reasons one of a list is shown ahead of the rest ({@link Standout}). Data a port copies as it is. */
export const STANDOUTS:readonly Standout[] = [
	// The lone lowest in health, as a share of its full health, where the game reports health.
	{ find: (candidates) => compact([loneMin(candidates, (c) => c.hp && c.hp[0] / c.hp[1])]) },
	// Whom the goal names.
	{ find: (candidates, { goal }) => candidates.filter((c) => [c.entity.id, entityName(c.entity)].some((word) => new RegExp(`\\b${escaped(word)}\\b`).test(goal))) },
	// Whom this step picked last time, so a fight stays on its target.
	{ find: (candidates, { last }, { list }) => candidates.filter((c) => [last?.picks?.[list] ?? []].flat().includes(c.entity.id)) },
];

function escaped(word:string):string {
	return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `candidates` in the library's order ({@link STANDOUTS}, then the nearest first), then the game's over it. */
function ordered(candidates:Candidate[], place:PickPlace, reading:ListReading):Candidate[] {
	const ahead = uniq(STANDOUTS.flatMap((standout) => standout.find(candidates, reading, place)));
	const rest = sortBy(candidates.filter((c) => !ahead.includes(c)), (c) => c.distance ?? Infinity);
	const library = [...ahead, ...rest];
	return reading.order ? reading.order(place, library) : library;
}

/** `100 to pick from: Goblin 3/12 hp (badly hurt, lowest), 8 away, ahead; Orc …`: how many, and the first two shown. */
function listNote(list:OpenList, catalog:Catalog, details:ChoiceStateInput['details']):string {
	const many = list.count === 1 ? `${list.size} to pick from` : `${list.count} of ${list.size} to pick`;
	return `${many}: ${list.shortlist.slice(0, PREVIEWED).map((c) => candidateNote(c, list, catalog, details)).join('; ')}`;
}

/** `Goblin 3/12 hp (badly hurt, lowest), 8 away, ahead`: one of a list, marked where it stands out among them all. */
function candidateNote(c:Candidate, list:OpenList, catalog:Catalog | undefined, details:ChoiceStateInput['details']):string {
	const place = catalog && placeOf(c.entity, catalog, c.distance);
	const name = entityName(c.entity);
	return `${name} ${place ? describe(place, details, c.entity === list.lowest, c.entity === list.nearest) : 'not in sight'}`;
}

/** Whether `arc`'s first verb is off cooldown by the host's `isReady`; ready when the host tracks none. */
function isReady(arc:Arc, catalog:Catalog):boolean {
	const verb = firstStep(arc)?.verb;
	if (!verb || !catalog.fns.has('isReady')) {
		return true;
	}
	const r = evaluate(`isReady(me, ${JSON.stringify(verb)})`, catalog);
	return r.error !== undefined || r.value.kind !== 'bool' || r.value.value;
}

/** Every `id` arg in `arcs`, nested arcs too, in the order written. */
export function namesIn(arcs:Arc[], verbs:VerbRegistry):string[] {
	const out = new Set<string>();
	for (const arc of arcs) {
		eachStep(arc, verbs, (step, registry) => {
			const spec = registry.get(step.verb);
			for (const [key, value] of Object.entries(step.args)) {
				if (argKind(spec, key) === 'id' && typeof value === 'string' && /^[A-Za-z_]\w*$/.test(value)) {
					out.add(value);
				}
				if (argKind(spec, key) === 'bundle' && isCountMap(value)) {
					for (const name of Object.keys(value)) {
						out.add(name);
					}
				}
			}
		});
	}
	return [...out];
}

/** The one `expr` names, or the nearest of the many it names (`Faye`, `others`). */
function nearestOf(expr:string, catalog:Catalog):ExprEntity | undefined {
	const r = evaluate(expr, catalog);
	if (r.error) {
		return undefined;
	}
	if (r.value.kind === 'entity') {
		return r.value.value;
	}
	const nearest = r.value.kind === 'list' ? evaluate(`${expr}.minBy(o => distance(me, o))`, catalog) : undefined;
	return nearest && !nearest.error && nearest.value.kind === 'entity' ? nearest.value.value : undefined;
}

/** `carried` when the runner carries `name`, else `not in sight`: an item for sale or a far place is not "not here". */
function unseen(name:string, catalog:Catalog):string {
	const r = evaluate(`isCarrying("${name}")`, catalog);
	return !r.error && r.value.kind === 'bool' && r.value.value ? 'carried' : 'not in sight';
}

/**
 * Where `entity` is from the runner, and what is so of it; undefined when not here. Its distance is read straight from
 * the view (or handed over, measured already), its side asked of the view.
 */
function placeOf(entity:ExprEntity | undefined, catalog:Catalog, measured?:number):Place | undefined {
	const distance = entity && (measured ?? distanceFrom(entity, catalog));
	if (!entity || distance === undefined) {
		return undefined;
	}
	const names = new Names(catalog.names).set('it', { kind: 'entity', value: entity });
	const at:Catalog = { ...catalog, names };
	const isMet = (expr:string):boolean => {
		const r = evaluate(expr, at);
		return !r.error && r.value.kind === 'bool' && r.value.value;
	};
	const side = isMet('isBehind(me, it)') ? 'behind' : isMet('isLeft(me, it)') ? 'left' : isMet('isRight(me, it)') ? 'right' : 'ahead';
	return { entity, distance, side, hp: hpOf(entity) };
}

interface Place {
	entity:ExprEntity;
	distance:number;
	side:string;
	hp?:[number, number];
}

/**
 * `close friend, 9/12 hp, 4 away, left`: each detail with words for a choice (`Wording.Choice`), `(lowest)` after the
 * hp and `(nearest)` after the distance when marked.
 */
function describe(place:Place, details:ChoiceStateInput['details'], lowest = false, nearest = false):string {
	const told = detailWords(place.entity, details, lowest ? ['lowest'] : []);
	return [...told, `${Math.round(place.distance)} away${nearest ? ' (nearest)' : ''}`, place.side].join(', ');
}

/** `entity` as a seen row, as much of it as its view holds: what detail rows read. */
function seenRow(entity:ExprEntity):SeenObject {
	const hp = hpOf(entity);
	return { id: entity.id, point: [], tags: entity.tags, ...hp ? { hp: hp[0], maxHP: hp[1] } : {} };
}

/** What `details` tell of `entity` in a choice, in order, its health with what it means and `marks` ({@link healthText}). */
function detailWords(entity:ExprEntity, details:ChoiceStateInput['details'], marks:string[] = []):string[] {
	const row = seenRow(entity);
	return Object.entries(detailRows(details)).flatMap(([key, detail]) => (key === 'hp' ? healthText(entity, details, marks) : detail.words(row, Wording.Choice)) || []);
}

/**
 * `3/12 hp (badly hurt, lowest)`: the health as `details`' `hp` row words it in a choice, with what it means, since a
 * model that scores one token does not read `3/28` as nearly dead. Badly hurt is a third or less. `''` where the row
 * says nothing.
 */
function healthText(entity:ExprEntity, details:ChoiceStateInput['details'], marks:string[] = []):string {
	const hp = hpOf(entity);
	const words = hp && detailRows(details).hp?.words(seenRow(entity), Wording.Choice);
	const all = hp ? [...(hp[0] <= hp[1] / 3 ? ['badly hurt'] : []), ...marks] : [];
	return words ? `${words}${all.length > 0 ? ` (${all.join(', ')})` : ''}` : '';
}

/** The one with the lowest `value` among two or more, or undefined on a tie or when fewer have one. */
function loneMin<T>(items:readonly T[], value:(item:T)=>number | undefined):T | undefined {
	const scored = sortBy(items.flatMap((item) => {
		const v = value(item);
		return v === undefined ? [] : [{ item, v }];
	}), (entry) => entry.v);
	return scored.length >= 2 && scored[0].v < scored[1].v ? scored[0].item : undefined;
}

/** `[hp, maxHP]`, or undefined when the host reports none. */
function hpOf(entity:ExprEntity):[number, number] | undefined {
	const hp = entity.fields?.hp;
	const maxHP = entity.fields?.maxHP;
	return hp?.kind === 'number' && maxHP?.kind === 'number' ? [hp.value, maxHP.value] : undefined;
}
