import { writtenText, type NamingText } from '../character/text-with-ids.js';
import type { ArcResult } from '../arc/arc-types.js';
import { blockedReason, createAt, noWayTo, pointGoal, searchRoute, stepCosts, type Blocked, type Route, type RouteGoal } from './route.js';
import { Approach, Medium, type ApproachAsk, type HostWorld, type Vec } from './world-types.js';
import { groundAxes, rightOf } from './axes.js';
import { axesOf, clarityOf, edgeDistance, isFallen, poseOf, reachTo } from './lookup.js';
import { add, distance, dot, sub, unit } from './vec.js';

/**
 * How characters bound for the same target share it. `line`: the first stands at the target's {@link ServingSpot},
 * the rest queue one behind another out past it, each moving up as the one ahead is done; for one served at a time (a vendor).
 * `ring`: each takes its own place round the target in reach, and any past a full ring wait in the next one out;
 * for many at once (a foe, a speaker). `none`: each goes straight in.
 */
export type Crowd = 'line' | 'ring' | 'none';

/**
 * How `world` has `runner` go to `to` (an id, the ids of a group, a point, or none: away) for `verb`, as its
 * `routes.getApproach` says, how far that is worked out from where it stands them: nothing to go there first,
 * {@link Approach.FromHere} to act from where it stands, or why it may not.
 */
export function approachOf(world:HostWorld<unknown>, runner:string, verb:string, to:string | readonly string[] | Vec | undefined):NamingText | typeof Approach.FromHere | undefined {
	const getApproach = world.routes?.getApproach;
	if (!getApproach) {
		return undefined;
	}
	const isPoint = to !== undefined && typeof to !== 'string' && typeof to[0] === 'number';
	const ids = isPoint || to === undefined ? [] : [to as string | readonly string[]].flat();
	const from = poseOf(world, runner);
	const poses = isPoint ? [{ point: to as Vec }] : ids.map((id) => poseOf(world, id));
	const distance = from && poses.length > 0 && poses.every(Boolean) ? Math.max(...poses.map((pose) => edgeDistance(from, pose!))) : undefined;
	const ask:ApproachAsk = { runner, verb, ...isPoint ? { point: to as Vec } : to === undefined ? {} : { to: to as string | readonly string[] }, ...distance === undefined ? {} : { distance } };
	return writtenText((name) => getApproach.call(world.routes, ask, name) || undefined);
}

/** Where a verb moves its runner: a target, followed as it moves, or a point. */
export type Destination = { target:string } | { point:Vec };

/**
 * Where a move heads: a character or thing (followed as it moves), a fixed point, or any goal a route search can
 * aim at (`awayGoal`), asked again on each replan so it follows what it is about. `noWay` words a failed search.
 */
export type MoveDest = Destination | { goal:()=>RouteGoal | undefined; noWay:(why:NamingText)=>NamingText; to?:readonly string[] };

export interface MoveOpts {
	/** Arrive this close. Default: in reach (`getReach`) for a target; for a point, when `steerToward` says the character is there. */
	within?:number;
	/** What it reaches with, for `getReach`: an item or a verb. Default for a verb's move: its `with`, else the verb. */
	using?:string;
	/** Never finish: keep within reach as the target moves, until replaced or stopped. */
	sticky?:boolean;
	/** Asked a few times a second while moving. A reason ends the move there, successfully. */
	check?:()=>string | undefined;
	/** How it shares its target with others bound there. Default: the target character's, else the director's for this verb. */
	crowd?:Crowd;
}

/**
 * Where a target served one at a time (a `line`) has the one it serves stand, in its own frame: `ahead` paces in front
 * of its middle along its facing, `aside` to its right (negative, its left). `ahead` defaults to just clear of its edge:
 * both sizes (`Pose.size`, a vendor's out to its counter's front; half the crowd's spacing for one with none). A
 * shopkeeper beside a stall has an `aside`.
 */
export interface ServingSpot { ahead?:number; aside?:number }

/** The crowd a move to `target` takes when its options name none. */
export type CrowdOf = (verb:string, target:string)=>Crowd;

/** A game's crowds, for `withWorldVerbs({ crowd })`: how characters bound for the same character share it. */
export interface CrowdSettings {
	/** For a verb `verbs` does not name. Default `none`. */
	crowd?:Crowd;
	/** By the verb that moves them: `{ offer: 'line' }`. */
	verbs?:{ [name:string]:Crowd };
	/** Room between two in a line or a ring, in the world's units. Default 1. */
	spacing?:number;
}

type Errand = {
	verb:string;
	dest:MoveDest;
	opts:MoveOpts;
	route?:Route;
	/** What each step of its route cost as it was planned ({@link stepCosts}). */
	costs?:number[];
	/** The search for its route while it is under way, with where it set out from and what it was planned for. */
	search?:{ run:Generator<undefined, Route | Blocked, undefined>; from:Vec; dest?:Vec; toPlace:boolean };
	next:number;
	/** Where the target stood at the last plan. */
	plannedTo?:Vec;
	plannedAt:number;
	/** No search before this: the last one found no way. */
	retryAt:number;
	bestGap:number;
	bestAt:number;
	stuck:number;
	checkedAt:number;
	/** What moves: the character, or what it rides ({@link WorldRoutes.getRide}). */
	character?:unknown;
	/** How it shares its target. `none` once its crowd place turned out to be out of the way. */
	crowd:Crowd;
	/** Its place round the target in a `ring`: which ring out, and which place in it. */
	slot?:{ ring:number; index:number };
	/** The last plan headed for its crowd place, not the target. */
	toPlace:boolean;
	/**
	 * First in line: going round to the line's back; walking in along the line to the serving spot, which it keeps to
	 * wherever it strays; or, from the line's back, half a pace off the spot or where its route ends, stepping straight
	 * on to it.
	 */
	front?:'joining' | 'walking' | 'stepping';
	/** The serving spot it steps on to, never past. */
	spot?:Vec;
	/** No way there: how it fails once it has come as near as it can. */
	noWay?:ArcResult;
	/** Out of what held it, as it set off. */
	isOut?:boolean;
	/** Moving as its ride, which got as near as it can on the route it has: it gets out at the route's end and walks on. */
	getsOut?:boolean;
	/** Moving as its ride now. */
	isRiding?:boolean;
	/** Out of its ride: it goes on foot from here on. */
	isOnFoot?:boolean;
	done:(result:ArcResult)=>void;
};

/**
 * Where a crowd puts one of its own: the point to head for, whether to wait there (not its turn) or go on in, and the
 * first in line's way in (`Errand.front`).
 */
type Place = { point:Vec; waiting:boolean; front?:Errand['front'] };

const CHECK_EVERY = 0.25;
const REPLAN_EVERY = 2;
/**
 * Points all route searches together may settle in a game second, and at least in one tick: a longer search goes on at
 * the next tick, its character standing by, so no tick waits on a long way being found.
 */
const SEARCH_RATE = 8000;
const SEARCH_STEPS = 128;
/**
 * A target may move this share of the way still to go before its route is planned again: walking the old one still
 * closes on it, and the nearer it gets, the smaller a move that counts.
 */
const KEEP_ROUTE = 0.5;
const STUCK_AFTER = 1.5;
const STUCK_TRIES = 3;
/** Closing 2% of the gap to the waypoint counts as progress. */
const PROGRESS = 0.98;
/** So does closing a tenth of its own size: what is slow on a long straight way (a cart, a lift) gets on all the same. */
const PROGRESS_SIZE = 0.1;
/** The innermost ring of a `ring` crowd, as a share of reach: in reach with room to spare. */
const RING_IN = 0.8;
/** Rings out from the target before the rest go straight in. */
const RINGS = 4;
/** The first in line walks in to the serving spot from no further off the line than this (a cosine, 30°): facing the target. */
const LINE_IN = Math.cos(Math.PI / 6);

/**
 * The last of `points` from `i` on in a straight line with the step into `i`: steering there passes the same
 * points, so a host that moves in steps longer than one is not held to one point a step.
 */
function straightEnd(points:readonly Vec[], i:number):number {
	if (i === 0) {
		return i;
	}
	const step = sub(points[i], points[i - 1]);
	let end = i;
	while (end + 1 < points.length && distance(sub(points[end + 1], points[end]), step) < 1e-6) {
		end += 1;
	}
	return end;
}

/** Drives characters along routes over the host's `getNeighbors` and `getPassage`, one move per character; a new move replaces the old. */
export class Mover {
	private readonly _errands = new Map<string, Errand>();
	/** Ring places whose takers got there, by target then taker: taken while the taker still stands in it. */
	private readonly _settled = new Map<string, Map<string, { ring:number; index:number }>>();
	/** Which way each lined-up target faces, by target: set when its line forms, so it does not swing as the target turns. */
	private readonly _lineFacings = new Map<string, Vec>();
	/** Points route searches may still settle this tick ({@link SEARCH_RATE}), and the game time of the tick before. */
	private _searchLeft = SEARCH_STEPS;
	private _tickedAt:number | undefined;

	constructor(
		private readonly _world:HostWorld<unknown> | undefined,
		private readonly _now:()=>number,
		private readonly _crowdOf:CrowdOf = () => 'none',
		/** Room between two in a line or a ring, in the world's units. */
		private readonly _spacing:()=>number = () => 1,
		/** Where a lined-up target serves, by target; default just clear of its edge ({@link ServingSpot}). */
		private readonly _servingSpot:(target:string)=>ServingSpot | undefined = () => undefined,
		/** Takes a character out of what holds it as it sets off (`WorldTransfers.getHolder`): why it stays, if it does. */
		private readonly _leave:(characterID:string)=>NamingText | undefined = () => undefined,
		/** Whether going is the whole of what `verb` does (`go_to`, `follow`): from here, it is done only where it is there already. */
		private readonly _isGoing:(verb:string)=>boolean = () => false,
	) {}

	public get canMove():boolean {
		return !!this._world?.routes && !!this._world.geometry;
	}

	public moving(characterID:string):boolean {
		return this._errands.has(characterID);
	}

	/**
	 * Moves `characterID` to `dest` for `verb`, in place of a move under way, as the world's approach says, asked before
	 * any route is looked for ({@link approachOf}): from here it goes nowhere, done at once (a step that only goes, only where it is there already); refused with why.
	 */
	public go(characterID:string, dest:MoveDest, verb:string, opts:MoveOpts = {}):Promise<ArcResult> {
		if (!this.canMove) {
			return Promise.resolve({ status: 'failed', verb, reason: 'cannot move' });
		}
		const approach = approachOf(this._world!, characterID, verb, 'target' in dest ? dest.target : 'point' in dest ? dest.point : dest.to);
		if (approach === Approach.FromHere) {
			return Promise.resolve(this._isGoing(verb) ? this.thereAlready(characterID, dest, verb, opts) : { status: 'ok', verb, reason: 'from here' });
		}
		if (approach !== undefined) {
			return Promise.resolve({ status: 'failed', verb, reason: approach });
		}
		this.stop(characterID, { status: 'stopped', verb, reason: 'replaced' });
		for (const settled of this._settled.values()) {
			settled.delete(characterID);
		}
		return new Promise((done) => {
			const now = this._now();
			const errand:Errand = {
				verb,
				dest,
				opts,
				next: 0,
				plannedAt: -Infinity,
				retryAt: -Infinity,
				bestGap: Infinity,
				bestAt: now,
				stuck: 0,
				checkedAt: now,
				crowd: opts.crowd ?? ('target' in dest ? this._crowdOf(verb, dest.target) : 'none'),
				toPlace: false,
				done,
			};
			this._errands.set(characterID, errand);
			// Its first step now, not at the next tick: one already in reach is there, whether ticks run or not.
			const result = this.step(characterID, errand);
			if (result !== undefined) {
				this.stop(characterID, result);
			}
		});
	}

	/** End `characterID`'s move, standing still. Default result: stopped. */
	public stop(characterID:string, result?:ArcResult):void {
		const errand = this._errands.get(characterID);
		if (!errand) {
			return;
		}
		this._errands.delete(characterID);
		if (errand.character !== undefined) {
			this._world?.routes?.stop(errand.character);
		}
		errand.done(result ?? { status: 'stopped', verb: errand.verb });
	}

	/** A move that does not set off: done where `characterID` is where it would end already, as the move itself measures it; else failed. */
	private thereAlready(characterID:string, dest:MoveDest, verb:string, opts:MoveOpts):ArcResult {
		const character = this._world!.find(characterID);
		const me = character === undefined ? undefined : this._world!.geometry!.getPose(character)?.point;
		if (character === undefined || !me) {
			return { status: 'failed', verb, reason: 'not in this scene' };
		}
		const aim = this.aim({ verb, dest, opts } as Errand, character);
		if ('status' in aim) {
			return aim;
		}
		if (aim.goal.reached(me)) {
			return { status: 'ok', verb };
		}
		return { status: 'failed', verb, reason: 'target' in dest ? (name) => `${name(dest.target)} is out of reach from here` : 'out of reach from here' };
	}

	public tick():void {
		const now = this._now();
		this._searchLeft = Math.max(SEARCH_STEPS, Math.round(SEARCH_RATE * (now - (this._tickedAt ?? now))));
		this._tickedAt = now;
		const lined = new Set([...this._errands.values()].flatMap((e) => (e.crowd === 'line' && 'target' in e.dest ? [e.dest.target] : [])));
		for (const target of this._lineFacings.keys()) {
			if (!lined.has(target)) {
				this._lineFacings.delete(target);
			}
		}
		for (const [id, errand] of [...this._errands]) {
			const reason = this.step(id, errand);
			if (reason !== undefined) {
				this.stop(id, reason);
			}
		}
	}

	/** One tick of one move, made by the character's ride while it names one. A result ends it. */
	private step(id:string, e:Errand):ArcResult | undefined {
		const world = this._world!;
		const rider = world.find(id);
		const ride = e.isOnFoot || rider === undefined ? undefined : world.routes!.getRide?.(rider);
		const character = ride ?? rider;
		const pose = character === undefined ? undefined : world.geometry!.getPose(character);
		const me = pose?.point;
		if (character === undefined || !me) {
			return { status: 'failed', verb: e.verb, reason: 'not in this scene' };
		}
		// What moves changed (it got in or out): what moved stands, and the way is found again.
		if (e.character !== undefined && e.character !== character) {
			world.routes!.stop(e.character);
			[e.route, e.search] = [undefined, undefined];
		}
		e.character = character;
		e.isRiding = ride !== undefined;
		const now = this._now();
		const aim = this.aim(e, rider!);
		if ('status' in aim) {
			return aim;
		}
		const { goal, dest, within } = aim;
		// One who reaches from anywhere (an endless reach) takes no place in a crowd round the target.
		const place = dest && within !== Infinity ? this.place(id, e, me, dest, aim.facing, within, (aim.size ?? this._spacing() / 2) + (pose?.size ?? this._spacing() / 2)) : undefined;
		// In reach before its first step and in its turn, it stays put: one who orders from where it sits is not walked off.
		if (e.plannedAt === -Infinity && !place?.waiting && goal.reached(me)) {
			return this.arrive(id, e, character, now);
		}
		if (place?.front === 'stepping') {
			this.startStepping(e, place.point, now);
		}
		e.front = place?.front ?? e.front;
		// In reach counts only in its turn, and with a place of its own, once there: else it stops wherever reach begins,
		// on top of the last to get there. A line's first who walks up is served on the spot, never where reach begins.
		const settled = !place || (e.crowd !== 'line' && distance(me, place.point) <= this._spacing() / 2);
		if (e.opts.check && now - e.checkedAt >= CHECK_EVERY) {
			e.checkedAt = now;
			const met = e.opts.check();
			if (met !== undefined) {
				return { status: 'ok', verb: e.verb, reason: met };
			}
		}
		if (e.front === 'stepping') {
			return this.stepIn(id, e, character, me, dest!, now);
		}
		if (!place?.waiting && settled && goal.reached(me)) {
			return e.noWay ?? this.arrive(id, e, character, now);
		}
		// Out of what holds it only once it walks: one served where it sits stays in, and one that rides stays in it.
		const held = e.isOut || ride !== undefined ? undefined : this._leave(id);
		if (held) {
			return { status: 'failed', verb: e.verb, reason: held };
		}
		e.isOut ||= ride === undefined;
		const toward = place?.point ?? dest;
		const target = 'target' in e.dest ? e.dest.target : undefined;
		const moved = target !== undefined && e.plannedTo && toward && distance(toward, e.plannedTo) > Math.max(place ? this._spacing() / 2 : within, distance(me, toward) * KEEP_ROUTE);
		const due = !('point' in e.dest) && now - e.plannedAt >= REPLAN_EVERY;
		// The way to a target that stands where it stood is searched again only once a step ahead has closed or grown dearer.
		const kept = due && !e.search && target !== undefined && !e.noWay && !!toward && !!e.plannedTo && distance(toward, e.plannedTo) < 1e-6 && this.holds(e, character);
		if (kept) {
			e.plannedAt = now;
		}
		const stale = due && !kept;
		if (!e.route && now < e.retryAt) {
			return undefined;
		}
		if (e.search || !e.route || moved || stale || !!place !== e.toPlace || this.isStuck(e, now)) {
			const failed = this.plan(e, character, me, place ? pointGoal(place.point) : goal, toward, !!place);
			// While its way is found again it walks on along the old one; with none, it stands by.
			if (e.search && !e.route) {
				world.routes!.stop(character);
				return undefined;
			}
			// No way round to the line's back: the first walks to the spot as it can.
			if (failed && e.front === 'joining') {
				e.front = 'walking';
				return undefined;
			}
			// No way to its crowd place: from now on it goes straight in.
			if (failed && place) {
				e.crowd = 'none';
				e.slot = undefined;
				e.stuck = 0;
				return undefined;
			}
			if (failed) {
				if (!e.opts.sticky) {
					return failed;
				}
				e.retryAt = now + REPLAN_EVERY;
				e.stuck = 0;
				world.routes!.stop(character);
				return undefined;
			}
		}
		// Follow the route only. A Euclidean "close enough" on the far side of a wall is not a step.
		const route = e.route!;
		for (;;) {
			if (e.next >= route.points.length) {
				if (e.search) {
					world.routes!.stop(character);
					return undefined;
				}
				if (place && (place.waiting || e.crowd !== 'line')) {
					return this.stand(e, character, place.point, now);
				}
				if (place) {
					this.startStepping(e, place.point, now);
					return this.stepIn(id, e, character, me, dest!, now);
				}
				if (e.getsOut) {
					return this.getOut(id, e, now);
				}
				return e.noWay ?? this.arrive(id, e, character, now);
			}
			const end = straightEnd(route.points, e.next);
			const waypoint = route.points[end];
			if (!world.routes!.steerToward(character, waypoint)) {
				const gap = distance(me, waypoint);
				if (gap < e.bestGap * PROGRESS || gap < e.bestGap - (pose!.size ?? this._spacing() / 2) * PROGRESS_SIZE) {
					e.bestGap = gap;
					e.bestAt = now;
				}
				return undefined;
			}
			e.next = end + 1;
			e.bestGap = Infinity;
			e.stuck = 0;
		}
	}

	/** What this move aims at now: its goal, the point it heads for past the route when it has one, and which way that faces. */
	private aim(e:Errand, character:unknown):{ goal:RouteGoal; dest?:Vec; facing?:Vec; size?:number; within:number } | ArcResult {
		const world = this._world!;
		if ('goal' in e.dest) {
			const goal = e.dest.goal();
			return goal ? { goal, within: 0 } : { status: 'failed', verb: e.verb, reason: 'gone' };
		}
		if ('point' in e.dest) {
			const within = e.opts.within ?? 0;
			return { goal: pointGoal(e.dest.point, within), dest: e.dest.point, within };
		}
		const target = e.dest.target;
		const found = world.find(target);
		// Its part nearest the one going there, for a thing spread over many cells.
		const pose = found === undefined ? undefined : world.geometry!.getPose(found, character);
		if (!pose) {
			return { status: 'failed', verb: e.verb, reason: (name) => `${name(target)} ${isFallen(world, target) ? 'has fallen' : 'is gone'}` };
		}
		const within = e.opts.within ?? reachTo(world, character, found, e.opts.using);
		return { goal: pointGoal(pose.point, within, pose.size), dest: pose.point, facing: pose.facing, size: pose.size, within };
	}

	/** Where its crowd puts `id` on the way to `dest`, a line's serving spot `ahead` by default; none to go straight in. */
	private place(id:string, e:Errand, me:Vec, dest:Vec, facing:Vec | undefined, within:number, ahead:number):Place | undefined {
		if (e.crowd === 'none' || !('target' in e.dest)) {
			return undefined;
		}
		const target = e.dest.target;
		const crowd = [...this._errands].filter(([, other]) => other.crowd === e.crowd && 'target' in other.dest && other.dest.target === target);
		return e.crowd === 'line' ? this.linePlace(id, e, target, crowd, me, dest, facing, ahead) : this.ringPlace(id, e, target, crowd, me, dest, within);
	}

	/**
	 * Its place in line, first come first. The first stands at the target's serving spot, which it walks in to along
	 * the line, from its back when it comes from off to the side, so it ends facing the target; from the line's back,
	 * half a pace off the spot, or where its route stops short, it steps on to the spot, in reach or not, never past
	 * it. The rest wait one behind another out past the spot.
	 */
	private linePlace(id:string, e:Errand, target:string, crowd:[string, Errand][], me:Vec, dest:Vec, facing:Vec | undefined, ahead:number):Place | undefined {
		const rank = crowd.findIndex(([other]) => other === id);
		if (rank === 0 && e.front === 'stepping') {
			return undefined;
		}
		const axes = axesOf(this._world)!;
		const first = crowd[0][1].character;
		const firstAt = first === undefined ? undefined : this._world!.geometry!.getPose(first)?.point;
		const faces = this._lineFacings.get(target) ?? (facing && unit(facing)) ?? (firstAt && unit(sub(firstAt, dest))) ?? groundAxes(axes)[0];
		this._lineFacings.set(target, faces);
		const spot = this._servingSpot(target);
		const at = add(add(dest, faces, spot?.ahead ?? ahead), rightOf(faces, axes) ?? faces.map(() => 0), spot?.aside ?? 0);
		const way = unit(sub(at, dest)) ?? faces;
		// In front of the spot or at the line's back, it walks in, and from the back or half a pace off the spot it steps in
		// straight; elsewhere, even on the spot, it goes round to the back first.
		const off = unit(sub(me, at));
		const atBack = distance(me, add(at, way, this._spacing())) <= this._spacing() / 2;
		const walksIn = e.front === 'walking' || (off && dot(off, way) >= LINE_IN) || atBack;
		const front = rank > 0 ? undefined : !walksIn ? 'joining' : atBack || distance(me, at) <= this._spacing() / 2 ? 'stepping' : 'walking';
		// While the first goes round to the back, the rest stand a place further out, clear of it.
		const back = rank > 0 ? rank + (crowd[0][1].front === 'joining' ? 1 : 0) : front === 'joining' ? 1 : 0;
		return { point: add(at, way, back * this._spacing()), waiting: back > 0, front };
	}

	/**
	 * Its place round the target: the nearest free one in the innermost ring with room, kept until a ring further
	 * in has room. Only the innermost ring is in reach; the rest wait.
	 */
	private ringPlace(id:string, e:Errand, target:string, crowd:[string, Errand][], me:Vec, dest:Vec, within:number):Place | undefined {
		const world = this._world!;
		const key = (ring:number, index:number):string => `${ring}:${index}`;
		const taken = new Set(crowd.flatMap(([other, o]) => (other !== id && o.slot ? [key(o.slot.ring, o.slot.index)] : [])));
		const [e1, e2] = groundAxes(axesOf(world)!);
		const ringOf = (ring:number):{ radius:number; count:number } => {
			const radius = within * RING_IN + ring * this._spacing();
			return { radius, count: Math.max(1, Math.floor((Math.PI * 2 * radius) / this._spacing())) };
		};
		const pointOf = (ring:number, index:number):Vec => {
			const { radius, count } = ringOf(ring);
			const a = (index / count) * Math.PI * 2;
			return add(add(dest, e1, Math.cos(a) * radius), e2, Math.sin(a) * radius);
		};
		const settled = this._settled.get(target);
		for (const [other, slot] of settled ?? []) {
			const found = world.find(other);
			const at = found === undefined ? undefined : world.geometry!.getPose(found)?.point;
			if (at && distance(at, pointOf(slot.ring, slot.index)) <= this._spacing() / 2) {
				taken.add(key(slot.ring, slot.index));
			}
			else {
				settled!.delete(other);
			}
		}
		for (let ring = 0; ring < Math.min(e.slot?.ring ?? RINGS, RINGS); ring++) {
			let best:{ index:number; gap:number } | undefined;
			for (let index = 0; index < ringOf(ring).count; index++) {
				const gap = taken.has(key(ring, index)) ? Infinity : distance(pointOf(ring, index), me);
				if (gap < (best?.gap ?? Infinity)) {
					best = { index, gap };
				}
			}
			if (best) {
				e.slot = { ring, index: best.index };
				break;
			}
		}
		return e.slot && { point: pointOf(e.slot.ring, e.slot.index), waiting: e.slot.ring > 0 };
	}

	/** First in line, from here on stepping in onto `spot`. */
	private startStepping(e:Errand, spot:Vec, now:number):void {
		e.front = 'stepping';
		e.spot = spot;
		e.bestGap = Infinity;
		e.bestAt = now;
	}

	/**
	 * First in line, at the line's back, within half a pace of the serving spot or where its route there ended (as near
	 * as the host's motor stops): it steps on straight toward the target, off any route (the spot is the open side of
	 * what it serves), so it ends facing it, until on the spot, in reach or not, and never past it into whom it came to.
	 * As near as it gets, it is served all the same.
	 */
	private stepIn(id:string, e:Errand, character:unknown, me:Vec, dest:Vec, now:number):ArcResult | undefined {
		const gap = distance(me, dest);
		if (gap < e.bestGap * PROGRESS) {
			e.bestGap = gap;
			e.bestAt = now;
		}
		if (dot(sub(me, e.spot!), sub(e.spot!, dest)) <= 0 || now - e.bestAt >= STUCK_AFTER) {
			return this.arrive(id, e, character, now);
		}
		this._world!.routes!.steerToward(character, dest);
		return undefined;
	}

	/** Its ride as near as it gets: it gets out (refused, the move fails with why) and goes on on foot, its way found again. */
	private getOut(id:string, e:Errand, now:number):ArcResult | undefined {
		const held = this._leave(id);
		if (held) {
			return { status: 'failed', verb: e.verb, reason: held };
		}
		this._world!.routes!.stop(e.character);
		Object.assign(e, { getsOut: false, isOnFoot: true, isOut: true, route: undefined, stuck: 0, bestGap: Infinity, bestAt: now });
		return undefined;
	}

	/** At its crowd place: it stands there until the crowd moves it on. */
	private stand(e:Errand, character:unknown, place:Vec, now:number):undefined {
		e.bestAt = now;
		e.stuck = 0;
		this._world!.routes!.steerToward(character, place);
		return undefined;
	}

	/** In reach: done, or for a sticky move, stand by until the target moves off. Its ring place stays its own while it stands there. */
	private arrive(id:string, e:Errand, character:unknown, now:number):ArcResult | undefined {
		if (!e.opts.sticky) {
			if (e.slot && 'target' in e.dest) {
				const settled = this._settled.get(e.dest.target) ?? new Map<string, { ring:number; index:number }>();
				this._settled.set(e.dest.target, settled.set(id, e.slot));
			}
			return { status: 'ok', verb: e.verb };
		}
		e.route = undefined;
		e.bestAt = now;
		e.stuck = 0;
		this._world!.routes!.stop(character);
		return undefined;
	}

	private isStuck(e:Errand, now:number):boolean {
		if (now - e.bestAt < STUCK_AFTER) {
			return false;
		}
		e.stuck += 1;
		e.bestAt = now;
		e.bestGap = Infinity;
		return true;
	}

	/** Whether its route still stands past the point it heads for: no step from there on has closed or grown dearer since it was planned. */
	private holds(e:Errand, character:unknown):boolean {
		const points = e.route?.points;
		if (!points || !e.costs || e.next >= points.length) {
			return false;
		}
		const ahead = stepCosts(this._world!.routes!, character, points[e.next], points.slice(e.next + 1));
		return ahead.every((cost, i) => cost <= e.costs![e.next + 1 + i] + 1e-9);
	}

	/**
	 * New route to `goal`: its search starts, or goes on from the tick before, for as many points as this tick has left
	 * ({@link SEARCH_RATE}). While `e.search` stays, it is not done. A result means there is no way. A ride with no way
	 * there goes as near as it gets, for its rider to get out and walk on.
	 */
	private plan(e:Errand, character:unknown, me:Vec, goal:RouteGoal, dest:Vec | undefined, toPlace:boolean):ArcResult | undefined {
		const routes = this._world!.routes!;
		if (!e.search) {
			if (e.stuck >= STUCK_TRIES) {
				return { status: 'failed', verb: e.verb, reason: 'stuck' };
			}
			e.search = { run: searchRoute(routes, character, me, goal), from: me, dest, toPlace };
			e.noWay = undefined;
		}
		const route = this.searchOn(e.search.run);
		if (!route) {
			return undefined;
		}
		const from = e.search.from;
		const now = this._now();
		[dest, toPlace] = [e.search.dest, e.search.toPlace];
		// The time its way took to be found is no time stuck.
		Object.assign(e, { search: undefined, route: undefined, costs: undefined, getsOut: false, plannedAt: now, plannedTo: dest, toPlace, next: 0, bestGap: Infinity, bestAt: now });
		if ('blockers' in route) {
			if (e.isRiding && !toPlace) {
				[e.route, e.getsOut] = [route.nearest, true];
				return undefined;
			}
			const why = route.blockers.length > 0 ? blockedReason(route) : '';
			const target = 'target' in e.dest ? e.dest.target : undefined;
			const reason = 'goal' in e.dest ? e.dest.noWay(why) : target !== undefined ? noWayTo((name) => name(target), why) : why || 'no way there';
			const by = route.blockers.flatMap((b) => (b.by ? [b.by] : []));
			const failed:ArcResult = { status: 'failed', verb: e.verb, reason, unreachable: target, ...by.length > 0 ? { blockedBy: by } : {} };
			// It still goes as near as it can when it sees where it heads from there, and fails there.
			if (dest && !toPlace && !e.opts.sticky && clarityOf(this._world!, Medium.Light, route.nearest.points.at(-1) ?? from, dest) > 0) {
				[e.route, e.noWay] = [route.nearest, failed];
				return undefined;
			}
			return failed;
		}
		e.route = route;
		e.costs = stepCosts(routes, character, createAt(routes, from), route.points);
		return undefined;
	}

	/** Goes on with `search` for as many points as this tick has left: what it found, once done. */
	private searchOn(search:Generator<undefined, Route | Blocked, undefined>):Route | Blocked | undefined {
		while (this._searchLeft > 0) {
			this._searchLeft -= 1;
			const step = search.next();
			if (step.done) {
				return step.value;
			}
		}
		return undefined;
	}
}
