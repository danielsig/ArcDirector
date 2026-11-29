import type { ThinkReason } from 'arc-director';
import { workshopTheme } from '../../audio/songs';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { addHomeVerbs, BODY_VERBS, REST_VERBS } from '../../director/game-verbs';
import type { GameHost } from '../../director/adapter';
import { LM_STUDIO_ROOT } from '../../director/lm-studio-root';
import { GLEN_LOOK } from '../../render/look';
import type { Scene } from '../scene';
import { WORKSHOP_CHUNKS } from './workshop-map';
import { WORKSHOP_SKILLS } from './workshop-skills';
import { tellBuilds } from './workshop-status';
import { WORKSHOP_TEMPLATES } from './workshop-templates';

/** What the workshop's gamemaster may put down besides the kit's things. */
const ITEMS = ['apple', 'loaf', 'candle', 'jug', 'brass_key'];

/** Thinks a request's failures may wake the gamemaster for: past them, a failure waits for the player to speak again. */
const RETRIES = 2;

/** Per game, how many times each gamemaster was woken by a failure since it was last spoken to. */
const retried = new WeakMap<GameHost, Map<string, number>>();

/**
 * The gamemaster thinks when the player speaks to it, or when what it did failed (to fix it, or say why), at most
 * {@link RETRIES} times a request: woken by each failure it built a house again and again. Not at the start, nor after a
 * change that worked. The people it makes think as any do.
 */
function mayThink(host:GameHost, id:string, reason:ThinkReason):boolean {
	if (!host.arc?.gamemaster(id)) {
		return true;
	}
	const counts = retried.get(host) ?? new Map<string, number>();
	retried.set(host, counts);
	if (reason === 'major') {
		counts.set(id, 0);
		return true;
	}
	// Its mind's result, which keeps the reply's first failure: a spawn refused before `; say(…)` woke no one.
	const gamemaster = host.arc.gamemaster(id);
	if (reason !== 'arc' || (gamemaster?.mind?.lastResult ?? gamemaster?.lastResult)?.status !== 'failed') {
		return false;
	}
	counts.set(id, (counts.get(id) ?? 0) + 1);
	return counts.get(id)! <= RETRIES;
}

export const WORKSHOP:Scene = {
	id: 'workshop',
	title: 'Workshop',
	blurb: 'An empty meadow and a gamemaster who builds what you ask for.',
	look: GLEN_LOOK,
	music: workshopTheme(),
	knowledge: [],
	minimapFollow: true,
	agentChat: 'Gamemaster',
	chunks: WORKSHOP_CHUNKS,
	characters: [],
	// The open ground inside the woods, by the name the scene's own words give it: asked to build there, a 12B model wrote
	// in=Meadow again and again, of a place that had no name.
	rooms: [{ name: 'Meadow', from: [1, 1], to: [14, 14] }],
	// A camera with no body, until the player wants one (V).
	player: { mode: 'camera' },
	// Looking north over the meadow, from its middle.
	camera: { yaw: 0 },
	ambient: 'A quiet meadow ringed by woods.',
	// What it made and what was refused shows in the chat from the journal, whatever it says it did.
	hooks: { mayThink, tick: tellBuilds },
	brief: `A blank slate. Say what you want built (Enter opens the box): the gamemaster hears it from anywhere and puts things down with spawn, move, copy and remove, by names, never numbers. It starts nothing unasked.`,
	direct: (host, director) => director
		// What the player can do with what is built (`playerKit`).
		.withRPG({ ...BODY_VERBS, ...REST_VERBS })
		.withVerbs((v) => addHomeVerbs(v).addStockGamemaster())
		// What the people made here can do; the gamemaster has its own kit, and so has the player.
		.withDefaultKit({ verbs: ['say', 'go_to', 'wait', 'emote', 'sit', 'sleep'] })
		.withWorldbuilding(new DemoWorldbuilding(host, ITEMS, WORKSHOP_TEMPLATES))
		// How to build what is asked for: a castle, a village, a person.
		// A request that names no skill by its words picks one by meaning, with a small embedding model of its own (this
		// scene's alone: it would change every mind's memory). The cutoff is the one this model scored best at on 78 requests.
		.addLMStudio({ name: 'embedder', baseURL: `${LM_STUDIO_ROOT}/v1`, models: { embed: { id: 'text-embedding-embeddinggemma-300m', embedding: true } } })
		.withSkills((s) => Object.entries(WORKSHOP_SKILLS).reduce((skills, [name, skill]) => skills.add(name, skill), s).withMeaning({ cutoff: 0.38 }))
		// It knows the player's voice, so a request reads as the Player's.
		// It thinks when spoken to, never on the timer: idle, it narrated and waited on nothing.
		.addGamemaster('Gamemaster', { knows: { Player: true }, vantage: 'Player', mind: { rethinkingThreshold: 0, skipStrategic: true }, identity: { role: 'Gamemaster of the workshop: you build what the player asks for, and have no body' } }),
};
