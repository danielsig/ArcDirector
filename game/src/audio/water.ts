import { boundsOf, distanceGain, distanceXZ, gridKey, type Bounds, type SfxPatch, type TileCoord, type XZ } from '@arc-director/kindling';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import type { DemoWorld } from '../engine/demo-world';
import type { GlyphTerrain } from '../world/GlyphTerrain';
import { SFX } from './sfx';
import { TERRAIN } from '../world/terrain-kinds';
import { waterVoice, type WaterVoice } from './water-voice';

/** What falling water sounds from, by mesh: how far off it is heard, and how loud. */
const FALLS:{ readonly [meshID:string]:{ hear:number; gain:number } | undefined } = {
	waterfall: { hear: 12, gain: 1 },
	fountain: { hear: 9, gain: 0.55 },
};
/** Meters round falling water where the water under it is not heard apart: the falls drown it. */
const FALLS_CLEAR = 2.2;
/** How far from any shore the listener is out at sea, where the waves break on no shore it can hear. */
const OPEN_SEA = 6;

/** How one voice of water is heard: its patch, how high it sounds, how far off and how soon it fades, and whether only a shore sounds it. */
interface VoiceHearing {
	patch:SfxPatch;
	y:number;
	hear:number;
	falloff:number;
	isShoreOnly:boolean;
}

/** Each voice of water, by the loop it plays as. Waves break on the shore, so only a shore sounds them. */
const VOICES:{ readonly [voice in keyof WaterVoice]:VoiceHearing } = {
	ripple: { patch: SFX.ripple, y: 0.1, hear: 8, falloff: 0.4, isShoreOnly: false },
	rush: { patch: SFX.river, y: 0.25, hear: 7, falloff: 0.4, isShoreOnly: false },
	waves: { patch: SFX.surf, y: 0.2, hear: 14, falloff: 0.3, isShoreOnly: true },
};
const VOICE_NAMES = Object.keys(VOICES) as (keyof WaterVoice)[];
/** The farthest any voice of water is heard. */
const MOST_HEARD = Math.max(...VOICE_NAMES.map((name) => VOICES[name].hear));

/** A tile of water as it sounds: its middle, how loud each voice of it is, and whether land lies beside it. */
interface WaterCell extends XZ {
	voice:WaterVoice;
	isShore:boolean;
}

/** The water of a scene as it sounds, as of terrain revision `revision`: each body's cells with the box round them, and every cell by its tile. */
interface Waters {
	revision:number;
	bodies:{ bounds:Bounds; cells:WaterCell[] }[];
	byTile:Map<number, WaterCell>;
}

const MEASURED = new WeakMap<GlyphTerrain, Waters>();

/** The water of `terrain` as it sounds, measured again only once a tile has changed. */
function watersOf(terrain:GlyphTerrain):Waters {
	const revision = terrain.revision();
	const had = MEASURED.get(terrain);
	if (had?.revision === revision) {
		return had;
	}
	const waters = measureWaters(terrain, revision);
	MEASURED.set(terrain, waters);
	return waters;
}

/**
 * Each body of water on the map and how it sounds. Still water and flowing water are bodies apart (a pond a river feeds
 * is a pond, and the river a river), each as large as its tiles, or without end where it runs on past the map's edge.
 * Each tile sounds by its body's size and its own current.
 */
function measureWaters(terrain:GlyphTerrain, revision:number):Waters {
	/** Every tile of water by its key, with its current. */
	const water = new Map<number, { at:TileCoord; flow:number }>();
	for (const chunk of terrain.chunks) {
		chunk.forEachTile((tile, lx, lz) => {
			if (TERRAIN[tile.def].water) {
				const at = chunk.tileCoord(lx, lz);
				water.set(gridKey(at.tx, at.tz), { at, flow: tile.flow ? Math.hypot(tile.flow.x, tile.flow.z) : 0 });
			}
		});
	}
	/** Past the map's edge the land goes on as the edge does: water where it is water. */
	const isWaterBeyond = (at:TileCoord):boolean => {
		if (terrain.tileAt(at)) {
			return false;
		}
		const { x, z } = terrain.tileCenter(at);
		const tile = terrain.tileNear(x, z);
		return !!tile && !!TERRAIN[tile.def].water;
	};
	const neighbors = ({ tx, tz }:TileCoord):TileCoord[] => [{ tx: tx + 1, tz }, { tx: tx - 1, tz }, { tx, tz: tz + 1 }, { tx, tz: tz - 1 }];
	const waters:Waters = { revision, bodies: [], byTile: new Map() };
	const seen = new Set<number>();
	for (const [key, first] of water) {
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		const isFlowing = first.flow > 0;
		const tiles:{ key:number; flow:number; at:TileCoord; isShore:boolean }[] = [];
		let isEndless = false;
		const queue = [{ key, ...first }];
		while (queue.length > 0) {
			const here = queue.pop()!;
			let isShore = false;
			for (const at of neighbors(here.at)) {
				const next = gridKey(at.tx, at.tz);
				const there = water.get(next);
				if (!there) {
					const isWater = isWaterBeyond(at);
					isEndless ||= isWater;
					isShore ||= !isWater;
				}
				else if (!seen.has(next) && there.flow > 0 === isFlowing) {
					seen.add(next);
					queue.push({ key: next, ...there });
				}
			}
			tiles.push({ ...here, isShore });
		}
		const size = isEndless ? Infinity : tiles.length;
		const cells = tiles.map(({ key: tile, at, flow, isShore }):WaterCell => {
			const cell = { ...terrain.tileCenter(at), voice: waterVoice(size, flow), isShore };
			waters.byTile.set(tile, cell);
			return cell;
		});
		waters.bodies.push({ cells, bounds: boundsOf(cells) });
	}
	return waters;
}

/** Keeps the water sounds in range of the listener looping: falls, and each voice of water from where it is heard loudest. */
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
	const waters = watersOf(world.terrain);
	const heard = hearWater(waters, px, pz, falls);
	const { tx, tz } = world.terrain.tileCoordAt(px, pz);
	const under = waters.byTile.get(gridKey(tx, tz));
	const isAtSea = !!under && heard.shoreAt > OPEN_SEA;
	for (const name of VOICE_NAMES) {
		const cell = heard.loudest[name];
		const { patch, y, hear, falloff } = VOICES[name];
		if (cell && !(isAtSea && name === 'waves')) {
			world.audio.playLoop(name, patch, { x: cell.x, y, z: cell.z, hear, falloff, gain: cell.voice[name] });
		}
		else {
			world.audio.stopLoop(name);
		}
	}
	if (isAtSea && under.voice.waves > 0) {
		world.audio.playLoop('sea', SFX.sea, { x: px, y: 0, z: pz, gain: under.voice.waves });
	}
	else {
		world.audio.stopLoop('sea');
	}
}

/**
 * Where the listener at `px`, `pz` hears each voice of water: from the cell that sounds it loudest there, falling water
 * drowning what is under it; and how far off the nearest shore is.
 */
function hearWater(waters:Waters, px:number, pz:number, falls:readonly XZ[]):{ loudest:{ [voice in keyof WaterVoice]?:WaterCell }; shoreAt:number } {
	const loudest:{ [voice in keyof WaterVoice]?:WaterCell } = {};
	const best = { ripple: 0, rush: 0, waves: 0 };
	let shoreAt = Infinity;
	for (const { bounds, cells } of waters.bodies) {
		const outside = Math.hypot(Math.max(bounds.minX - px, 0, px - bounds.maxX), Math.max(bounds.minZ - pz, 0, pz - bounds.maxZ));
		if (outside > MOST_HEARD) {
			continue;
		}
		for (const cell of cells) {
			const d = Math.hypot(cell.x - px, cell.z - pz);
			if (cell.isShore) {
				shoreAt = Math.min(shoreAt, d);
			}
			for (const name of VOICE_NAMES) {
				const { hear, falloff, isShoreOnly } = VOICES[name];
				const gain = cell.voice[name];
				if (gain <= 0 || d > hear || (isShoreOnly && !cell.isShore)) {
					continue;
				}
				const loud = gain * distanceGain(d, falloff);
				// Falls are looked for only round a cell louder than the loudest found so far.
				if (loud > best[name] && !falls.some((f) => distanceXZ(f, cell) < FALLS_CLEAR)) {
					best[name] = loud;
					loudest[name] = cell;
				}
			}
		}
	}
	return { loudest, shoreAt };
}
