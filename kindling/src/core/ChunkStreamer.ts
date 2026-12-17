import { Camera } from '../render/Camera.js';
import { Component } from './Component.js';
import type { Vec3 } from './Transform.js';
import type { World } from './World.js';

/** Meters past its reach an anchor or a camera keeps a loaded chunk, or a chunk in sight, unless it says otherwise. */
const HYSTERESIS = 8;

/** Keeps the chunks around its object loaded. */
export class StreamingAnchor extends Component {
	/** Unloaded chunks this close (meters to their edge) load. */
	public viewRadius = 20;
	/** Loaded chunks stay until this much past `viewRadius`. */
	public hysteresis = HYSTERESIS;
}

/** Parks with chunk `chunkID` when it unloads, and comes back when it loads. */
export class ChunkBound extends Component {
	public chunkID = '';
}

/**
 * Loads the terrain's chunks near any enabled `StreamingAnchor`, and every chunk an enabled `Camera` could show (within
 * its `sight`), and unloads the rest, each `lateUpdate` (`Terrain.load`, `Terrain.unload`). With neither, nothing
 * changes. Then it puts each `ChunkBound` object in sight or out of it (`GameObject.isInSight`): in sight while its
 * chunk is within a camera's `sight`, and once in sight until it is past that by the hysteresis. With no camera, every
 * one is in sight.
 */
export class ChunkStreamer extends Component {
	/** Loads every chunk and unloads none, wherever the anchors and cameras are: for a world whose things all work at once. */
	public loadsEveryChunk = false;
	/** Ids of the chunks out of every camera's sight as of the last `stream`. */
	private _unseen = new Set<string>();

	public override lateUpdate(dt:number):void {
		this.stream();
	}

	/** Load and unload by anchor and camera distance now, and put each chunk's objects in sight or out of it. */
	public stream():void {
		const world = this.gameObject.world;
		if (!world) {
			return;
		}
		const eyes:{ at:Vec3; radius:number; hysteresis:number }[] = [];
		world.forEachComponent(Camera, (cam, go) => eyes.push({ at: go.transform.position, radius: cam.sight, hysteresis: HYSTERESIS }));
		if (this.loadsEveryChunk) {
			world.terrain.loadAll();
		}
		else {
			this.load(world, eyes);
		}
		this.markSight(world, eyes);
	}

	private load(world:World, eyes:readonly { at:Vec3; radius:number; hysteresis:number }[]):void {
		const reaches = [...eyes];
		world.forEachComponent(StreamingAnchor, (anchor, go) => reaches.push({ at: go.transform.position, radius: anchor.viewRadius, hysteresis: anchor.hysteresis }));
		if (reaches.length === 0) {
			return;
		}
		const terrain = world.terrain;
		for (const chunk of terrain.chunks) {
			const loaded = terrain.loaded.has(chunk);
			const keep = reaches.some(({ at, radius, hysteresis }) => chunk.distanceTo(at.x, at.z) <= radius + (loaded ? hysteresis : 0));
			if (keep && !loaded) {
				terrain.load(chunk);
			}
			else if (!keep && loaded) {
				terrain.unload(chunk);
			}
		}
	}

	private markSight(world:World, eyes:readonly { at:Vec3; radius:number; hysteresis:number }[]):void {
		const unseen = new Set<string>();
		if (eyes.length > 0) {
			for (const chunk of world.terrain.loaded) {
				const slack = this._unseen.has(chunk.id) ? 0 : HYSTERESIS;
				if (!eyes.some(({ at, radius }) => chunk.distanceTo(at.x, at.z) <= radius + slack)) {
					unseen.add(chunk.id);
				}
			}
		}
		this._unseen = unseen;
		world.forEachComponent(ChunkBound, (bound, go) => {
			go.isInSight = !unseen.has(bound.chunkID);
		});
	}
}
