import type { Component, GameObject } from '@arc-director/kindling';
import type { Landmark, MapDrawing, MapView } from 'arc-director';
import { HumanBody, idOf } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { CELL_SIZE } from '../world/constants';
import { TILE_KINDS, tileFill } from '../world/tile-fill';
import { markSymbol } from './map-marks';
import { Bridge, BridgeLever } from '../kit/bridge/bridge';
import { Chest } from '../kit/chests/chest';
import { Door } from '../kit/door/door';

/** The least zoom that shows doors, chests and the like. */
const DETAIL_ZOOM = 0.45;

const LANDMARKS:{ [symbol:string]:string } = {
	'🏠': 'Cottage',
	'🚪': 'CottageDoor',
	'🔥': 'CottageHearth',
	'🎚️': 'BridgeLever',
	'🌉': 'Bridge',
	'⚙️': 'BridgeCrank',
	'🍄': 'FireMushroom',
	'🌙': 'MoonMushroom',
	'⛩️': 'EastGate',
	'🏯': 'WestGate',
	'🕸️': 'Cobweb',
	'🗿': 'RiddleStone',
	'🔒': 'SealedDoor',
	'⚱️': 'OssuaryChest',
	'🔐': 'CryptGate',
	'🏛️': 'HoardGate',
	'💰': 'HoardChest',
	'🧍': 'Player',
};

/** How long the land's longest side is: how far a map must show from one edge for the whole of it. */
export function landSize(world:DemoWorld):number {
	const land = world.terrain.bounds();
	return land ? Math.max(land.maxX - land.minX, land.maxZ - land.minZ) : CELL_SIZE;
}

/** What the tiles in `view` look like, and what stands there that `who` may see; nothing about a player it may not. */
export function drawMap(world:DemoWorld, who:string, { from, to, zoom, at }:MapView):MapDrawing | undefined {
	const target = at === undefined ? undefined : world.findNamed(at);
	if (target?.getComponent(HumanBody) && !world.npcCanSee(target)) {
		return undefined;
	}
	const [columns, rows] = [0, 1].map((i) => Math.max(1, Math.round((to[i] - from[i]) / CELL_SIZE)));
	const colors = Array.from(Array(rows).keys(), (row) => Array.from(Array(columns).keys(), (column) => {
		const tile = world.terrain.tileAtWorld(from[0] + (column + 0.5) * CELL_SIZE, from[1] + (row + 0.5) * CELL_SIZE);
		return tile ? tileFill(tile.def, tile.blocked, tile.height) : undefined;
	}));
	return { colors, landmarks: landmarksFor(world, who, zoom >= DETAIL_ZOOM), kinds: TILE_KINDS };
}

function landmarksFor(world:DemoWorld, who:string, detail:boolean):Landmark[] {
	const out = new Map<string, Landmark>();
	const add = (go:GameObject, id:string, symbol = symbolFor(id)):void => {
		if (id && !out.has(id)) {
			out.set(id, { id, symbol });
		}
	};
	world.forEachComponent(HumanBody, (body, go) => {
		if (go.id !== who && world.npcCanSee(go)) {
			add(go, markName(go));
		}
	});
	for (const [symbol, name] of Object.entries(LANDMARKS)) {
		const go = world.findNamed(name);
		if (go && (!go.getComponent(HumanBody) || world.npcCanSee(go))) {
			add(go, name, symbol);
		}
	}
	if (detail) {
		for (const kind of [Door, Chest, Bridge, BridgeLever]) {
			world.forEachComponent<Component>(kind, (c, go) => add(go, markName(go)));
		}
	}
	return [...out.values()];
}

function symbolFor(label:string):string {
	for (const [symbol, name] of Object.entries(LANDMARKS)) {
		if (name === label) {
			return symbol;
		}
	}
	return markSymbol(label);
}

function markName(go:GameObject):string {
	return idOf(go) || go.name;
}
