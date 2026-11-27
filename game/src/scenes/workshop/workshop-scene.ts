import { workshopTheme } from '../../audio/songs';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { GLEN_LOOK } from '../../render/look';
import type { Scene } from '../scene';
import { WORKSHOP_CHUNKS } from './workshop-map';

/** What the workshop's gamemaster may put down besides the kit's things. */
const ITEMS = ['apple', 'loaf', 'candle', 'jug', 'brass_key'];

export const WORKSHOP:Scene = {
	id: 'workshop',
	title: 'Workshop',
	blurb: 'An empty meadow and a gamemaster who builds what you ask for.',
	look: GLEN_LOOK,
	music: workshopTheme(),
	knowledge: [],
	minimapFollow: true,
	chunks: WORKSHOP_CHUNKS,
	characters: [],
	// A camera with no body: the player only looks and asks.
	player: { mode: 'camera' },
	ambient: 'A quiet meadow ringed by woods.',
	// It thinks when the player speaks to it, or when what it did failed (to fix it, or say why); not at the start, nor after
	// a change that worked: unasked, it built things, and after each line it said it asked again.
	hooks: { mayThink: (host, id, reason) => reason === 'major' || (reason === 'arc' && host.arc?.gamemaster(id)?.lastResult?.status === 'failed') },
	brief: `A blank slate. Say what you want built (Enter opens the box): the gamemaster hears it from anywhere and puts things down with spawn, move, copy and remove, by names, never numbers. It starts nothing unasked.`,
	direct: (host, director) => director
		.withVerbs((v) => v.addStockGamemaster())
		// The player speaks and walks; the gamemaster has its own kit.
		.withDefaultKit({ verbs: ['say', 'go_to', 'wait'] })
		.withWorldbuilding(new DemoWorldbuilding(host, ITEMS))
		// It knows the player's voice, so a request reads as the Player's.
		// It thinks when spoken to, never on the timer: idle, it narrated and waited on nothing.
		.addGamemaster('Gamemaster', { knows: { Player: true }, vantage: 'Player', mind: { rethinkingThreshold: 0, skipStrategic: true }, identity: { role: 'Gamemaster of the workshop: you build what the player asks for, and have no body' } }),
};
