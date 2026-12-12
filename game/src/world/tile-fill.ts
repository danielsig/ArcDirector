/** Shared tile colors for the player minimap and NPC `see_map` snapshots, and what an SVG map calls each. */

/** How a tile shows on a map, the first row that fits it: its color, and the word an SVG map names its land by. */
const TILE_LOOKS:readonly { kind:string; color:number; fits:(def:string, blocked:boolean, height:number)=>boolean }[] = [
	{ kind: 'water', color: 0x3a6a8a, fits: (def) => def === 'water' || def === 'cliff_water' },
	{ kind: 'blocked', color: 0x000000, fits: (def, blocked) => blocked },
	{ kind: 'stairs', color: 0x8a7a5c, fits: (def) => def === 'stairs' },
	{ kind: 'raised', color: 0x6e5a44, fits: (def, blocked, height) => height > 0 },
	{ kind: 'sand', color: 0xd8bd8a, fits: (def) => def === 'sand' },
	{ kind: 'grass', color: 0x3d6e34, fits: (def) => def === 'grass' },
	{ kind: 'ground', color: 0xc4a574, fits: () => true },
];

/** What each tile color is, in a word, as `see_map` names the land it traces. */
export const TILE_KINDS:{ readonly [color:number]:string } = Object.fromEntries(TILE_LOOKS.map(({ color, kind }) => [color, kind]));

export function tileFill(def:string, blocked:boolean, height:number):number {
	return TILE_LOOKS.find((look) => look.fits(def, blocked, height))!.color;
}
