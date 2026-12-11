import type { StepArg } from '../arc/arc-types.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { Pose, Vec } from '../world/world-types.js';
import type { Dial } from '../world/DialsFeature.js';
import type { Registry } from '../director/Registry.js';
import type { CharacterKind, PlacePart, Made, PlaceRow, RoomSpec, Spot, ThingKind, Worldbuilding } from '../world/worldbuilding-types.js';
import type { Scalar } from '../json.js';
import type { LandArea } from '../land/land-types.js';
import type { LandPlan } from '../land/LandPlan.js';
import type { SceneWorld } from './scene-world.js';
import { mapValues } from '../utils/collections.js';

/** A place on the scene's grid: its row, and where its middle is (`[x, z]`, north −Z). */
export interface ScenePlace extends PlaceRow {
	at:Vec;
}

/** What a {@link SceneWorldbuilding} offers: places, kinds of thing and of character, and dials with their first values. */
export interface SceneWorldbuildingSpec<TCtx = unknown> {
	places?:readonly ScenePlace[];
	kinds?:{ readonly [kind:string]:CharacterKind<TCtx> | ThingKind };
	dials?:{ readonly [name:string]:Omit<Dial, 'get' | 'set'> & { value:Scalar } };
}

/**
 * What a gamemaster builds over a {@link SceneWorld}'s grid, for tests: places by name, things and bodies put down where
 * the library's spots say, rooms as places, furnishing kept by place, and dials. Its one rule of its own: nothing goes
 * outside a buildable place.
 */
export class SceneWorldbuilding<TCtx = unknown> implements Worldbuilding<string, TCtx> {
	/** How often the world was committed: once an arc that changed it. */
	public commits = 0;
	/** The params each thing or body was spawned with, by ID. */
	public readonly params = new Map<string, { readonly [arg:string]:StepArg }>();
	/** Which way each thing or body was turned as it was put down, by ID. */
	public readonly facings = new Map<string, Vec>();
	/** Each area the land plan said to draw again, and the zones it then held, how many lines (roads, rivers and stretches of border), and the lots in it with their fill (`OakhamLot3:House`), in order. */
	public readonly landed:{ area:LandArea; zones:string[]; lines:number; fills:string[] }[] = [];
	/** How each place was last furnished, by its name: the seed and the part, or the kinds a clearing kept. */
	public readonly furnished = new Map<string, { seed?:number; part?:PlacePart; only?:readonly string[] }>();
	private readonly _world:SceneWorld;
	private readonly _spec:SceneWorldbuildingSpec<TCtx>;
	private readonly _places:ScenePlace[];
	private readonly _dials:{ readonly [name:string]:Dial };

	constructor(world:SceneWorld, spec:SceneWorldbuildingSpec<TCtx>) {
		this._world = world;
		this._spec = spec;
		this._places = [...spec.places ?? []];
		for (const place of this._places) {
			this.putPlace(place);
		}
		this._dials = mapValues(spec.dials ?? {}, ({ value, ...dial }) => {
			let now = value;
			return { ...dial, get: () => now, set: (to:Scalar):Made => {
				const before = now;
				now = to;
				return { ok: true, undo: () => { now = before; } };
			} };
		});
	}

	public getPlaces():readonly PlaceRow[] {
		return this._places.map(({ at, ...row }) => row);
	}

	public getKinds():{ readonly [kind:string]:CharacterKind<TCtx> | ThingKind } {
		return this._spec.kinds ?? {};
	}

	/** Turns down a spot outside every buildable place. */
	public settle(spot:Spot<string>):Pose | NamingText | undefined {
		const [x, z] = spot.point;
		const lot = this._places.find((p) => p.isBuildable && p.width && p.depth && Math.abs(x - p.at[0]) <= p.width / 2 && Math.abs(z - p.at[1]) <= p.depth / 2);
		return lot ? undefined : 'outside every place you may build in';
	}

	public spawn(kind:string, id:string, at:Pose, seed:number, params:{ readonly [arg:string]:StepArg }):Made {
		this.params.set(id, params);
		if (this._spec.kinds?.[kind]?.type !== 'character') {
			return this.put(id, at, kind);
		}
		this._world.place(id, at.point, {});
		this.turn(id, at);
		return { ok: true, undo: () => this._world.remove(id) };
	}

	public move(thing:string, at:Pose):Made {
		const before = this._world.getPose(thing)!.point;
		const made = this.put(thing, at);
		return made.ok ? { ok: true, undo: () => this._world.putThing(thing, before) } : made;
	}

	public copy(thing:string, as:string, at:Pose):Made {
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
		const place:ScenePlace = { id: room.id, kind: 'room', width: room.width, depth: room.depth, at: room.at.point };
		this._places.push(place);
		this.putPlace(place);
		return { ok: true, undo: () => {
			this._places.splice(this._places.indexOf(place), 1);
			this._world.remove(room.id);
		} };
	}

	/** Notes how each place is furnished; refused for a name no place has. */
	public furnish(places:readonly string[], seed:number, part?:PlacePart):Made {
		return this.note(places, (place, i) => ({ seed: seed + i, ...part ? { part } : {} }));
	}

	/** Notes the kinds each place keeps; refused for a name no place has. */
	public clear(places:readonly string[], except:readonly string[]):Made {
		return this.note(places, (place) => ({ ...this.furnished.get(place), only: except }));
	}

	/** Notes `how` each of `places` is furnished; refused for a name no place has. */
	private note(places:readonly string[], how:(place:string, i:number)=>{ seed?:number; part?:PlacePart; only?:readonly string[] }):Made {
		const lost = places.find((place) => !this._places.some((row) => row.id === place));
		if (lost !== undefined) {
			return { ok: false, reason: `no place ${lost}` };
		}
		const was = places.map((place) => this.furnished.get(place));
		places.forEach((place, i) => this.furnished.set(place, how(place, i)));
		return { ok: true, undo: () => places.forEach((place, i) => (was[i] ? this.furnished.set(place, was[i]) : this.furnished.delete(place))) };
	}

	/** Notes what the plan holds now; the grid draws no land. */
	public land(area:LandArea, plan:LandPlan):Made {
		this.landed.push({ area, zones: plan.zones.map((zone) => zone.name), lines: plan.lines().length, fills: plan.lots(area).map((lot) => `${lot.name}:${lot.fill ?? ''}`) });
		return { ok: true };
	}

	public commit():void {
		this.commits += 1;
	}

	/** Its dials, added to `dials` (`withDials`). */
	public addDials(dials:Registry<Dial<unknown>>):void {
		Object.entries(this._dials).forEach(([name, dial]) => dials.add(name, dial));
	}

	/** A place on the grid, as wide and deep as it says. */
	private putPlace(place:ScenePlace):void {
		this._world.putThing(place.id, place.at, place.kind);
		if (place.width && place.depth) {
			this._world.shapes.set(place.id, [{ type: 'box', extent: [place.width, place.depth] }]);
		}
	}

	/** A thing called `id` of `kind` at `at`. */
	private put(id:string, at:Pose, kind?:string):Made {
		this._world.putThing(id, at.point, kind);
		this.turn(id, at);
		return { ok: true, undo: () => this._world.remove(id) };
	}

	/** `id` turned the way `at` faces, or left as it was when it faces no way. */
	private turn(id:string, at:Pose):void {
		if (at.facing) {
			this.facings.set(id, at.facing);
		}
	}

	/** `id` taken off the grid, and how to put it back where it was, holding what it held. */
	private takeAway(id:string):Made {
		const point = this._world.getPose(id)?.point;
		if (!point) {
			return { ok: false, reason: (name) => `there is no ${name(id)}` };
		}
		const character = this._world.characters.includes(id);
		this._world.remove(id);
		return { ok: true, undo: () => (character ? this._world.place(id, point, {}) : this._world.putThing(id, point)) };
	}
}
