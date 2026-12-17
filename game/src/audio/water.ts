import { distanceXZ, type XZ } from '@arc-director/kindling';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import type { DemoWorld } from '../engine/demo-world';
import { CELL_SIZE } from '../world/constants';
import { SFX } from './sfx';
import { TERRAIN } from '../world/terrain-kinds';

const RIVER_HEAR = 7;
/** What falling water sounds from, by mesh: how far off it is heard, and how loud. */
const FALLS:{ readonly [meshID:string]:{ hear:number; gain:number } | undefined } = {
	waterfall: { hear: 12, gain: 1 },
	fountain: { hear: 9, gain: 0.55 },
};
const FALLS_CLEAR = 2.2;
const SURF_HEAR = 14;
/** How far from any land the listener is out at sea, where the waves break on no shore it can hear. */
const OPEN_SEA = 6;
/** Cells each way round a shore looked at for how wide its water is. */
const SEA_LOOK = 5;
/** How many of the cells round a shore are water where it is the shore of a sea: a pond or a canal has fewer. */
const SEA_WATER = 50;
/** How much farther still water is heard as than flowing water, so a river wins over a pond beside it. */
const STILL_FARTHER = 0.85;

/** The water the listener hears most: the nearest of each kind of water within hearing. */
interface Heard {
	river?:XZ;
	shore?:XZ;
	isAtSea:boolean;
}

/** Keeps the water sounds in range of the listener looping: falls, a flowing river, waves on the nearest shore, the open sea. */
export function syncWaterAudio(world:DemoWorld, px:number, pz:number):void {
	const falls:{ x:number; z:number; id:string; hear:number; gain:number }[] = [];
	world.forEachComponent(DemoMeshRenderer, (mesh, go) => {
		const sound = FALLS[mesh.meshID];
		if (!sound) {
			return;
		}
		const p = go.transform.position;
		falls.push({ x: p.x, z: p.z, id: go.id, ...sound });
	});
	const live = new Set<string>();
	for (const fall of falls) {
		const id = `falls:${fall.id}`;
		live.add(id);
		world.audio.playLoop(id, SFX.falls, {
			x: fall.x,
			y: 1.7,
			z: fall.z,
			hear: fall.hear,
			gain: fall.gain,
			falloff: 0.32,
		});
	}
	for (const id of world.audio.loopIDs()) {
		if (id.startsWith('falls:') && !live.has(id)) {
			world.audio.stopLoop(id);
		}
	}
	const heard = hearWater(world, px, pz, falls);
	if (heard.river) {
		world.audio.playLoop('river', SFX.river, { x: heard.river.x, y: 0.25, z: heard.river.z, hear: RIVER_HEAR, falloff: 0.4 });
	}
	else {
		world.audio.stopLoop('river');
	}
	if (heard.shore && !heard.isAtSea) {
		world.audio.playLoop('surf', SFX.surf, { x: heard.shore.x, y: 0.2, z: heard.shore.z, hear: SURF_HEAR, falloff: 0.3 });
	}
	else {
		world.audio.stopLoop('surf');
	}
	if (heard.isAtSea) {
		world.audio.playLoop('sea', SFX.sea, { x: px, y: 0, z: pz });
	}
	else {
		world.audio.stopLoop('sea');
	}
}

/**
 * Where the listener at `px`, `pz` hears water: the nearest water that flows, or a little nearer still water too
 * narrow for waves (a pond, a canal); the nearest cell of a sea beside land (waves break there, on a beach or on
 * rocks); and whether it is over water with no land near.
 */
function hearWater(world:DemoWorld, px:number, pz:number, falls:readonly XZ[]):Heard {
	const terrain = world.terrain;
	const isWater = (x:number, z:number):boolean => {
		const tile = terrain.tileAtWorld(x, z);
		return !tile || !!TERRAIN[tile.def].water;
	};
	const isShore = (c:XZ):boolean => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => !isWater(c.x + dx! * CELL_SIZE, c.z + dz! * CELL_SIZE));
	const isSea = (c:XZ):boolean => {
		let water = 0;
		for (let dz = -SEA_LOOK; dz <= SEA_LOOK; dz++) {
			for (let dx = -SEA_LOOK; dx <= SEA_LOOK; dx++) {
				water += isWater(c.x + dx * CELL_SIZE, c.z + dz * CELL_SIZE) ? 1 : 0;
			}
		}
		return water >= SEA_WATER;
	};
	const heard:Heard = { isAtSea: false };
	let [riverAt, shoreAt, landAt] = [RIVER_HEAR, SURF_HEAR, Infinity];
	let isRiverStill = false;
	for (const chunk of terrain.chunks) {
		chunk.forEachTile((tile, lx, lz) => {
			const c = chunk.worldCellCenter(lx, lz);
			const d = Math.hypot(c.x - px, c.z - pz);
			if (!TERRAIN[tile.def].water) {
				landAt = Math.min(landAt, d);
				return;
			}
			const flow = tile.flow;
			const isStill = !flow || (flow.x === 0 && flow.z === 0);
			// What lies round a cell is looked at only for one nearer than the shore found so far.
			if (isStill && d < shoreAt && isShore(c) && isSea(c)) {
				shoreAt = d;
				heard.shore = c;
				return;
			}
			const heardAt = isStill ? d + STILL_FARTHER : d;
			if (heardAt < riverAt && !falls.some((f) => distanceXZ(f, c) < FALLS_CLEAR)) {
				riverAt = heardAt;
				heard.river = c;
				isRiverStill = isStill;
			}
		});
	}
	heard.isAtSea = isWater(px, pz) && landAt > OPEN_SEA;
	// Still water by a sea's shore is that sea: its waves are heard, not a pond's lapping.
	return isRiverStill && (heard.shore || heard.isAtSea) ? { ...heard, river: undefined } : heard;
}
