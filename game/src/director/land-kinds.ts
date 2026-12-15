import { Border, type LandKind, type LandSurveyOptions } from 'arc-director';
import { tileOf } from '../world/decode-glyph-chunk';
import type { Tile } from '../world/demo-chunk';
import { BEYOND } from '../world/GlyphTerrain';
import { GRASS_Y } from '../world/terrain-kinds';

/** The stone paving of a town's streets and of the roads between zones. */
export const PAVING = tileOf({ def: 'floor', height: 0 });

const SAND = tileOf({ def: 'sand', height: 0 });

/**
 * Meadow off the ground line, as land is drawn there: the `cliff` landform, open to walk on, its grass at its own height
 * with rock faces down to lower land. The lawn is drawn on the ground line only.
 */
export const CLIFFTOP:Tile = { ...tileOf({ def: 'cliff', height: 0, blocked: false }), deck: GRASS_Y };

/** A land kind as the game draws it: its `ground`, and a grid's streets as `streetTile` (paving when it has none). */
export type DemoLandKind = LandKind & { ground:Tile; streetTile?:Tile };

/** The land a gamemaster may lay out (`zone`), and how the game draws each kind. */
export const LAND_KINDS:{ readonly [kind:string]:DemoLandKind } = {
	town: { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8], repels: { building: 2 }, help: 'streets and lots in a grid, for houses and shops', needs: ['flat'], fill: ['Cottage'], square: 'Well', ground: BEYOND.meadow },
	farm: { layout: 'grid', street: 1, block: [2, 2], lot: [16, 12], help: 'fields in a grid', needs: ['flat'], ground: BEYOND.meadow, streetTile: SAND },
	forest: { roughness: 3, help: 'trees', ground: BEYOND.forest },
	estate: { layout: 'grid', street: 2, block: [2, 2], lot: [12, 12], help: 'a grid of large lots, for a manor house and its gardens', needs: ['flat'], fill: ['Cottage'], ground: BEYOND.meadow },
	harbor: { help: 'a sandy shore for boats', needs: ['coast'], ground: SAND },
	meadow: { help: 'open grass', ground: BEYOND.meadow },
	hill: { roughness: 2, elevation: 2, rise: 'peak', help: 'a grassy hill rising toward its middle', ground: BEYOND.meadow },
	lake: { roughness: 2, help: 'still water', ground: BEYOND.water },
};

/** Tiles across a road or a river of the land plan. */
export const LINE_WIDTH = 3;

/** The land plan of a scene whose gamemaster lays out land. */
export const DEMO_LAND:LandSurveyOptions = { kinds: LAND_KINDS, borders: ['wall', 'fence', Border.Cliff], factWords: { coast: 'the coast' }, lineWidth: LINE_WIDTH };
