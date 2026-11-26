import type { StepArg } from '../arc/arc-types.js';
import type { NamingText } from '../character/text-with-ids.js';
import { stepToward, wayToward } from '../world/formation.js';
import { add } from '../world/vec.js';
import type { Vec } from '../world/world-types.js';
import type { CharacterKind, Dial, Facing, Made, PlaceRow, Placement, RoomSpec, ThingKind, Worldbuilding } from '../world/worldbuilding-types.js';
import type { Scalar } from '../json.js';
import type { SceneWorld } from './scene-world.js';

/** A place on the scene's grid: its row, and where its middle is (`[x, z]`, north −Z). */
export interface ScenePlace extends PlaceRow {
	at:Vec;
}

/** What a {@link SceneWorldbuilding} offers: places, kinds of thing and of character, and dials with their first values. */
export interface SceneWorldbuildingSpec {
	places?:readonly ScenePlace[];
	kinds?:Readonly<Record<string, CharacterKind | ThingKind>>;
	dials?:Readonly<Record<string, Omit<Dial, 'get' | 'set'> & { value:Scalar }>>;
}

/**
 * What a gamemaster builds over a {@link SceneWorld}'s grid, for tests: places by name, things and bodies put down
 * where a {@link Placement} says, rooms as places, and dials. Nothing changes outside a buildable place.
 */
export class SceneWorldbuilding implements Worldbuilding<string> {
	/** How often the world was committed: once an arc that changed it. */
	public commits = 0;
	/** The params each thing or body was spawned with, by ID. */
	public readonly params = new Map<string, Readonly<Record<string, StepArg>>>();
	/** Which way each thing or body was turned as it was put down, by ID: what its placement's `facing` said at its spot. */
	public readonly facings = new Map<string, Facing>();
	private readonly _world:SceneWorld;
	private readonly _spec:SceneWorldbuildingSpec;
	private readonly _places:ScenePlace[];
	private readonly _dials:Readonly<Record<string, Dial>>;

	constructor(world:SceneWorld, spec:SceneWorldbuildingSpec) {
		this._world = world;
		this._spec = spec;
		this._places = [...spec.places ?? []];
		for (const place of this._places) {
			world.putThing(place.id, place.at, place.kind);
		}
		this._dials = Object.fromEntries(Object.entries(spec.dials ?? {}).map(([name, { value, ...dial }]) => {
			let now = value;
			return [name, { ...dial, get: () => now, set: (to:Scalar):Made => {
				const before = now;
				now = to;
				return { ok: true, undo: () => { now = before; } };
			} }];
		}));
	}

	public getPlaces():readonly PlaceRow[] {
		return this._places.map(({ at, ...row }) => row);
	}

	public getKinds():Readonly<Record<string, CharacterKind | ThingKind>> {
		return this._spec.kinds ?? {};
	}

	public spawn(kind:string, id:string, at:Placement<string>, seed:number, params:Readonly<Record<string, StepArg>>):Made {
		this.params.set(id, params);
		if (this._spec.kinds?.[kind]?.type !== 'character') {
			return this.put(id, at, kind);
		}
		const point = this.spot(at);
		if (!Array.isArray(point)) {
			return { ok: false, reason: point };
		}
		this._world.place(id, point, {});
		this.turn(id, at, point);
		return { ok: true, undo: () => this._world.remove(id) };
	}

	public move(thing:string, at:Placement<string>):Made {
		const before = this._world.getPose(thing)!.point;
		const made = this.put(thing, at);
		return made.ok ? { ok: true, undo: () => this._world.putThing(thing, before) } : made;
	}

	public copy(thing:string, as:string, at:Placement<string>):Made {
		const made = this.put(as, at, this._world.kindOf(thing));
		for (const [item, n] of made.ok ? this._world.holdings(thing) : []) {
			this._world.add(as, item, n);
		}
		return made;
	}

	public remove(thing:string):Made {
		return this.takeAway(thing);
	}

	public dig(room:RoomSpec<string>):Made {
		const point = this.spot(room.at);
		if (!Array.isArray(point)) {
			return { ok: false, reason: point };
		}
		const place:ScenePlace = { id: room.id, kind: 'room', width: room.width, depth: room.depth, at: point };
		this._places.push(place);
		this._world.putThing(room.id, point, 'room');
		return { ok: true, undo: () => {
			this._places.splice(this._places.indexOf(place), 1);
			this._world.remove(room.id);
		} };
	}

	public commit():void {
		this.commits += 1;
	}

	public getDials():Readonly<Record<string, Dial>> {
		return this._dials;
	}

	/** A thing called `id` of `kind` where `at` says. */
	private put(id:string, at:Placement<string>, kind?:string):Made {
		const point = this.spot(at);
		if (!Array.isArray(point)) {
			return { ok: false, reason: point };
		}
		this._world.putThing(id, point, kind);
		this.turn(id, at, point);
		return { ok: true, undo: () => this._world.remove(id) };
	}

	/** `id` turned the way `at` says at `point`, or left as it was when it says none. */
	private turn(id:string, at:Placement<string>, point:Vec):void {
		const facing = at.facing?.(point);
		if (facing) {
			this.facings.set(id, facing);
		}
	}

	/** `id` taken off the grid, and how to put it back where it was, holding what it held. */
	private takeAway(id:string):Made {
		const point = this._world.getPose(id)!.point;
		const character = this._world.characters.includes(id);
		this._world.remove(id);
		return { ok: true, undo: () => (character ? this._world.place(id, point, {}) : this._world.putThing(id, point)) };
	}

	/** Where `at` points on the grid, or why it points nowhere: a place not there, a side not known, or outside every buildable place. */
	private spot(at:Placement<string>):Vec | NamingText {
		const base = at.against?.thing ?? at.from ?? at.on ?? at.under ?? at.by ?? at.in;
		const origin = base === undefined ? undefined : this._world.getPose(base)?.point;
		if (!base || !origin) {
			return base ? (name) => `there is no ${name(base)}` : 'say where: from=, in= or on=';
		}
		const words = at.toward ?? [at.against?.side ?? []].flat();
		const lost = words.find((word) => !stepToward(this._world, word, origin));
		if (lost !== undefined) {
			return (name) => `no side or place ${name(lost)}`;
		}
		// Beside a thing, or against one, with no side said: its east; under a thing: right there.
		const aside = at.by !== undefined || at.against?.thing !== undefined ? stepToward(this._world, 'east', origin) : undefined;
		const way = wayToward(this._world, words, origin) ?? aside ?? [0, 0];
		const point = add(add(origin, way, base === at.under ? 0 : at.distance ?? 1), at.offset ?? [0, 0]);
		const lot = this._places.find((p) => p.isBuildable && p.width && p.depth && Math.abs(point[0] - p.at[0]) <= p.width / 2 && Math.abs(point[1] - p.at[1]) <= p.depth / 2);
		return lot ? point : 'outside every place you may build in';
	}
}
