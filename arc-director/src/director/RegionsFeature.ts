import type { Character } from '../character/Character.js';
import type { Vec } from '../world/world-types.js';
import { distance } from '../world/vec.js';
import { poseOf } from '../world/lookup.js';
import { isInside } from '../world/placement.js';
import { internalsOf } from '../internals.js';
import type { ArcDirector } from './ArcDirector.js';
import type { Condition } from './director-types.js';
import { Feature, type FeatureTick } from './Feature.js';
import { sortBy } from '../utils/collections.js';

/**
 * Where a region is, in the game's own `Vec`s: a box between two opposite corners (a segment in 1D, a rectangle in
 * 2D, a box in 3D), or a ball around `center` (an interval, a circle, a sphere). An infinite corner leaves its axis
 * open: `from: [0, -Infinity, 40], to: [16, Infinity, 56]` is a room at any height. Or `on` a thing or a place of
 * the ground, by its ID (anything `find` or a feature's `namedGround` knows): whoever is in it, as the watch `isInside`
 * says (held by it, else within its shape), or with `radius`, a ball round it that goes where it goes. Either holds no
 * one while it has no pose.
 */
export type RegionShape = { from:Vec; to:Vec } | { center:Vec; radius:number } | { on:string; radius?:number };

/** A shape where it is this tick: a ball on a thing centered where that thing stands. */
type Extent = { from:Vec; to:Vec } | { center:Vec; radius:number } | { on:string };

/** Argument to `RegionsFeature.add`: where it is, and what it does to each character in it. */
export type RegionSpec<TEntity = unknown> = RegionShape & {
	/**
	 * What it is like to be here, or what is going on ("This room smells of flowers."): pinned as a memory in the mind of
	 * each character while inside the region, and forgotten leaving. A collective reads it with who is there
	 * ("Tom: This room smells of flowers."). Read again every tick, so a function (given the character's body, as
	 * the callbacks are) or a getter can change it while they stay, or empty it to unpin it.
	 */
	memory?:string | ((body:TEntity)=>string | undefined);
	/**
	 * Who the region is for. A watch, as each character sees the world (`'me is "Undead"'`, `'isHurt(me)'`), or a
	 * test of its body. Anyone else is never in it: no memory, no callbacks, and a character the filter stops
	 * holding for leaves. Default: everyone.
	 */
	who?:Condition<TEntity>;
	/** Checked every tick. When it returns true, the region is removed and everyone in it leaves. */
	until?:()=>boolean;
	/**
	 * The callbacks get the character's body (`ArcDirector.bodyOf`), as verb handlers do; a character the world finds no
	 * body for is in no region. `onExit` gets the last body it was seen with, since it may have none by then.
	 */
	onEnter?(body:TEntity):void;
	/** Every tick it is still inside after the one it entered on, with how long it has stayed (game seconds) and that tick's `dt`. */
	onStay?(body:TEntity, stayed:number, dt:number):void;
	/** With how long it stayed, in game seconds. */
	onExit?(body:TEntity, stayed:number):void;
};

/** Whether one at `point` is in `shape`, with `isWithin` saying whether it is in a thing or place. */
function inRegion(shape:Extent, point:Vec, isWithin:(place:string)=>boolean):boolean {
	if ('on' in shape) {
		return isWithin(shape.on);
	}
	if ('radius' in shape) {
		return distance(point, shape.center) <= shape.radius;
	}
	return shape.from.every((a, i) => point[i] >= Math.min(a, shape.to[i]) && point[i] <= Math.max(a, shape.to[i]));
}

/** Where `shape` is now, with `pointOf` placing the thing a ball is on; none while that thing has no point. */
function extentOf(shape:RegionShape, pointOf:(id:string)=>Vec | undefined):Extent | undefined {
	if (!('on' in shape)) {
		return shape;
	}
	if (shape.radius === undefined) {
		return { on: shape.on };
	}
	const center = pointOf(shape.on);
	return center && { center, radius: shape.radius };
}

/** From this many region × character checks a tick up, a sweep along the first axis picks who each region tests. */
const SWEEP_FROM = 2000;

type Placed<TEntity> = readonly [Character<TEntity>, Vec];

/** A character in a region: since when, its body as last seen, and the text pinned now with the collective that knows it too. */
type Pinned<TEntity> = { since:number; body:TEntity; text?:string; group?:string };

type Region<TEntity> = {
	name:string;
	spec:RegionSpec<TEntity>;
	/** The thing it is on, placed again every tick. */
	on:string | undefined;
	/** Where it is; none while the entity it is on has no pose. */
	extent:Extent | undefined;
	/** Its extent on the first axis, for the sweep. */
	lo:number;
	hi:number;
	/** Who is inside, and the memory pinned for each. */
	inside:Map<Character<TEntity>, Pinned<TEntity>>;
};

/**
 * Regions, and who is in each: places that inject memories or run callbacks while characters are in them
 * (`addRegions({ Crypt: { from, to, memory } })`). Needs `withWorld` with `find` and `getPose`. A memory's id
 * is the region's and the character's. The first time a character is ticked, any region memory a save brought back for
 * it is dropped, and the regions it stands in pin theirs again on that tick.
 *
 * Regions are often the simplest way to give a mind what it needs, just when it needs it. Goals and pinned memories stay
 * in a mind for good; a region's memory reaches the right characters at the right time and goes away once it is beside
 * the point: a room's atmosphere, the dread at a monster's lair, a character's presence and aura, an item's instruction
 * manual, one character's own take on a place, a pep talk as a journey begins. The prompt stays short, and minds stay on
 * what matters. Cheap to have many of: with many regions and characters the check sweeps and prunes, so it grows as
 * `n log n` rather than `n²`.
 */
export class RegionsFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _regions = new Map<string, Region<TEntity>>();
	/** `_regions` by `lo`, for the sweep; rebuilt after a region is added or removed. */
	private _byLo:Region<TEntity>[] | undefined;
	/** Characters `forgetRegions` already ran for. */
	private readonly _seen = new WeakSet<Character<TEntity>>();

	public override readonly order = 10;

	/** Add each of `regions` by its name ({@link add}). */
	public configure(regions:{ readonly [region:string]:RegionSpec<TEntity> }):this {
		Object.entries(regions).forEach(([name, spec]) => this.add(name, spec));
		return this;
	}

	/** Region `name` ({@link RegionSpec}). The same name again replaces it: everyone in the old one leaves first. */
	public add(name:string, spec:RegionSpec<TEntity>):this {
		this.remove(name);
		const on = 'on' in spec ? spec.on : undefined;
		const region:Region<TEntity> = { name, spec, on, extent: undefined, lo: Infinity, hi: -Infinity, inside: new Map() };
		place(region, extentOf(spec, () => undefined));
		this._regions.set(name, region);
		this._byLo = undefined;
		return this;
	}

	/** Remove regions by name: everyone `who` counted as inside leaves, its memory unpinned and `onExit` called. Unknown names are ignored. */
	public remove(...names:string[]):this {
		for (const name of names) {
			const region = this._regions.get(name);
			this._regions.delete(name);
			this._byLo = undefined;
			for (const [character, pinned] of region?.inside ?? []) {
				this.leave(region!, character, pinned, this.director.time);
			}
		}
		return this;
	}

	/** Enter, stay or leave, for each character where the world puts it now, and each region on a thing where it puts that. One with no point is nowhere. */
	public override beforeWatches({ dt, now }:FeatureTick):void {
		const world = this.director.world && internalsOf(this.director).ground(this.director.world);
		if (!world) {
			return;
		}
		const pointOf = (id:string):Vec | undefined => poseOf(world, id)?.point;
		for (const region of [...this._regions.values()].filter((r) => r.spec.until?.())) {
			this.remove(region.name);
		}
		if (this._regions.size === 0) {
			return;
		}
		for (const region of this._regions.values()) {
			if (region.on !== undefined) {
				place(region, extentOf(region.spec, pointOf));
				this._byLo = undefined;
			}
		}
		const characters = this.director.characters();
		const placed:Placed<TEntity>[] = [];
		for (const character of characters) {
			if (!this._seen.has(character)) {
				this._seen.add(character);
				forgetRegions(character);
			}
			const point = pointOf(character.id);
			if (point) {
				placed.push([character, point]);
			}
		}
		const present = new Set(characters);
		const near = this._regions.size * placed.length >= SWEEP_FROM ? sweep(this._byLo ??= sortBy(this._regions.values(), (region) => region.lo), placed) : undefined;
		for (const region of this._regions.values()) {
			const { spec, extent, inside } = region;
			const admitted = new Map<Character<TEntity>, TEntity>();
			for (const [character, point] of near ? near.get(region) ?? [] : placed) {
				const body = extent && inRegion(extent, point, (place) => isInside(world, character.id, place)) ? character.body : undefined;
				if (body !== undefined && (spec.who === undefined || this.director.isMet(character.id, spec.who))) {
					admitted.set(character, body);
				}
			}
			for (const [character, pinned] of inside) {
				if (!present.has(character)) {
					// Gone from the director, or rebuilt by a restore: dropped quietly.
					inside.delete(character);
				}
				else if (!admitted.has(character)) {
					this.leave(region, character, pinned, now);
				}
			}
			for (const [character, body] of admitted) {
				const pinned = inside.get(character);
				if (pinned) {
					pinned.body = body;
					this.pin(region, character, pinned, now);
					spec.onStay?.(body, now - pinned.since, dt);
				}
				else {
					this.enter(region, character, body, now);
				}
			}
		}
	}

	private enter(region:Region<TEntity>, character:Character<TEntity>, body:TEntity, now:number):void {
		const pinned:Pinned<TEntity> = { since: now, body };
		this.pin(region, character, pinned, now);
		region.inside.set(character, pinned);
		region.spec.onEnter?.(body);
	}

	/**
	 * Pin the memory as `spec.memory` reads now (once): added, replaced when it or who knows it changed, dropped when it
	 * is empty. It is the character's note, known by it and the collective that thinks for it, which reads it with the
	 * character's name in front (`Tom: This room smells of flowers.`); a move pins it again for the new one.
	 */
	private pin({ name, spec }:Region<TEntity>, character:Character<TEntity>, pinned:Pinned<TEntity>, now:number):void {
		const read = spec.memory;
		const text = typeof read === 'function' ? read(pinned.body) : read;
		const group = character.collective?.id;
		if (text === pinned.text && group === pinned.group) {
			return;
		}
		const id = memoryID(name, character);
		internalsOf(character.persona.memory).drop(id);
		if (text) {
			character.persona.memory.add({ id, category: 'semantic', text, knownBy: [character.id, ...group ? [group] : []], writer: character.id, tags: ['region', name], pinned: true }, now);
		}
		Object.assign(pinned, { text, group });
	}

	private leave({ name, spec, inside }:Region<TEntity>, character:Character<TEntity>, { since, body }:Pinned<TEntity>, now:number):void {
		internalsOf(character.persona.memory).drop(memoryID(name, character));
		inside.delete(character);
		spec.onExit?.(body, now - since);
	}
}

/** Put `region` at `extent`, and its span on the first axis with it; one with no extent spans nothing, one in a thing everything. */
function place<TEntity>(region:Region<TEntity>, extent:Extent | undefined):void {
	region.extent = extent;
	[region.lo, region.hi] = !extent ? [Infinity, -Infinity]
		: 'on' in extent ? [-Infinity, Infinity]
		: 'radius' in extent ? [extent.center[0] - extent.radius, extent.center[0] + extent.radius]
		: [Math.min(extent.from[0], extent.to[0]), Math.max(extent.from[0], extent.to[0])];
}

/**
 * For each region, the characters within its extent on the first axis: regions sorted by where they start, characters
 * by where they stand, and one sweep across both keeping the regions open at each character.
 */
function sweep<TEntity>(byLo:readonly Region<TEntity>[], placed:readonly Placed<TEntity>[]):Map<Region<TEntity>, Placed<TEntity>[]> {
	const near = new Map<Region<TEntity>, Placed<TEntity>[]>();
	let open:Region<TEntity>[] = [];
	let next = 0;
	for (const body of [...placed].sort((a, b) => a[1][0] - b[1][0])) {
		const x = body[1][0];
		while (next < byLo.length && byLo[next].lo <= x) {
			open.push(byLo[next++]);
		}
		open = open.filter((region) => region.hi >= x);
		for (const region of open) {
			const bodies = near.get(region);
			if (bodies) {
				bodies.push(body);
			}
			else {
				near.set(region, [body]);
			}
		}
	}
	return near;
}

/**
 * Called when a `character` gets added and before it gets memories pinned from regions it stands in.
 * This makes sure a character restored from a save drops the region lines its save kept and re-pins the right ones.
 */
function forgetRegions<TEntity>(character:Character<TEntity>):void {
	const { memory } = character.persona;
	const suffix = `:${character.id}`;
	for (const record of memory.all().filter((r) => r.id.startsWith('region:') && r.id.endsWith(suffix))) {
		internalsOf(memory).drop(record.id);
	}
}

function memoryID(name:string, character:{ id:string }):string {
	return `region:${name}:${character.id}`;
}

declare module './ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link RegionsFeature}: `addRegions({ Crypt: { from, to, memory } })`. A name added before is replaced. */
		addRegions(regions:{ readonly [region:string]:RegionSpec<TEntity> }):this;
		getRegions():RegionsFeature<TEntity> | undefined;
	}
}
export function addRegions<TEntity>(this:ArcDirector<TEntity>, regions:{ readonly [region:string]:RegionSpec<TEntity> }):ArcDirector<TEntity> {
	return this.configureFeature(RegionsFeature<TEntity>, () => new RegionsFeature<TEntity>(), (feature) => feature.configure(regions));
}
