import { TERRAIN, type TerrainDef } from './terrain-kinds';

/** Shared tile colors for the player minimap and NPC `see_map` snapshots, and what an SVG map calls each. */

/** How a tile shows on a map, the first row that fits it: its color, and the word an SVG map names its land by. */
const TILE_LOOKS:readonly { kind:string; color:number; fits:(def:string, blocked:boolean, height:number)=>boolean }[] = [
	{ kind: 'water', color: 0x3a6a8a, fits: (def) => def === 'water' || def === 'cliff_water' },
	{ kind: 'wall', color: 0x7a7a7a, fits: (def) => def === 'wall' || def === 'ruin_wall' },
	// A kind apart from stone walls, so a house built against a stone wall is not drawn as part of that wall.
	{ kind: 'fence', color: 0x8a6a44, fits: (def) => !!TERRAIN[def as TerrainDef]?.thin },
	{ kind: 'blocked', color: 0x000000, fits: (def, blocked) => blocked },
	{ kind: 'stairs', color: 0x8a7a5c, fits: (def) => def === 'stairs' },
	{ kind: 'raised', color: 0x6e5a44, fits: (def, blocked, height) => height > 0 },
	{ kind: 'sand', color: 0xd8bd8a, fits: (def) => def === 'sand' },
	{ kind: 'grass', color: 0x3d6e34, fits: (def) => def === 'grass' },
	{ kind: 'ground', color: 0xc4a574, fits: () => true },
];

/** The color of a house's own walls: one shade off a fence's color, so a map can tell the two apart. */
export const HOUSE_WALL_COLOR = 0x8a6a45;

/** The color of a deck laid over a tile no one could stand on (a bridge over water): timber, a shade off the roads it joins. */
export const BRIDGE_COLOR = 0xb0814f;

/** What each tile color is, in a word, as `see_map` names the land it traces. */
export const TILE_KINDS:{ readonly [color:number]:string } = { ...Object.fromEntries(TILE_LOOKS.map(({ color, kind }) => [color, kind])), [HOUSE_WALL_COLOR]: 'walls (of the house)' };

export function tileFill(def:string, blocked:boolean, height:number):number {
	return tileLook(def, blocked, height).color;
}

/** The word an SVG map names a tile's land by (`sand`). */
export function tileKind(def:string, blocked:boolean, height:number):string {
	return tileLook(def, blocked, height).kind;
}

function tileLook(def:string, blocked:boolean, height:number):(typeof TILE_LOOKS)[number] {
	return TILE_LOOKS.find((look) => look.fits(def, blocked, height))!;
}
