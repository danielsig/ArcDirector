import { RESERVED_TAGS, type Vec } from '../world/world-types.js';
import { rightOf, toLocal, type Axes } from '../world/axes.js';
import { add, distance as pointDistance, dot, sub } from '../world/vec.js';
import { defaultLandmarkTier, groundAndFigure } from './ground.js';
import { basicPluralize, detailRows, detailsOf, groupersOf, groupText, RELATIONS, Wording, type Detail } from './stringifiers.js';
import { builtinLodLayers } from './lod.js';
import { Bearing, BearingMode } from './perception-types.js';
import type {
	Sighting,
	SightOpts,
	LodCtx,
	LodLayer,
	SeenObject,
	Sight,
	SightClause,
	SeenGroup,
	GrouperCtx,
} from './perception-types.js';
import { getOrAdd, maxBy, sortBy, uniq } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';

const EPS = 0.5;
const ATTACH_BONUS = 8;

/** How far distance alone lets a thing be made out: clear up to `clear`, dim up to `dim`, vague up to `vague`, then not at all. */
export interface SightRange { clear:number; dim:number; vague:number }

/**
 * How wide a look is, in degrees across, centered on where the looker faces: a cone (`180`), within which distance
 * alone says how clearly a thing is made out and past which nothing is; or by the same tiers as {@link SightRange},
 * whole within `clear`, down to dim at `dim`, gone past `vague` (`{ clear: 120, dim: 180, vague: 220 }`).
 */
export type SightField = number | SightRange;

/** Clear up to 20 paces, dim up to 35, vague up to 50. */
export const DEFAULT_SIGHT_RANGE:SightRange = { clear: 20, dim: 35, vague: 50 };

export const DEFAULT_SIGHT:Required<Pick<SightOpts,
	'unitName' | 'closeness' | 'farDistance' | 'clusterFactor' | 'nearWithin'
>> = {
	unitName: 'pace',
	closeness: 2,
	farDistance: 12,
	clusterFactor: 1.2,
	nearWithin: 6,
};

/** How clearly a thing is made out, by its {@link SeenObject.clarity}: all of it, its name only, what it seems to be, or nothing. */
export type SightTier = 'clear' | 'dim' | 'vague' | 'none';

/** The least `clarity` of each tier. */
const TIER_FLOOR = { clear: 0.5, dim: 0.2, vague: 0.05 };

/** The tier `clarity` falls in: clear from 0.5, dim from 0.2, vague from 0.05. Text changes only as a tier is crossed. */
export function sightTier(clarity = 1):SightTier {
	return clarity >= TIER_FLOOR.clear ? 'clear' : clarity >= TIER_FLOOR.dim ? 'dim' : clarity >= TIER_FLOOR.vague ? 'vague' : 'none';
}

/** Whether `obj` is made out well enough to tell who or what it is (clear or dim): what sight names, remembers and lets be talked to. */
export function madeOut(obj:Pick<SeenObject, 'clarity' | 'always'>):boolean {
	return !!obj.always || (obj.clarity ?? 1) >= TIER_FLOOR.dim;
}

/**
 * How clearly distance alone lets a thing `at` that far be made out, by `range`: whole up to `clear`, then down evenly
 * through dim and vague to each one's floor where it ends, and none past `vague`.
 */
export function sightClarityAt(at:number, { clear, dim, vague }:SightRange = DEFAULT_SIGHT_RANGE):number {
	const down = (from:number, to:number, start:number, end:number):number => {
		const t = (at - start) / (end - start);
		return from * (1 - t) + to * t;
	};
	return at <= clear ? 1
		: at <= dim ? down(TIER_FLOOR.clear, TIER_FLOOR.dim, clear, dim)
			: at <= vague ? down(TIER_FLOOR.dim, TIER_FLOOR.vague, dim, vague)
				: 0;
}

/** What a thing seen but not made out goes by: its `kind`, else `Figure` for a character and `Something` for the rest. */
export function vagueKind(obj:Pick<SeenObject, 'kind'>, character:boolean):string {
	return obj.kind ?? (character ? 'Figure' : 'Something');
}

/**
 * `obj` as its tier shows it: clear, whole; dim, without the details `details` (over `DETAILS`) keep from what is dim
 * (its health, what it does or carries; the host's `note`, why it is dim, stays); vague, not even its name, only its
 * kind ({@link vagueKind}; sight letters it, `FigureA`).
 */
export function asMadeOut(obj:SeenObject, character:boolean, details?:{ readonly [detail:string]:Detail }):SeenObject {
	const tier = sightTier(obj.clarity);
	if (tier === 'clear' || obj.always) {
		return obj;
	}
	const shown:SeenObject = { ...obj };
	for (const detail of Object.values(detailRows(details))) {
		for (const field of detail.dim ? [] : detail.fields ?? []) {
			delete shown[field];
		}
	}
	if (tier === 'dim') {
		return shown;
	}
	// Not made out, it is nothing to handle, nor named by a mark, nor hedged (`what seems to be`): its kind says as much.
	delete shown.interactable;
	delete shown.movable;
	delete shown.interesting;
	return { ...shown, label: vagueKind(obj, character) };
}

type DistFn = (a:SeenObject, b:SeenObject)=>number;

export function quantizeDistance(d:number, closeness:number):number {
	if (d > closeness * 2) {
		return Math.round(d / 5) * 5;
	}
	return Math.round(d);
}

function finite(d:number):number {
	return Number.isFinite(d) ? d : Infinity;
}

function clamp01(n:number):number {
	if (!Number.isFinite(n)) {
		return 0;
	}
	return clamp(n, 0, 1);
}

/** Who looks, for a bearing: where it stands, which way it faces, and its own up if not the world's. */
type Looker = { point:number[]; facing?:number[]; up?:number[] };

/**
 * Where `obj` is from `self` (a {@link Sighting}), in checked `axes` (`checkAxes`), its bearing told as `mode` says.
 * Without axes, neither its facing nor its bearing (`away`) is told.
 */
export function sightingOf(self:Looker, obj:{ point:number[]; facing?:number[]; clarity?:number }, axes:Axes | undefined, mode:BearingMode = BearingMode.Relative):Sighting {
	const facing = axes && self.facing && obj.facing && toLocal(obj.facing, self.facing, axes, self.up);
	return { distance: pointDistance(self.point, obj.point), clarity: obj.clarity ?? 1, ...facing ? { facing } : {}, bearing: axes ? bearingOf(self, obj, axes, mode) : Bearing.Away };
}

/** Every bearing in order: the compass clockwise from north, then clockwise from ahead. */
const BEARINGS = Object.values(Bearing);

/** Of the eight bearings clockwise from `first`, the way `side` across and `along` ahead points. */
function eighth(first:Bearing, side:number, along:number):Bearing {
	return BEARINGS[BEARINGS.indexOf(first) + (Math.round(Math.atan2(side, along) / (Math.PI / 4)) + 8) % 8];
}

/** How far `delta` rises along `self`'s up, and how far it goes level: in 3D only, else no rise. */
function riseOf(self:Looker, delta:number[], axes:Axes):{ rise:number; across:number } {
	const up = axes.up && (self.up ?? axes.up);
	const rise = up ? dot(delta, up) : 0;
	return { rise, across: Math.hypot(...up ? add(delta, up, -rise) : delta) };
}

/** `Above` or `Below` where it is steeper than 45° (more up or down than away); else undefined. */
function steepOf({ rise, across }:{ rise:number; across:number }):Bearing | undefined {
	return Math.abs(rise) > across ? (rise > 0 ? Bearing.Above : Bearing.Below) : undefined;
}

/** Which way `delta` points on the level, as {@link bearingOf} tells it. */
function levelOf(self:Looker, delta:number[], axes:Axes, mode:BearingMode):Bearing {
	if (mode !== BearingMode.Relative) {
		const north = dot(delta, axes.forward);
		return axes.right ? eighth(Bearing.North, dot(delta, axes.right), north) : north >= 0 ? Bearing.North : Bearing.South;
	}
	if (!self.facing?.length) {
		return Bearing.Away;
	}
	const right = rightOf(self.facing, axes, self.up);
	return eighth(Bearing.Ahead, right ? dot(delta, right) : 0, dot(delta, self.facing));
}

/**
 * Which way `obj` is from `self`, in checked `axes` (`checkAxes`): in 3D, `Above` or `Below` where it is steeper than
 * 45°, in every mode; else in eighths: `Relative`, from where `self` faces (`Ahead`, `AheadRight`, `Right`, …; `Away`
 * when it faces nowhere); else by the compass, north along `axes.forward` and east along `axes.right`.
 */
export function bearingOf(self:Looker, obj:{ point:number[] }, axes:Axes, mode:BearingMode = BearingMode.Relative):Bearing {
	const delta = sub(obj.point, self.point);
	return steepOf(riseOf(self, delta, axes)) ?? levelOf(self, delta, axes, mode);
}

/** `12 paces north`: how far `to` lies from `from`, and which way by the compass. */
export function pacesToward(from:Vec, to:Vec, axes:Axes):string {
	const paces = Math.round(pointDistance(from, to));
	return `${paces} ${paces === 1 ? 'pace' : 'paces'} ${bearingOf({ point: from }, { point: to }, axes, BearingMode.Absolute)}`;
}

/**
 * Where `obj` is from `self`, in words, as `mode` tells it in checked `axes`: `to your right`, `south`, or
 * `to your right (south)`; `above you` in every mode, `above you (north)` in `Both`; `''` when it cannot be told
 * (`Relative`, and `self` faces nowhere).
 */
export function bearingText(self:Looker, obj:{ point:number[] }, axes:Axes, mode:BearingMode = BearingMode.Relative):string {
	const delta = sub(obj.point, self.point);
	const rise = riseOf(self, delta, axes);
	const steep = steepOf(rise);
	const compass = mode !== BearingMode.Relative ? levelOf(self, delta, axes, BearingMode.Absolute) : undefined;
	if (steep) {
		return mode === BearingMode.Both && rise.across > 0 ? `${bearingPhrase(steep)} (${compass})` : bearingPhrase(steep);
	}
	const relative = mode !== BearingMode.Absolute && self.facing?.length ? bearingPhrase(levelOf(self, delta, axes, BearingMode.Relative)) : undefined;
	return relative && compass ? `${relative} (${compass})` : relative ?? compass ?? '';
}

function fillSeen(obj:SeenObject):SeenObject {
	return {
		...obj,
		interesting: clamp01(obj.interesting ?? 0),
		landmarkTier: obj.landmarkTier ?? defaultLandmarkTier(obj),
	};
}

function selfObject(sight:Sight, objects:SeenObject[]):SeenObject {
	return objects.find((o) => o.id === sight.self.id) ?? {
		id: sight.self.id,
		point: sight.self.point,
		facing: sight.self.facing,
		tags: [],
		landmarkTier: 0,
		interesting: 0,
	};
}

function meanPairwise(objs:SeenObject[], distance:DistFn):number {
	if (objs.length < 2) {
		return 0;
	}
	let s = 0;
	let n = 0;
	for (let i = 0; i < objs.length; i++) {
		for (let j = i + 1; j < objs.length; j++) {
			s += finite(distance(objs[i], objs[j]));
			n += 1;
		}
	}
	return n === 0 ? 0 : s / n;
}

function isAttachedCluster(claimed:SeenObject[]):boolean {
	if (claimed.length < 2) {
		return false;
	}
	const ids = new Set(claimed.map((o) => o.id));
	const grounds = claimed.filter((o) => !o.attachedTo || !ids.has(o.attachedTo));
	if (grounds.length === 1) {
		const groundID = grounds[0].id;
		return claimed.every((o) => o.id === groundID || (o.attachedTo !== undefined && ids.has(o.attachedTo)));
	}
	return claimed.every((o) => !o.attachedTo || ids.has(o.attachedTo));
}

function scoreHit(
	tier:number,
	claimed:SeenObject[],
	me:SeenObject,
	distance:DistFn,
):number {
	if (claimed.length === 0) {
		return -Infinity;
	}
	const span = meanPairwise(claimed, distance);
	let dObs = Infinity;
	for (const o of claimed) {
		dObs = Math.min(dObs, finite(distance(o, me)));
	}
	const attached = isAttachedCluster(claimed);
	return tier / (EPS + dObs) / (EPS + span) * (attached ? ATTACH_BONUS : 1);
}

function trimPeriod(s:string):string {
	return s.replace(/[.\s]+$/, '');
}

function isCharacter(obj:SeenObject):boolean {
	return obj.tags.includes(RESERVED_TAGS.character);
}

function leftoverRank(obj:SeenObject):number {
	if (isCharacter(obj)) {
		const hurt = obj.hp !== undefined && obj.maxHP !== undefined && obj.hp < obj.maxHP
			? 50 + (1 - obj.hp / Math.max(obj.maxHP, 1)) * 40
			: 0;
		return 300 + (obj.interesting ?? 0) + hurt;
	}
	if (obj.movable === false || obj.tags.includes(RESERVED_TAGS.landmark)) {
		return 200 + (obj.landmarkTier ?? 0);
	}
	return 100 + (obj.interesting ?? 0);
}

function lodNoun(
	obj:SeenObject,
	opts:{ farDistance:number; lodLayers:readonly LodLayer[] },
	me:SeenObject,
	distance:DistFn,
	npcID:string,
	bearingFn:(obj:SeenObject)=>Bearing,
):string {
	const ctx:LodCtx = {
		npcID,
		distance: finite(distance(obj, me)),
		bearing: bearingFn(obj),
		farDistance: opts.farDistance,
	};
	let text = obj.label ?? obj.id;
	for (const layer of opts.lodLayers) {
		if (layer.enabled === false) {
			continue;
		}
		if (!layer.when(obj, ctx)) {
			continue;
		}
		if (layer.wrap) {
			text = layer.wrap(text, obj, ctx);
		}
	}
	return text;
}

function inflectUnit(d:number, unitName:string):string {
	if (unitName.length <= 1 || d === 1) {
		return unitName;
	}
	if (/^foot$/i.test(unitName)) {
		return unitName[0] === 'F' ? 'Feet' : 'feet';
	}
	return basicPluralize(unitName);
}

export function formatMeasure(d:number, unitName:string):string {
	const unit = inflectUnit(d, unitName);
	return `${d}${unit.length > 1 ? ` ${unit}` : unit}`;
}

export function bearingPhrase(bearing:Bearing):string {
	switch (bearing) {
		case Bearing.Ahead:
			return 'in front of you';
		case Bearing.Behind:
			return 'behind you';
		case Bearing.Left:
			return 'to your left';
		case Bearing.Right:
			return 'to your right';
		case Bearing.AheadRight:
			return 'ahead to your right';
		case Bearing.AheadLeft:
			return 'ahead to your left';
		case Bearing.BehindRight:
			return 'behind you to the right';
		case Bearing.BehindLeft:
			return 'behind you to the left';
		case Bearing.Above:
			return 'above you';
		case Bearing.Below:
			return 'below you';
		case Bearing.Away:
			return 'away from you';
		default:
			return bearing;
	}
}

/**
 * ` (Bram's, 4/12 hp, foe Blade, looking angry, firing, carrying: Purse)`: what `details` tell of `obj` in sight
 * (`DETAILS`), set apart so the name before them stays the only name.
 */
function detailsBit(obj:SeenObject, details:{ readonly [detail:string]:Detail }):string {
	const told = detailsOf(obj, details, obj.wording ?? Wording.Sight);
	return told.length > 0 ? ` (${told.join(', ')})` : '';
}

function leftoverHead(
	obj:SeenObject,
	text:string,
	pluralize:(word:string)=>string,
):string {
	const n = obj.count;
	if (n !== undefined && n > 1) {
		return `${n} ${pluralize(text)}`;
	}
	return text;
}

function leftoverClause(
	obj:SeenObject,
	me:SeenObject,
	distance:DistFn,
	opts:{
		closeness:number;
		unitName:string;
		farDistance:number;
		lodLayers:readonly LodLayer[];
		details:{ readonly [detail:string]:Detail };
		fromName?:string;
		pluralize:(word:string)=>string;
		/** The body the one looking looks from, where that is another's. */
		vantageID?:string;
	},
	npcID:string,
	bearingFn:(obj:SeenObject)=>Bearing,
	whereFn:(obj:SeenObject)=>string,
):string {
	const text = leftoverHead(
		obj,
		lodNoun(obj, opts, me, distance, npcID, bearingFn),
		opts.pluralize,
	) + detailsBit(obj, opts.details);
	// The body a bodiless mind looks from (a gamemaster's vantage) is where it looks from, at no distance.
	if (obj.id === opts.vantageID) {
		return `${text} where you look from`;
	}
	const measure = formatMeasure(
		quantizeDistance(finite(distance(obj, me)), opts.closeness),
		opts.unitName,
	);
	if (opts.fromName) {
		return `${text} ${measure} from ${opts.fromName}`;
	}
	const where = whereFn(obj);
	return where ? `${text} ${measure} ${where}` : `${text} ${measure}`;
}

/** The ids a row stands for: none for what is not {@link madeOut}, so nothing names or remembers it by one. */
function idsOf(obj:SeenObject):string[] {
	return obj.claimedIDs ?? (madeOut(obj) ? [obj.id] : []);
}

function uniqueIDs(ids:string[]):string[] {
	const seen = new Set<string>();
	const out:string[] = [];
	for (const id of ids) {
		if (!id || seen.has(id)) {
			continue;
		}
		seen.add(id);
		out.push(id);
	}
	return out;
}

function stampClaimed(obj:SeenObject, extra:SeenObject[]):SeenObject {
	return {
		...obj,
		claimedIDs: uniqueIDs([
			...idsOf(obj),
			...extra.flatMap(idsOf),
		]),
	};
}

export function joinSightClauses(clauses:SightClause[]):string {
	const texts = clauses.map((c) => trimPeriod(c.text)).filter((t) => t.length > 0);
	if (texts.length === 0) {
		return '';
	}
	return `${texts.join('. ')}.`;
}

function clauseScore(clause:SightClause, objectScores?:ReadonlyMap<string, number>):number {
	return Math.max(0, ...clause.claimedIDs.map((id) => objectScores?.get(id) ?? 0));
}

/** Intersecting claimed sets collapse to one clause. Disjoint sets stay separate. */
function dedupIntersectingClauses(
	clauses:SightClause[],
	objectScores?:ReadonlyMap<string, number>,
):SightClause[] {
	const out:SightClause[] = [];
	for (const clause of clauses) {
		if (clause.ambient || clause.claimedIDs.length === 0) {
			out.push(clause);
			continue;
		}
		const set = new Set(clause.claimedIDs);
		const idx = out.findIndex((row) => (
			!row.ambient && row.claimedIDs.some((id) => set.has(id))
		));
		if (idx < 0) {
			out.push(clause);
			continue;
		}
		const prev = out[idx];
		const kept = clauseScore(clause, objectScores) > clauseScore(prev, objectScores) ? clause : prev;
		// Known by both only where both claim the same ids: else the clause kept says what only its own seers saw.
		const same = prev.claimedIDs.length === clause.claimedIDs.length && prev.claimedIDs.every((id) => set.has(id));
		const knownBy = uniq([...prev.knownBy ?? [], ...clause.knownBy ?? []]);
		out[idx] = same && knownBy.length > 0 ? { ...kept, knownBy } : kept;
	}
	return out;
}

/** How many clauses of one kind a limited sight keeps: the kind of each by its name (`of`), and its `share` of the limit. */
export interface KindShare {
	of:(name:string)=>string;
	share:number;
}

/**
 * `clauses` as they are shown, and those cut: the ambient line first, which takes no slot; then the rest by the score of
 * the best thing each claims (`scores`, by name), highest first, the order they came in between equals; with a
 * `limit`, only that many, and no kind past its share of it (`kinds`, the kind a clause is of its best thing's), but
 * every clause whose score is `Infinity`.
 */
export function orderSightClauses(
	clauses:readonly SightClause[],
	scores?:ReadonlyMap<string, number>,
	limit?:number,
	kinds?:KindShare,
):{ shown:SightClause[]; cut:SightClause[] } {
	const ambient = clauses.filter((c) => c.ambient);
	const ranked = sortBy(clauses.filter((c) => !c.ambient), (c) => clauseScore(c, scores), 'desc');
	if (limit === undefined) {
		return { shown: [...ambient, ...ranked], cut: [] };
	}
	const most = kinds ? Math.max(1, Math.floor(limit * kinds.share)) : Infinity;
	const counts = new Map<string, number>();
	const shown:SightClause[] = [];
	const cut:SightClause[] = [];
	for (const clause of ranked) {
		const kind = kinds?.of(maxBy(clause.claimedIDs, (id) => scores?.get(id) ?? 0) ?? clause.text) ?? '';
		const isKept = clauseScore(clause, scores) === Infinity || (shown.length < limit && (counts.get(kind) ?? 0) < most);
		(isKept ? shown : cut).push(clause);
		counts.set(kind, (counts.get(kind) ?? 0) + (isKept ? 1 : 0));
	}
	return { shown: [...ambient, ...shown], cut };
}

export function mergeHiveClauses(
	groups:{ unitID:string; clauses:SightClause[] }[],
	objectScores?:Map<string, number>,
):SightClause[] {
	const merged:SightClause[] = [];
	let ambient:SightClause | undefined;
	for (const group of groups) {
		for (const clause of group.clauses) {
			if (clause.ambient) {
				if (!ambient && clause.text.trim()) {
					ambient = clause;
				}
				continue;
			}
			merged.push({ ...clause, knownBy: [group.unitID] });
		}
	}
	const rows = ambient ? [ambient, ...merged] : merged;
	return dedupIntersectingClauses(rows, objectScores);
}

/**
 * What `sight` shows, as clauses: groups folded by the groupers `opts` names, then each thing left on its own. `name` gives a
 * group's `{name}` (`TreesA`) from the id of the thing it leads to and its kind; without it, the kind.
 */
export function formatSightClauses(sight:Sight, opts:SightOpts = {}, name:(id:string, kind:string)=>string = (id, kind) => kind):SightClause[] {
	const unitName = opts.unitName ?? DEFAULT_SIGHT.unitName;
	const closeness = opts.closeness ?? DEFAULT_SIGHT.closeness;
	const farDistance = opts.farDistance ?? DEFAULT_SIGHT.farDistance;
	const clusterFactor = opts.clusterFactor ?? DEFAULT_SIGHT.clusterFactor;
	const lodLayers = builtinLodLayers();
	const nearWithin = opts.nearWithin ?? DEFAULT_SIGHT.nearWithin;
	const groupers = groupersOf(opts.groups, opts.groupers);
	const details = detailRows(opts.details);
	const pluralize = opts.pluralize ?? basicPluralize;

	const npcID = sight.self.id;
	const objects = sight.objects.map(fillSeen);
	const me = selfObject(sight, objects);
	const distance:DistFn = (a, b) => pointDistance(a.point, b.point);
	const { axes, bearing: mode = BearingMode.Relative } = opts;
	const bearingFn = (obj:SeenObject):Bearing => (axes ? bearingOf(sight.self, obj, axes, mode) : Bearing.Away);
	const whereFn = (obj:SeenObject):string => (axes ? bearingText(sight.self, obj, axes, mode) : '');

	const remaining = objects.filter((o) => o.id !== npcID);
	const nouns = new Map<SeenObject, string>();
	const look:GrouperCtx = {
		self: me,
		isNear: (o) => finite(distance(o, me)) <= nearWithin,
		clusterFactor,
		groundAndFigure: (a, b) => groundAndFigure(a, b, (o) => finite(distance(o, me))),
		// Asked of every pair the pairs grouper weighs, each look: worked out once a thing.
		noun: (obj) => getOrAdd(nouns, obj, () => lodNoun(obj, { farDistance, lodLayers }, me, distance, npcID, bearingFn)),
		details: (obj) => detailsBit(obj, details),
		relations: { ...RELATIONS, ...opts.relations },
		measure: (point) => formatMeasure(quantizeDistance(finite(pointDistance(point, me.point)), closeness), unitName),
		where: (point) => (axes ? bearingText(sight.self, { point }, axes, mode) : ''),
		distance,
		pluralize,
	};

	const hits:{ text:string; claimedIDs:string[] }[] = [];
	let pool = remaining;
	while (pool.length > 0) {
		let best:{ group:SeenGroup; claimed:SeenObject[] } | undefined;
		let bestScore = -Infinity;
		for (const grouper of groupers) {
			const group = grouper.group(pool, look);
			const taken = new Set(group?.things);
			const claimed = pool.filter((o) => taken.has(o));
			if (!group || claimed.length === 0) {
				continue;
			}
			const value = scoreHit(grouper.tier, claimed, me, distance);
			if (value > bestScore) {
				bestScore = value;
				best = { group, claimed };
			}
		}
		if (!best) {
			break;
		}
		const claimedSet = new Set(best.claimed);
		const unusedFromPool = pool.filter((o) => !claimedSet.has(o));
		const text = groupText(best.group, look, name);
		const { becomes } = best.group;
		pool = becomes ? [...unusedFromPool, fillSeen(stampClaimed({ ...becomes, label: text }, best.claimed))] : unusedFromPool;
		if (!becomes) {
			hits.push({ text, claimedIDs: uniqueIDs(best.claimed.flatMap(idsOf)) });
		}
	}

	const leftoverOpts = { closeness, unitName, farDistance, lodLayers, details, fromName: opts.fromName, pluralize, vantageID: sight.self.from };
	const leftovers = [...pool]
		.sort((a, b) => leftoverRank(b) - leftoverRank(a)
			|| (b.landmarkTier ?? 0) - (a.landmarkTier ?? 0)
			|| (b.interesting ?? 0) - (a.interesting ?? 0)
			|| a.id.localeCompare(b.id))
		.map((o) => ({
			text: leftoverClause(o, me, distance, leftoverOpts, npcID, bearingFn, whereFn),
			claimedIDs: idsOf(o),
		}));

	const clauses:SightClause[] = [];
	if (!opts.skipAmbient && sight.ambient && sight.ambient.trim()) {
		clauses.push({ text: trimPeriod(sight.ambient.trim()), claimedIDs: [], ambient: true });
	}
	for (const h of hits) {
		clauses.push({
			text: trimPeriod(h.text),
			claimedIDs: h.claimedIDs,
		});
	}
	for (const leftover of leftovers) {
		clauses.push({
			text: trimPeriod(leftover.text),
			claimedIDs: leftover.claimedIDs,
		});
	}
	return clauses;
}

export function formatSight(sight:Sight, opts:SightOpts = {}):string {
	return joinSightClauses(formatSightClauses(sight, opts));
}
