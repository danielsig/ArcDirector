import { Input } from './Input.js';
import { Audio } from '../audio/Audio.js';
import * as THREE from 'three';
import { BoxCollider } from './BoxCollider.js';
import { ColliderGrid } from './ColliderGrid.js';
import { blockerAt, stepPhysics, type BlockerOpts } from './physics.js';
import { dispatch, flushStart } from './dispatch.js';
import { updateEffects } from '../render/effects.js';
import { linecast, type LineHit, type LinecastOpts } from './linecast.js';
import type { Bounds } from './bounds.js';
import { gridKey, Terrain } from './Terrain.js';
import type { Component } from './Component.js';
import type { Renderer } from '../render/Renderer.js';
import type { GameObject } from './GameObject.js';
import type { Vec3 } from './Transform.js';
import type { Constructor, TerrainType, WorldType } from './core-types.js';

const NONE:readonly GameObject[] = [];

/** An object as `World.reindex` last found it: its collider, its position and tile, and, while its collider is enabled, the footprint it was placed with and whether it stops bodies. */
interface Indexed {
	col:BoxCollider | undefined;
	x:number;
	z:number;
	tile:number | undefined;
	sizeX:number | undefined;
	sizeZ:number | undefined;
	pad:number | undefined;
	shape:BoxCollider['shape'] | undefined;
	isSolid:boolean | undefined;
}
const pos = new THREE.Vector3();

export class World {
	public readonly objects:GameObject[] = [];
	/**
	 * Counts each change to what this world holds: an object joining or leaving, a component added to one of its objects
	 * or removed. What is listed by component (each frame hook's) is listed again once it has moved on.
	 */
	public structure = 0;
	/**
	 * Counts each `reindex` that found something moved, joined or gone: what was worked out from where things stand
	 * (`blocker`, `linecast`, `forEachNear`) holds until it has moved on.
	 */
	public placement = 0;
	/** Game seconds this world has run: `Game.tick` moves it on, and only while not paused. */
	public time = 0;
	/** Game seconds the last frame moved {@link time} on. */
	public deltaTime = 0;
	/** How far the fixed steps have caught up with {@link time}. */
	public fixedTime = 0;
	/** Game seconds of one fixed step. */
	public fixedDeltaTime = 0.02;
	public readonly native = new THREE.Scene();
	/** Procedural mixer. Silent when AudioContext is missing. */
	public readonly audio = new Audio();
	/** Keyboard and mouse on the canvas. `Game` attaches it. */
	public readonly input = new Input();
	/** What draws this world, its canvas included. `Game` sets it; undefined when headless. */
	public renderer:Renderer | undefined;
	/** How bright every light is but the sun. 1 leaves them as authored. Set before `Renderer.applyLook`. */
	public lightLevel = 1;
	/** The ground: chunks, tiles and what stands where. A host sets its own subclass (`KindlingTypes.terrain`). */
	public readonly terrain:TerrainType = new Terrain(this as WorldType) as TerrainType;
	/** Every enabled collider in the world, in each tile its footprint touches: what `forEachNear` and `linecast` look up. */
	public readonly colliderGrid = new ColliderGrid(() => this.terrain.tileSize || 1);
	private readonly _doomed:GameObject[] = [];
	/** Calls waiting on game time, soonest first. */
	private _timers:{ at:number; fn:()=>void }[] = [];
	/** The components {@link forEachComponent} was asked for, by type, as of the `structure` they were listed at. */
	private _listed = { structure: -1, byType: new Map<Constructor<Component>, Component[]>() };
	/** The first object of each id, as of the `structure` they were listed at. */
	private _byID = { structure: -1, first: new Map<string, GameObject>() };
	/** Spatial hash: objects by the tile under their position, as of the last `reindex`. */
	private _tiles = new Map<number, GameObject[]>();
	/** How the last `reindex` found each of `objects`, in their order, and the `structure` and tile size the spatial hash was last listed whole for. */
	private _indexed:Indexed[] = [];
	private _indexedFor = { structure: -1, tileSize: 0 };

	public add(go:GameObject):GameObject {
		if (go.world && go.world !== this) {
			throw new Error('GameObject already belongs to another World');
		}
		if (this.objects.includes(go)) {
			go.awakeAll();
			return go;
		}
		this.registerTree(go);
		if (!go.parent && go.isInSight) {
			this.native.add(go.transform.object3D);
		}
		go.awakeAll();
		return go;
	}

	/** Queue destroy; flushed at the end of `Game.tick`. Children follow. */
	public destroy(go:GameObject):void {
		if (!this._doomed.includes(go)) {
			this._doomed.push(go);
		}
	}

	/**
	 * Unregister this object and its children now, still attached to it, so `add` brings the tree back; parked, it no
	 * longer comes back with its chunk. Fires no `onDestroy`.
	 */
	public remove(go:GameObject):void {
		this.terrain.dropParked(go);
		if (go.world !== this) {
			return;
		}
		if (go.parent) {
			go.parent = undefined;
		}
		go.transform.object3D.removeFromParent();
		this.unregisterTree(go);
	}

	private unregisterTree(go:GameObject):void {
		const col = go.getComponent(BoxCollider);
		if (col) {
			this.colliderGrid.drop(col);
		}
		const queued = this._doomed.indexOf(go);
		if (queued >= 0) {
			this._doomed.splice(queued, 1);
		}
		const i = this.objects.indexOf(go);
		if (i >= 0) {
			this.objects.splice(i, 1);
			this.structure += 1;
		}
		go.world = undefined;
		for (const child of go.children) {
			this.unregisterTree(child);
		}
	}

	/** Restarts this world's clock at `time` (a loaded save's), with no fixed steps owed. */
	public resetTime(time = 0):void {
		this.time = time;
		this.deltaTime = 0;
		this.fixedTime = time;
		this.fixedDeltaTime = 0.02;
	}

	/** Calls `fn` once `seconds` of game time from now (paused time does not count), before that frame's `update`. */
	public after(seconds:number, fn:()=>void):void {
		const at = this.time + seconds;
		const i = this._timers.findIndex((t) => t.at > at);
		this._timers.splice(i < 0 ? this._timers.length : i, 0, { at, fn });
	}

	/**
	 * One frame of `dt` game seconds: the clock moves on, then the component loop runs (due fixed steps, `start`, due
	 * `after` calls, `update`, physics, `lateUpdate`, effects, queued destroys). `Game.tick` calls it; a world no `Game`
	 * runs (one played headless beside another) is stepped by calling it.
	 */
	public step(dt:number):void {
		this.deltaTime = dt;
		this.time += dt;
		while (this.time - this.fixedTime >= this.fixedDeltaTime) {
			this.fixedTime += this.fixedDeltaTime;
			dispatch(this, 'fixedUpdate', this.fixedDeltaTime);
		}
		flushStart(this);
		this.runTimers();
		dispatch(this, 'update', dt);
		stepPhysics(this, dt);
		dispatch(this, 'lateUpdate', dt);
		updateEffects(dt);
		this.flushDestroy();
	}

	/** Destroys every object (`onDisable`, `onDestroy`), then lets go of input and audio. */
	public dispose():void {
		this.objects.filter((go) => !go.parent).forEach((go) => this.destroy(go));
		this.flushDestroy();
		this.input.detach();
		this.audio.dispose();
	}

	/** Runs the `after` calls that are due. {@link step} calls it each frame. */
	public runTimers():void {
		while (this._timers.length > 0 && this._timers[0]!.at <= this.time) {
			this._timers.shift()!.fn();
		}
	}

	public flushDestroy():void {
		const pending = this._doomed.splice(0);
		for (const go of pending) {
			this.destroyNow(go);
		}
	}

	/** The first of `objects` with that id. */
	public findByID(id:string):GameObject | undefined {
		if (this._byID.structure !== this.structure) {
			this._byID = { structure: this.structure, first: new Map() };
			for (const go of this.objects) {
				if (!this._byID.first.has(go.id)) {
					this._byID.first.set(go.id, go);
				}
			}
		}
		const listed = this._byID.first.get(id);
		// An object given another id since they were listed is found by looking through them all.
		return listed?.id === id ? listed : this.objects.find((go) => go.id === id);
	}

	/** Calls `fn` with each object's enabled `ctor` component, those of the objects here as it starts. */
	public forEachComponent<T extends Component>(
		ctor:Constructor<T>,
		fn:(c:T, go:GameObject)=>void,
	):void {
		for (const c of this.componentsOf(ctor)) {
			if (c.enabled && c.gameObject.world === this) {
				fn(c, c.gameObject);
			}
		}
	}

	/** Each object's `ctor` component, in the objects' order: listed once per type, and again when {@link structure} has moved on. */
	private componentsOf<T extends Component>(ctor:Constructor<T>):readonly T[] {
		if (this._listed.structure !== this.structure) {
			this._listed = { structure: this.structure, byType: new Map() };
		}
		let list = this._listed.byType.get(ctor) as T[] | undefined;
		if (!list) {
			list = [];
			for (const go of this.objects) {
				const c = go.getComponent(ctor);
				if (c) {
					list.push(c);
				}
			}
			this._listed.byType.set(ctor, list);
		}
		return list;
	}

	/** Objects whose position is in tile `(tx, tz)`. Tiles are `tileSize` (1 when 0). */
	public objectsInTile(tx:number, tz:number):readonly GameObject[] {
		return this._tiles.get(gridKey(tx, tz)) ?? NONE;
	}

	/**
	 * Every object whose enabled collider touches a tile `area` touches (`colliderGrid`), plus those with none centered
	 * in one (`objectsInTile`), each once. Check exactly.
	 */
	public forEachNear(area:Bounds, fn:(go:GameObject)=>void):void {
		const size = this.terrain.tileSize || 1;
		const [minTx, minTz, maxTx, maxTz] = [Math.floor(area.minX / size), Math.floor(area.minZ / size), Math.floor(area.maxX / size), Math.floor(area.maxZ / size)];
		this.colliderGrid.forEachIn(minTx, minTz, maxTx, maxTz, (col) => fn(col.gameObject));
		for (let tz = minTz; tz <= maxTz; tz++) {
			for (let tx = minTx; tx <= maxTx; tx++) {
				for (const go of this.objectsInTile(tx, tz)) {
					const col = go.getComponent(BoxCollider);
					if (!col || !this.colliderGrid.holds(col)) {
						fn(go);
					}
				}
			}
		}
	}

	/**
	 * What `body` would run into standing at `x`, `z`: a solid collider that never moves (no `Rigidbody`), else
	 * `'terrain'` (a blocked tile's solids, or ground it cannot step to `from` where it is), else nothing. The same
	 * tests physics pushes bodies out with, so routes planned with it are ones bodies can walk; a cylinder stops a body
	 * standing over its middle, and one stepping `from` somewhere where its middle or a side square on would meet the
	 * axis, and one whose corner only brushes it slides round. With no `body`, what stands at the point itself. Objects
	 * are where the last `reindex` found them.
	 */
	public blocker(body:GameObject | undefined, x:number, z:number, opts?:BlockerOpts):GameObject | 'terrain' | undefined {
		return blockerAt(this, body, x, z, opts);
	}

	/** The first thing on the straight line from `from` to `to` ({@link linecast}). Objects are where the last `reindex` found them. */
	public linecast(from:Vec3, to:Vec3, opts?:LinecastOpts):LineHit | undefined {
		return linecast(this, from, to, opts);
	}

	/** Updates the spatial hash and `colliderGrid` for each object that moved or whose collider changed size since the last call (every object, once one has joined or left). Physics calls this after moving bodies and resolving collisions.
	 * If you've moved things around and need functions such as {@link objectsInTile} or {@link forEachNear}
	 * to use updated positions without waiting for the next step, call this beforehand.
	*/
	public reindex():void {
		const size = this.terrain.tileSize || 1;
		// Objects came or went, or the tiles changed size: every tile is listed anew. Else only what moved is moved.
		let isChanged = false;
		if (this._indexedFor.structure !== this.structure || this._indexedFor.tileSize !== size) {
			isChanged = true;
			this._indexedFor = { structure: this.structure, tileSize: size };
			this._tiles = new Map();
			this._indexed = this.objects.map((go) => ({ col: go.getComponent(BoxCollider), x: NaN, z: NaN, tile: undefined, sizeX: undefined, sizeZ: undefined, pad: undefined, shape: undefined, isSolid: undefined }));
		}
		for (let i = 0; i < this.objects.length; i++) {
			const go = this.objects[i]!;
			const at = this._indexed[i]!;
			const p = go.transform.worldPositionVec(pos);
			const footprint = at.col?.enabled ? at.col : undefined;
			const isSolid = footprint && footprint.solid && !footprint.isTrigger;
			if (at.x === p.x && at.z === p.z && at.sizeX === footprint?.size.x && at.sizeZ === footprint?.size.z && at.pad === footprint?.pad && at.shape === footprint?.shape && at.isSolid === isSolid) {
				continue;
			}
			isChanged = true;
			if (footprint) {
				this.colliderGrid.place(footprint);
			}
			const tile = gridKey(Math.floor(p.x / size), Math.floor(p.z / size));
			if (at.tile !== tile) {
				const left = at.tile === undefined ? undefined : this._tiles.get(at.tile);
				left?.splice(left.indexOf(go), 1);
				const entered = this._tiles.get(tile);
				if (entered) {
					entered.push(go);
				}
				else {
					this._tiles.set(tile, [go]);
				}
			}
			Object.assign(at, { x: p.x, z: p.z, tile, sizeX: footprint?.size.x, sizeZ: footprint?.size.z, pad: footprint?.pad, shape: footprint?.shape, isSolid });
		}
		if (isChanged) {
			this.placement += 1;
		}
	}

	private registerTree(go:GameObject):void {
		if (!this.objects.includes(go)) {
			this.objects.push(go);
			this.structure += 1;
		}
		go.world = this;
		go.transform.object3D.name = go.name;
		for (const child of go.children) {
			this.registerTree(child);
		}
	}

	private destroyNow(go:GameObject):void {
		if (go.world !== this) {
			this.terrain.dropParked(go);
			return;
		}
		for (const child of [...go.children]) {
			this.destroyNow(child);
		}
		if (go.parent) {
			go.parent = undefined;
		}
		for (const c of go.components()) {
			if (c.enabled) {
				c.onDisable();
			}
			c.onDestroy();
		}
		const i = this.objects.indexOf(go);
		if (i >= 0) {
			this.objects.splice(i, 1);
			this.structure += 1;
		}
		go.transform.object3D.removeFromParent();
		go.world = undefined;
	}
}
