import { RESERVED_TAGS } from '../world/world-types.js';
import { Grouping, Relation, type BearingMode, type SeenGroup, type Grouper, type GrouperCtx, type SeenControl, type SeenObject } from './perception-types.js';
import { itemText } from './carrying.js';
import { getOrAdd, maxBy, minBy, sortBy, sumBy, toMap, uniqBy } from '../utils/collections.js';
import { upperFirst } from '../text.js';

/** Where a thing's details are told: in sight, in a collective's roster and unit files, in a choice a System One makes. */
export enum Wording {
	Sight = 'sight', Roster = 'roster', Choice = 'choice',
	/** Sight's word for a thing it only glances at: its first few controls by name and what they take, no value. */
	Glance = 'glance',
}

/** The most controls a glance at a thing names, the rest counted. */
const GLANCED_CONTROLS = 4;

/**
 * `controls` as `where` tells them: each with its value and what it takes (`heat: 3 (0 to 10), Stoke (uses 1 Paper)`),
 * then what its thing `holds` of what they use (`; holds 2 Paper`); or at a glance the first few with what they take
 * alone (`heat (0 to 10), Stoke`) and how many more.
 */
function controlsWords(controls:readonly SeenControl[] | undefined, holds:string | undefined, where:Wording):string | undefined {
	if (!controls?.length) {
		return undefined;
	}
	if (where !== Wording.Glance) {
		const each = controls.map(({ name, value, takes }) => (takes === undefined ? name : `${name}${value === undefined ? '' : `: ${value}`} (${takes})`));
		return `controls: ${each.join(', ')}${holds === undefined ? '' : `; holds ${holds}`}`;
	}
	const more = controls.length - GLANCED_CONTROLS;
	return `controls: ${controls.slice(0, GLANCED_CONTROLS).map(({ name, takes }) => (takes === undefined ? name : `${name} (${takes})`)).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** One detail of `thing` as it is told `where`, or nothing to leave it out. */
export type DetailWords = (thing:SeenObject, where:Wording)=>string | undefined;

/** One detail told of a thing after its name ({@link DETAILS}). */
export interface Detail {
	words:DetailWords;
	/** The fields of a seen row it tells: what is only dimly made out is shown without them, unless `dim`. */
	fields?:readonly (keyof SeenObject)[];
	/** Told of what is only dimly made out too (whose it is, the game's note). */
	dim?:boolean;
}

/**
 * How two things read as one phrase, by relation (`SeenObject.attachMode`): `{figure}` the thing, `{ground}` what it is
 * on, in or by. Data a port copies as it is.
 */
export const RELATIONS:{ readonly [relation:string]:string } = {
	[Relation.On]: '{figure} on {ground}',
	[Relation.In]: '{figure} in {ground}',
	[Relation.Under]: '{figure} beneath {ground}',
	[Relation.Worn]: '{ground} wearing {figure}',
	[Relation.Held]: '{ground} holding {figure}',
	// Two things close together that nothing else relates.
	[Relation.Near]: '{figure} next to {ground}',
};

/** How a crowd reads where its tag has no row of its own (`crowdsOf`): "20 trees 20m in front of you, TreesA". */
const CROWD = '{count} {plural} {distance} {where}, {name}';

/**
 * What is told of a thing after its name, detail by detail, in this order: whose it is, its health, the game's note, how
 * it looks, what it is doing, its controls and what it carries (last, its list running to the end). A game's own row is told before
 * `carrying`.
 */
export const DETAILS:{ readonly [detail:string]:Detail } = {
	owner: { words: (o) => o.owner?.trim() || undefined, fields: ['owner'], dim: true },
	hp: { words: (o) => (o.hp !== undefined && o.maxHP !== undefined ? `${o.hp}/${o.maxHP} hp` : undefined), fields: ['hp', 'maxHP'] },
	note: { words: (o) => o.note?.trim() || undefined, fields: ['note'], dim: true },
	looks: { words: (o) => o.looks?.trim() || undefined, fields: ['looks'] },
	doing: { words: (o) => o.doing?.trim() || undefined, fields: ['doing'] },
	controls: { words: (o, where) => controlsWords(o.controls, o.holds, where), fields: ['controls'], dim: true },
	carrying: { words: (o) => (o.carryingText || o.carrying?.length ? `carrying: ${o.carryingText || o.carrying!.map(itemText).join(', ')}` : undefined), fields: ['carrying'] },
};

/** `DETAILS` with `rows` over them, a game's own before `carrying`. */
export function detailRows(rows:{ readonly [detail:string]:Detail } = {}):{ readonly [detail:string]:Detail } {
	const { carrying, ...first } = { ...DETAILS, ...rows };
	return { ...first, carrying };
}

/** `thing`'s health as `details` (over `DETAILS`) tell it `where`, after a space; nothing without any. */
export function healthWords(thing:SeenObject, details:{ readonly [detail:string]:Detail } | undefined, where:Wording):string {
	const words = detailRows(details).hp?.words(thing, where);
	return words ? ` ${words}` : '';
}

/** Every detail `details` tells of `thing` `where`, in order. */
export function detailsOf(thing:SeenObject, details:{ readonly [detail:string]:Detail }, where:Wording):string[] {
	return Object.values(details).flatMap((detail) => detail.words(thing, where) || []);
}

/** How the library words the game's things wherever a mind only reads them, never a name it reads back (`withStringifiers`). */
export interface Stringifiers {
	/**
	 * How two things read as one phrase, by relation (`SeenObject.attachMode`): rows over `RELATIONS`, `{figure}` the
	 * thing and `{ground}` what it is on, in or by (`{ riding: '{figure} riding {ground}' }`).
	 */
	relations?:{ readonly [relation:string]:string };
	/**
	 * Rows over `GROUPERS`, by name: a grouper of its own, or its own in place of a stock one (`{ crowds: crowdsOf({ trash:
	 * 'Trash ({count} things) {distance} {where}' }) }` reads "Trash (7 things) 30m ahead").
	 */
	groupers?:{ readonly [grouping:string]:Grouper };
	/** Which groupers fold what characters see, by their rows. Default: every row. */
	groups?:readonly Grouping[];
	/** What is told of a thing after its name: rows over `DETAILS`, each wording one detail where it is told, or none to leave it out. */
	details?:{ readonly [detail:string]:Detail };
	/** What distances are told in: `m`, `pace` (default), wherever sight, hearing and noisy verbs' help say them. */
	unit?:string;
	/**
	 * How where things are is told, in the world's axes (`geometry.axes`): `BearingMode.Relative` (default), "Mira 12m to
	 * your right"; `Absolute`, "Mira 12m south"; `Both`, "Mira 12m to your right (south)". Heard sounds are told so too.
	 */
	bearing?:BearingMode;
	/** Decimals a number that is not whole is written with (`observe`'s answers, `{holes}`, a step's text args); a whole number is written bare. Default 1. */
	decimals?:number;
}

function isBareToken(text:string):boolean {
	const body = text.replace(/^what seems to be /, '').trimStart();
	return body.startsWith('*') || /^[A-Z]/.test(body);
}

function indefinite(text:string):string {
	const body = text.replace(/^what seems to be /, '');
	if (/^(a|an|the|\*)\b/i.test(body) || isBareToken(text)) {
		return text;
	}
	const article = /^[aeiou]/i.test(body) ? 'an ' : 'a ';
	if (text.startsWith('what seems to be ')) {
		return `what seems to be ${article}${body}`;
	}
	return `${article}${text}`;
}

/** `relation`'s row with `figure` and `ground` in it; a relation with no row reads as `on`. */
function related(relations:GrouperCtx['relations'], relation:string, figure:string, ground:string):string {
	return filled(relations[relation] ?? relations[Relation.On], { figure, ground });
}

/** `row` with each `{hole}` it holds replaced by its word in `words`; a hole with no word stays as written. */
function filled(row:string, words:{ readonly [hole:string]:string }):string {
	return row.replace(/\{(\w+)\}/g, (all, hole:string) => words[hole] ?? all);
}

/** `A`, `A and B`, `A, B and C`. */
function listed(names:string[]):string {
	return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}

/**
 * Everything attached to one ground the same way, as one phrase: `Forager and Angler on Bridge`, `Bread and Key in
 * Chest`, `Guard wearing Helmet and Cloak`. The ground is the one with the nearest figure; its note stays on it.
 */
const attached:Grouper = {
	tier: 90,
	group(things, look) {
		const byID = toMap(things, (o) => o.id);
		let bestFigure:SeenObject | undefined;
		let bestGround:SeenObject | undefined;
		let bestSpan = Infinity;
		for (const fig of things) {
			if (!fig.attachedTo) {
				continue;
			}
			const ground = byID.get(fig.attachedTo);
			if (!ground) {
				continue;
			}
			const span = look.distance(fig, ground);
			if (Number.isFinite(span) && span < bestSpan) {
				bestSpan = span;
				bestFigure = fig;
				bestGround = ground;
			}
		}
		if (!bestFigure || !bestGround) {
			return undefined;
		}
		const ground = bestGround;
		const mode = bestFigure.attachMode;
		const figures = things.filter((o) => o.attachedTo === ground.id && o.attachMode === mode);
		// The ground's own details stay on it, as the thing it becomes.
		const text = related(look.relations, mode ?? Relation.On, listed(figures.map((o) => look.noun(o) + look.details(o))), look.noun(ground));
		return { text, things: [ground, ...figures], becomes: ground };
	},
};

function pluralStem(word:string):string {
	if (word.length > 3 && /us$/i.test(word)) {
		return word.replace(/us$/i, (m) => m[0] === 'U' ? 'I' : 'i');
	}
	if (/[^aeiou]y$/i.test(word)) {
		return word.replace(/y$/i, (m) => m === 'Y' ? 'IES' : 'ies');
	}
	if (/(?:s|x|z|ch|sh)$/i.test(word)) {
		return `${word}es`;
	}
	return `${word}s`;
}

function possessiveMark(plural:string, mark:string):string {
	return /s$/i.test(plural) ? `${plural}${mark}` : `${plural}${mark}s`;
}

export function basicPluralize(word:string):string {
	if (/s['’]$/i.test(word)) {
		return word;
	}
	const poss = word.match(/['’]s$/i);
	if (poss) {
		return possessiveMark(pluralStem(word.slice(0, -2)), poss[0][0]);
	}
	return pluralStem(word);
}

/**
 * The stock crowd grouper, worded by tag: three or more things sharing a tag, beyond sight's `near.within` and no
 * character, read as one phrase. `rows` go over the stock row, `'*'` for every tag without one: `{count}`, `{plural}`
 * and `{tag}` the tag, `{distance}` and `{where}` the way to the crowd's middle, and `{name}` a name that leads to its
 * member nearest the one looking (`go_to(TreesA)`). `crowdsOf({ tree: 'Forest of {count} trees, {distance} {where}' })`
 * reads "Forest of 20 trees, 20m in front of you".
 */
export function crowdsOf(rows:{ readonly [tag:string]:string } = {}):Grouper {
	const words:{ readonly [tag:string]:string } = { '*': CROWD, ...rows };
	const reserved:readonly string[] = Object.values(RESERVED_TAGS);
	return {
		tier: 40,
		group(things, look) {
			const far = things.filter((o) => !look.isNear(o) && !o.tags.some((t) => reserved.includes(t)));
			const counts = new Map<string, SeenObject[]>();
			for (const obj of far) {
				for (const tag of obj.tags) {
					getOrAdd(counts, tag, () => []).push(obj);
				}
			}
			let bestTag = '';
			let bestList:SeenObject[] = [];
			for (const [tag, list] of counts) {
				const unique = uniqBy(list, (o) => o.id);
				if (unique.length < 3) {
					continue;
				}
				if (unique.length > bestList.length) {
					bestTag = tag;
					bestList = unique;
				}
			}
			if (bestList.length < 3) {
				return undefined;
			}
			const claimed = new Set(bestList.map((o) => o.id));
			const middle = bestList[0].point.map((none, axis) => sumBy(bestList, (o) => o.point[axis]) / bestList.length);
			const row = words[bestTag] ?? words['*'];
			return {
				text: filled(row, { count: String(bestList.length), plural: look.pluralize(bestTag), tag: bestTag, distance: look.measure(middle), where: look.where(middle) }).replace(/ +/g, ' ').trim(),
				things: far.filter((o) => claimed.has(o.id)),
				at: minBy(bestList, (o) => look.distance(o, look.self)),
				kind: upperFirst(look.pluralize(bestTag)),
			};
		},
	};
}

/** `Rosa (16/28 hp, ally Knight) next to a crate`: each named as alone, details and all. */
function pairPhrase(figure:SeenObject, ground:SeenObject, look:GrouperCtx):string {
	const named = (obj:SeenObject):string => {
		const noun = look.noun(obj);
		return (isBareToken(noun) ? noun : indefinite(noun)) + look.details(obj);
	};
	return related(look.relations, Relation.Near, named(figure), named(ground));
}

/** Two seen things and how far apart they are. */
interface ClosePair { a:SeenObject; b:SeenObject; apart:number }

/** Each look's pairs within reach (`closePairs`), and every thing they were found among. */
const CLOSE_BY_LOOK = new WeakMap<GrouperCtx, { among:Set<SeenObject>; pairs:ClosePair[] }>();

/**
 * Every two of `things` within `reach` of each other, found once a look (sweep and prune, along the axis they spread
 * most on) and kept for its later rounds; a thing new to the look (one a group became) is weighed against all.
 */
function closePairs(things:readonly SeenObject[], reach:number, look:GrouperCtx):ClosePair[] {
	const add = (pairs:ClosePair[], a:SeenObject, b:SeenObject):void => {
		const apart = look.distance(a, b);
		if (Number.isFinite(apart) && apart <= reach) {
			pairs.push({ a, b, apart });
		}
	};
	const known = CLOSE_BY_LOOK.get(look);
	if (!known) {
		const axes = things[0]?.point.map((none, axis) => axis) ?? [];
		const spread = (axis:number):number => {
			const mean = sumBy([...things], (o) => o.point[axis]) / things.length;
			return sumBy([...things], (o) => (o.point[axis] - mean) ** 2);
		};
		const axis = maxBy(axes, spread) ?? 0;
		const order = sortBy([...things], (o) => o.point[axis]);
		const pairs:ClosePair[] = [];
		for (let k = 0; k < order.length; k++) {
			for (let m = k + 1; m < order.length && order[m].point[axis] - order[k].point[axis] <= reach; m++) {
				add(pairs, order[k], order[m]);
			}
		}
		CLOSE_BY_LOOK.set(look, { among: new Set(things), pairs });
		return pairs;
	}
	for (const o of things.filter((thing) => !known.among.has(thing))) {
		known.among.forEach((other) => add(known.pairs, other, o));
		known.among.add(o);
	}
	return known.pairs;
}

/**
 * Two different things within `clusterFactor` of each other that nothing else relates, as one phrase (the `near`
 * relation): the closest two, and of two as close, those later in `things`.
 */
const pairs:Grouper = {
	tier: 10,
	group(things, look) {
		if (look.clusterFactor <= 0 || things.length < 2) {
			return undefined;
		}
		const index = new Map(things.map((o, i) => [o, i]));
		let best:{ first:number; second:number; apart:number } | undefined;
		for (const { a, b, apart } of closePairs(things, look.clusterFactor, look)) {
			const i = index.get(a);
			const j = index.get(b);
			if (i === undefined || j === undefined || look.noun(a) === look.noun(b)) {
				continue;
			}
			const [first, second] = i < j ? [i, j] : [j, i];
			if (!best || apart < best.apart || (apart === best.apart && (first > best.first || (first === best.first && second > best.second)))) {
				best = { first, second, apart };
			}
		}
		if (!best) {
			return undefined;
		}
		const { ground, figure } = look.groundAndFigure(things[best.first], things[best.second]);
		return { text: pairPhrase(figure, ground, look), things: [things[best.first], things[best.second]] };
	},
};

/** The library's groupers, by name: a game's `withStringifiers({ groupers })` rows go over them. Data a port copies as it is. */
export const GROUPERS:{ readonly [grouping:string]:Grouper } = {
	[Grouping.Attached]: attached,
	[Grouping.Crowds]: crowdsOf(),
	[Grouping.Pairs]: pairs,
};

/** The groupers `groups` names, from `groupers` over `GROUPERS`: every row where none are named. */
export function groupersOf(groups:readonly Grouping[] | undefined, groupers:{ readonly [grouping:string]:Grouper } = {}):Grouper[] {
	const table = { ...GROUPERS, ...groupers };
	return (groups ?? Object.keys(table)).map((grouping) => {
		const grouper = table[grouping];
		if (!grouper) {
			throw new Error(`no grouper '${grouping}' in GROUPERS or the game's groupers`);
		}
		return grouper;
	});
}

/** `group`'s text with the holes sight fills: `{count}`, and the way to its `at` and the name `name` gives it (`{name}`). */
export function groupText(group:SeenGroup, look:GrouperCtx, name:(id:string, kind:string)=>string):string {
	const { at } = group;
	const words:{ [hole:string]:string } = { count: String(group.things.length) };
	if (at) {
		words.distance = look.measure(at.point);
		words.where = look.where(at.point);
	}
	if (at && group.text.includes('{name}')) {
		words.name = name(at.id, group.kind ?? 'Group');
	}
	return filled(group.text, words);
}
