import { showNamingText, type NamingText } from './text-with-ids.js';
import { evaluate } from '../expr/eval.js';
import { entityName, Names, type Catalog, type ExprEntity } from '../expr/expr-types.js';
import { argKind, type VerbRegistry } from '../arc/stock-verbs.js';
import { formatArc } from '../arc/arc-format.js';
import { eachStep, firstStep, isArc, isCountMap, verbsInside, type Arc, type Step } from '../arc/arc-types.js';
import type { LastChoice } from '../arc/run.js';
import { compact, sortBy, uniq } from '../utils/collections.js';
import { detailRows, Wording, type Detail } from '../perception/stringifiers.js';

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
export type ChoiceStateInput = {
	id:string;
	/** The verb running before this `choose`, or `''`. */
	verb:string;
	last?:LastChoice;
	catalog?:Catalog;
	/** Rows over `DETAILS` (`withStringifiers`): health reads by its `hp` row, told `Wording.Choice`. */
	details?:{ readonly [detail:string]:Detail };
	/** The characters, things and places the choices name: the nearest body gets its own line only if not one. */
	names:string[];
};

export type ChoicePromptInput = Omit<ChoiceStateInput, 'names'> & {
	/** Each choice by name: its Arc, or the line a game's own code goes by ({@link CodeChoice}), which is read as it is. */
	choices:{ [choice:string]:Arc | string };
	verbs:VerbRegistry;
	/** Whether each choice shows whom it is about now, with their health and distance. Default true. */
	targets?:boolean;
};

/** What a System One is asked: the {@link choiceState} and each shown choice's arc beside whom it is about. */
export type ChoicePrompt = { state:string; criteria:{ [criterion:string]:string } };

/**
 * The System One question for `choices`, exactly as the director asks it. Each Arc reads as whom it is about now
 * ({@link withTargets}), with their health and distance beside it ({@link targetNotes}). A choice whose target
 * expression picks no one, or whose first verb is cooling down ({@link isReady}), is left out, and one that would do the same as an earlier choice is folded into it.
 * Undefined when no choice can run now.
 */
export function choicePrompt({ choices, verbs, targets = true, ...input }:ChoicePromptInput):ChoicePrompt | undefined {
	const { catalog } = input;
	const all = Object.entries(choices);
	const able = all.flatMap(([name, choice]):[string, Arc | string][] => {
		const aimed = !catalog || typeof choice === 'string' ? choice : isReady(choice, catalog) ? withTargets(choice, verbs, catalog) : undefined;
		return aimed === undefined ? [] : [[name, aimed]];
	});
	if (catalog && able.length === 0) {
		return undefined;
	}
	const line = (choice:Arc | string):string => (typeof choice === 'string' ? choice : formatArc(choice, verbs));
	const doing = new Set<string>();
	const shown = (able.length > 0 ? able : all).filter(([, choice]) => {
		const text = line(choice);
		return !doing.has(text) && !!doing.add(text);
	});
	// A line names no one: it reads as an Arc of no steps does.
	const arcs = shown.map(([, choice]) => (typeof choice === 'string' ? [] : choice));
	const notes = catalog && targets ? targetNotes(arcs, verbs, catalog, input.details) : [];
	return {
		state: choiceState({ ...input, names: namesIn(arcs, verbs) }),
		criteria: Object.fromEntries(shown.map(([name, choice], i) => [name, `${line(choice)}${notes[i] ? ` — ${notes[i]}` : ''}`])),
	};
}

/**
 * A few short lines, not a sight paragraph: the runner's own health, what it is doing, how its last choice went,
 * and the nearest other body when no choice names it. What each choice is about rides on that choice
 * ({@link targetNotes}), so a fast model reads a target's hp beside the choice that hits it.
 */
export function choiceState({ id, verb, last, catalog, names, details }:ChoiceStateInput):string {
	const health = catalog ? healthOf(catalog.me, details) : '';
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
 * `arc` with each `id` arg written as an expression (`others.filter("enemy").minBy(u => u.hp)`) replaced by the
 * one it picks now, under the runner's name for them, so a System One reads whom each choice is about. Undefined
 * when its first step's expression picks no one: that choice cannot run now. A later step's stays as written.
 */
export function withTargets(arc:Arc, verbs:VerbRegistry, catalog:Catalog, first = true):Arc | undefined {
	const aimed:Arc = [];
	for (const [i, step] of arc.entries()) {
		const next = aimStep(step, verbs, catalog, first && i === 0);
		if (!next) {
			return undefined;
		}
		aimed.push(next);
	}
	return aimed;
}

function aimStep(step:Step, verbs:VerbRegistry, catalog:Catalog, first:boolean):Step | undefined {
	const spec = verbs.get(step.verb);
	const args = { ...step.args };
	for (const [key, value] of Object.entries(args)) {
		if (isArc(value)) {
			const inner = withTargets(value, verbsInside(step, verbs, key), catalog, first);
			if (!inner) {
				return undefined;
			}
			args[key] = inner;
		}
		else if (argKind(spec, key) === 'id' && key !== spec?.groupArg && typeof value === 'string' && /[(.]/.test(value)) {
			const target = nearestOf(value, catalog);
			if (!target && first) {
				return undefined;
			}
			args[key] = target ? entityName(target) : value;
		}
	}
	return { ...step, args };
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

/** Where `entity` is from the runner, and its health when the host reports it; undefined when not here. */
function placeOf(entity:ExprEntity | undefined, catalog:Catalog):Place | undefined {
	if (!entity) {
		return undefined;
	}
	const names = new Names(catalog.names).set('it', { kind: 'entity', value: entity });
	const at:Catalog = { ...catalog, names };
	const distance = evaluate('distance(me, it)', at);
	if (distance.error || distance.value.kind !== 'number') {
		return undefined;
	}
	const isMet = (expr:string):boolean => {
		const r = evaluate(expr, at);
		return !r.error && r.value.kind === 'bool' && r.value.value;
	};
	const side = isMet('isBehind(me, it)') ? 'behind' : isMet('isLeft(me, it)') ? 'left' : isMet('isRight(me, it)') ? 'right' : 'ahead';
	return { distance: distance.value.value, side, hp: hpOf(entity) };
}

type Place = { distance:number; side:string; hp?:[number, number] };

/** `9/12 hp, 4 away, left`, with `(lowest)` after the hp and `(nearest)` after the distance when marked. */
function describe(place:Place, details:ChoiceStateInput['details'], lowest = false, nearest = false):string {
	const text = place.hp && healthText(place.hp, details, lowest ? ['lowest'] : []);
	const health = text ? `${text}, ` : '';
	return `${health}${Math.round(place.distance)} away${nearest ? ' (nearest)' : ''}, ${place.side}`;
}

/**
 * `3/12 hp (badly hurt, lowest)`: the health as `details`' `hp` row words it, with what it means, since a model that
 * scores one token does not read `3/28` as nearly dead. Badly hurt is a third or less. `''` where the row says nothing.
 */
function healthText([hp, maxHP]:[number, number], details:ChoiceStateInput['details'], marks:string[] = []):string {
	const words = detailRows(details).hp?.words({ id: '', point: [], tags: [], hp, maxHP }, Wording.Choice);
	const all = [...(hp <= maxHP / 3 ? ['badly hurt'] : []), ...marks];
	return words ? `${words}${all.length > 0 ? ` (${all.join(', ')})` : ''}` : '';
}

/** The one with the lowest `value` among two or more, or undefined on a tie or when fewer have one. */
function loneMin<T>(items:T[], value:(item:T)=>number | undefined):T | undefined {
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

/** `9/12 hp`, or `''` when the host reports none. */
function healthOf(entity:ExprEntity, details:ChoiceStateInput['details']):string {
	const hp = hpOf(entity);
	return hp ? healthText(hp, details) : '';
}
