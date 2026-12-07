import type { LandSurveyOptions } from 'arc-director';
import { workshopTheme } from '../../audio/songs';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { DEMO_LAND } from '../../director/land-kinds';
import { addHomeVerbs, BODY_VERBS, GAME_VERBS, REST_VERBS } from '../../director/game-verbs';
import { GLEN_LOOK } from '../../render/look';
import type { Scene } from '../scene';
import { CAMP_BUILD } from './camp-build';
import { CAMP_CHUNKS } from './camp-map';

/** The land plan here: sites 16 paces apart, so a road between the meadow and the shelf keeps to the map. */
export const CAMP_LAND:LandSurveyOptions = { ...DEMO_LAND, spacing: 16 };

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
	direct: (host, director) => director
		.withRPG({ ...BODY_VERBS, ...REST_VERBS })
		.withVerbs((v) => addHomeVerbs(v).addStockGamemaster())
		.withDefaultKit({ verbs: [...GAME_VERBS, 'sit', 'sleep'] })
		.withWorldbuilding(new DemoWorldbuilding(host), { land: CAMP_LAND })
		// It thinks when spoken to, never on the timer, at the start or after what went well.
		.addGamemaster('Gamemaster', { knows: { Player: true }, vantage: 'Player', mind: { rethinkingThreshold: 0, retrospectThreshold: 0, skipStart: true, skipStrategic: true }, identity: { role: 'Gamemaster of the mining camp: you build what the player asks for, and have no body' } }),
};
