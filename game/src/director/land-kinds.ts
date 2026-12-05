import type { LandKind, LandSurveyOptions } from 'arc-director';
import { tileOf } from '../world/decode-glyph-chunk';
import type { Tile } from '../world/demo-chunk';
import { BEYOND } from '../world/GlyphTerrain';

/** The stone paving of a town's streets and of the roads between zones. */
export const PAVING = tileOf({ def: 'floor', height: 0 });

const SAND = tileOf({ def: 'sand', height: 0 });

/** A land kind as the game draws it: its `ground`, and a grid's streets as `streetTile` (paving when it has none). */
export type DemoLandKind = LandKind & { ground:Tile; streetTile?:Tile };

/** The land a gamemaster may lay out (`zone`), and how the game draws each kind. */
export const LAND_KINDS:Readonly<Record<string, DemoLandKind>> = {
	town: { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8], help: 'streets and lots in a grid, for houses and shops', needs: ['flat'], ground: BEYOND.meadow },
	farm: { layout: 'grid', street: 1, block: [2, 2], lot: [16, 12], help: 'fields in a grid', needs: ['flat'], ground: BEYOND.meadow, streetTile: SAND },
	forest: { roughness: 3, help: 'trees', ground: BEYOND.forest },
	estate: { layout: 'grid', street: 2, block: [2, 2], lot: [12, 12], help: 'a grid of large lots, for a manor house and its gardens', needs: ['flat'], ground: BEYOND.meadow },
	keep: { help: 'stone-paved ground for a stronghold', ground: PAVING },
	harbor: { help: 'a sandy shore for boats', needs: ['coast'], ground: SAND },
	meadow: { help: 'open grass', ground: BEYOND.meadow },
	lake: { roughness: 2, help: 'still water', ground: BEYOND.water },
};

/** The land plan of a scene whose gamemaster lays out land. */
export const DEMO_LAND:LandSurveyOptions = { kinds: LAND_KINDS, factWords: { coast: 'the coast' } };
