import { STOCK_HOLDER_VERBS, type LandSurveyOptions, type Recipe } from 'arc-director';
import { workshopTheme } from '../../audio/songs';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { DEMO_LAND } from '../../director/land-kinds';
import { addHomeVerbs, BODY_VERBS, GAME_VERBS, restVerbs } from '../../director/game-verbs';
import { GLEN_LOOK } from '../../render/look';
import type { Scene } from '../scene';
import { CAMP_BUILD } from './camp-build';
import { CAMP_CHUNKS } from './camp-map';

/** The land plan here: sites 16 paces apart, so a road between the meadow and the shelf keeps to the map. */
export const CAMP_LAND:LandSurveyOptions = { ...DEMO_LAND, spacing: 16 };

/** What the camp makes: iron smelted from ore, and a sword forged from iron; `use(IronOre, target=Smelter)` smelts too. */
const CAMP_RECIPES:{ readonly [item:string]:Recipe } = {
	Iron: { from: { IronOre: 2 }, at: 'smelter', seconds: 4 },
	IronSword: { from: { Iron: 2 }, at: 'anvil', seconds: 6 },
};

/** What its gamemaster can put down besides the kit's things: what a camp gathers, and the tools to gather it. */
const GATHERING_ITEMS = ['wood', 'clay', 'iron_ore', 'iron', 'axe', 'pickaxe', 'shovel'];

export const CAMP:Scene = {
	id: 'camp',
	title: 'Mining Camp',
	blurb: 'A camp on a cliff\'s shelf, a road up from the meadow below.',
	look: GLEN_LOOK,
	music: workshopTheme(),
	knowledge: [],
	chunks: CAMP_CHUNKS,
	characters: [],
	rooms: [
		{ name: 'Shelf', from: [1, 1], to: [30, 27] },
		{ name: 'Meadow', from: [1, 28], to: [30, 46] },
	],
	// Looking north from the meadow, up at the cliff.
	camera: { yaw: 0 },
	agentChat: 'Gamemaster',
	build: CAMP_BUILD,
	ambient: 'Wind off the mountain, over a camp on a cliff\'s shelf.',
	brief: `A mining camp on a cliff's shelf under the mountain, with a road up from the meadow. Say what you want built (Enter opens the box): the gamemaster hears it from anywhere and builds with spawn, move, copy and remove, and lays out land with zone, road and river.`,
	direct: (host, director) => {
		const craft = new DemoWorldbuilding(host, GATHERING_ITEMS);
		return director
			.withRPG({ ...BODY_VERBS, ...restVerbs(host) })
			.withVerbs((v) => addHomeVerbs(v, host).addStockGamemaster())
			.withDefaultKit({ verbs: [...GAME_VERBS, ...STOCK_HOLDER_VERBS, 'sit', 'sleep', 'make'] })
			.withRecipes(CAMP_RECIPES)
			.withWorldbuilding(craft, { land: CAMP_LAND })
			.withReachability()
			.withDials((d) => craft.addDials(d))
			.withItemBehaviors({}, craft)
			// What its gamemaster sees, the things it has most reason to look at first: the camp grows, its prompt does not.
			.withSight({ limit: 24 })
			// It thinks when spoken to, never on the timer, at the start or after what went well.
			.addGamemaster('Gamemaster', { knows: { Player: true }, vantage: 'Player', mind: { rethinkingThreshold: 0, retrospectThreshold: 0, skipStart: true, skipStrategic: true }, identity: { role: 'Gamemaster of the mining camp: you build what the player asks for, and have no body' } })
			// Judges besides the default Guard: whether what was asked is built, then a look over the whole camp once it is.
			.addVerifier()
			.addReviewer({ constraints: ['every house someone lives in has a road to it', 'nothing built blocks the way down from the shelf'] });
	},
};
