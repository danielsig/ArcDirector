import * as THREE from 'three';
import type { JsonValue, Made, ValueSpec } from 'arc-director';
import { Component, lathe, mergeParts, solidMesh, type Cover, type ProfilePoint } from '@arc-director/kindling';
import { BoxCollider } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { fallSheetMat, natureReady, ripplePool } from '../../render/nature';
import { toon } from '../../render/toon';
import { sharedMesh, thingAt, type Sense, type Thing } from '../thing';

/** Its sizes, in meters: the basin's radius (how far out it is solid) and its rim's height; the two bowls' radii and their rims' heights. */
const FOUNTAIN = { basin: 2.4, rim: 0.75, lower: { r: 1.0, y: 1.45 }, upper: { r: 0.5, y: 2.15 } } as const;
/**
 * The round steps it stands on, bottom first: each one's radius and how high its top stands over the ground. They are
 * ground, low enough to step up, and the lowest stops short of the benches round it on the town's square, so a sitter's
 * feet rest on the cobbles.
 */
const STEPS = [{ r: 2.95, top: 0.12 }, { r: 2.7, top: 0.24 }] as const;
/** How high the water stands in the basin, and how far down in each bowl. */
const WATER = { basin: 0.62, inBowl: 0.06 } as const;

/** What a fountain's values may be set to: its water, on or off. */
const FOUNTAIN_FIELDS:{ readonly [name:string]:ValueSpec } = { running: { type: 'switch' } };

/** What its water is called among its mesh's parts: hidden while it is shut off. */
const WATER_PART = 'water';

/** A tiered fountain in a round basin, seen from anywhere: where people meet. Shut off ({@link isRunning} false), it stands dry. */
export class Fountain extends Component {
	public static override saved = ['isRunning'];
	public isRunning = true;
	/** Whether its mesh shows its water now. */
	private _shown:boolean | undefined;
	private _cover:Cover | undefined;

	/** Its steps are ground from its first moment in a world, and stay so while its chunk is parked, as the ground round it does. */
	public override awake():void {
		const terrain = this.gameObject.world?.terrain;
		if (!terrain) {
			return;
		}
		const { x, y, z } = this.gameObject.transform.position;
		const out = STEPS[0].r;
		this._cover = {
			bounds: { minX: x - out, maxX: x + out, minZ: z - out, maxZ: z + out },
			sample: (px, pz) => {
				const r = Math.hypot(px - x, pz - z);
				// The innermost step under the point is its top: physics asks every frame, so a loop.
				for (let i = STEPS.length - 1; i >= 0; i--) {
					if (r <= STEPS[i]!.r) {
						return y + STEPS[i]!.top;
					}
				}
				return undefined;
			},
		};
		terrain.addCover(this._cover);
	}

	public override onDestroy():void {
		if (this._cover) {
			this.gameObject.world?.terrain.removeCover(this._cover);
		}
	}

	/** Its values, as watches read them (`Fountain.running`): whether its water runs. */
	public getFields():{ running:boolean } {
		return { running: this.isRunning };
	}

	/** What its values may be set to: its water, on or off. */
	public getFieldSpecs():{ readonly [name:string]:ValueSpec } {
		return FOUNTAIN_FIELDS;
	}

	/** Its water turned on or off (`running`, read as a switch already); its undo turns it back. */
	public setField(name:string, value:JsonValue):Made {
		if (name !== 'running' || typeof value !== 'boolean') {
			return { ok: false, reason: `${name} is not the fountain's` };
		}
		const was = this.isRunning;
		this.isRunning = value;
		return { ok: true, undo: () => {
			this.isRunning = was;
		} };
	}

	public sense():Sense {
		return {
			kind: 'Fountain',
			tags: ['fountain', 'landmark'],
			movable: false,
			always: true,
			...this.isRunning ? {} : { note: 'dry' },
			examine: (name) => (this.isRunning ? `${name} is a stone fountain, its water falling from two bowls into a wide round basin.` : `${name} is a stone fountain, shut off: its bowls and basin stand dry.`),
		};
	}

	public override lateUpdate():void {
		const mesh = this.gameObject.getComponent(DemoMeshRenderer)?.mesh;
		if (!mesh || this._shown === this.isRunning) {
			return;
		}
		mesh.traverse((part) => {
			if (part.name === WATER_PART) {
				part.visible = this.isRunning;
			}
		});
		this._shown = this.isRunning;
	}
}

/** A closed solid of revolution: `profile` (bottom to top) capped on its axis at both ends. */
function turned(profile:ProfilePoint[], segments = 28):THREE.BufferGeometry {
	return lathe([{ r: 0, y: profile[0]!.y }, ...profile, { r: 0, y: profile.at(-1)!.y }], segments);
}

/** A bowl `r` wide whose rim stands at `y`: a foot, a flared bowl, a rolled lip, and its hollow. */
function bowl(r:number, y:number):THREE.BufferGeometry {
	return turned([
		{ r: r * 0.22, y: y - 0.32 },
		{ r: r * 0.55, y: y - 0.22 },
		{ r: r * 0.92, y: y - 0.08 },
		{ r: r + 0.04, y: y - 0.02 },
		{ r: r + 0.02, y: y + 0.03 },
		{ r: r - 0.05, y: y + 0.02 },
		{ r: r * 0.6, y: y - 0.1 },
	]);
}

/** A thin round sheet of falling water from radius `r0` at `y0` down and out to `r1` at `y1`, its picture running top to bottom. */
function curtain(r0:number, y0:number, r1:number, y1:number):THREE.BufferGeometry {
	const geo = new THREE.CylinderGeometry(r0, r1, y0 - y1, 28, 1, true);
	geo.translate(0, (y0 + y1) / 2, 0);
	return geo;
}

/**
 * The fountain, its middle at the origin: two round steps, the basin's wall and its water, a pedestal holding the lower
 * bowl, a stem holding the upper one, a finial, and water falling from each bowl's lip into what is below it.
 */
function createFountainMesh():THREE.Group {
	const g = new THREE.Group();
	const stone = toon(0xb3a891, { pattern: 'stone', patternScale: 0.2, patternInk: 0.45 });
	const water = toon(0x5f97c4, { rim: 0.45, emissive: 0x1d4a6e, emissiveIntensity: 0.25 });
	const { basin, rim, lower, upper } = FOUNTAIN;
	g.add(solidMesh(mergeParts([
		...STEPS.map((step, i) => ({ geo: turned([{ r: step.r, y: STEPS[i - 1]?.top ?? 0 }, { r: step.r, y: step.top }], 48) })),
		// The basin's wall, its rim rounded over, hollow down to its floor.
		{ geo: turned([{ r: basin, y: STEPS.at(-1)!.top }, { r: basin, y: rim - 0.06 }, { r: basin - 0.06, y: rim }, { r: basin - 0.2, y: rim - 0.04 }, { r: basin - 0.22, y: 0.3 }], 40) },
		{ geo: turned([{ r: 0.42, y: 0.28 }, { r: 0.3, y: 0.45 }, { r: 0.22, y: 0.8 }, { r: 0.26, y: lower.y - 0.4 }, { r: 0.2, y: lower.y - 0.3 }]) },
		{ geo: bowl(lower.r, lower.y) },
		{ geo: turned([{ r: 0.14, y: lower.y - 0.1 }, { r: 0.1, y: lower.y + 0.3 }, { r: 0.13, y: upper.y - 0.35 }, { r: 0.1, y: upper.y - 0.3 }]) },
		{ geo: bowl(upper.r, upper.y) },
		{ geo: turned([{ r: 0.08, y: upper.y - 0.1 }, { r: 0.1, y: upper.y + 0.12 }, { r: 0.04, y: upper.y + 0.22 }, { r: 0.07, y: upper.y + 0.3 }, { r: 0.01, y: upper.y + 0.38 }]) },
	]), stone));
	const bowls = [
		{ r: lower.r - 0.06, y: lower.y - WATER.inBowl },
		{ r: upper.r - 0.06, y: upper.y - WATER.inBowl },
	];
	// All its water in one part, which shutting it off hides.
	const flow = Object.assign(new THREE.Group(), { name: WATER_PART });
	flow.add(solidMesh(mergeParts(bowls.map((pool) => ({ geo: new THREE.CircleGeometry(pool.r, 32).rotateX(-Math.PI / 2), y: pool.y }))), water, false));
	// The basin apart, ringing out from the middle where the water falls to its rim.
	const basinWater = water.clone();
	ripplePool(basinWater);
	flow.add(solidMesh(new THREE.CircleGeometry(basin - 0.2, 48).rotateX(-Math.PI / 2).translate(0, WATER.basin, 0), basinWater, false));
	// Apart, as the falling water's picture runs down each by its own UVs.
	for (const sheet of [curtain(upper.r + 0.03, upper.y, upper.r + 0.12, lower.y - WATER.inBowl), curtain(lower.r + 0.05, lower.y, lower.r + 0.2, WATER.basin)]) {
		flow.add(solidMesh(sheet, fallSheetMat(), false));
	}
	g.add(flow);
	return g;
}

/** The fountain in the middle of its cell, solid out to its basin's wall. */
export const fountain:Thing = {
	defs: ['fountain'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = thingAt(chunk, ent, `fountain_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Fountain');
		go.addComponent(DemoMeshRenderer, { meshID: 'fountain' });
		go.addComponent(BoxCollider, { shape: 'cylinder', size: { x: FOUNTAIN.basin * 2, y: FOUNTAIN.rim, z: FOUNTAIN.basin * 2 } });
		go.addComponent(Fountain);
		world.add(go);
	}),
	meshes: { fountain: sharedMesh(createFountainMesh, natureReady) },
};
