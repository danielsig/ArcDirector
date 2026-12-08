import type { ThoughtEvent, ThoughtReason } from 'arc-director';
import { workshopTheme } from '../../audio/songs';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { DEMO_LAND } from '../../director/land-kinds';
import { fightVerbs } from '../../director/fight-verbs';
import { addHomeVerbs, BODY_VERBS, GAME_VERBS, REST_VERBS } from '../../director/game-verbs';
import type { GameHost } from '../../director/adapter';
import { LM_STUDIO_ROOT } from '../../director/lm-studio-root';
import { NOTICE } from '../../director/perception';
import { WORKSHOP_LOOK } from '../../render/look';
import { SWORD_KEYS, type Scene } from '../scene';
import { WORKSHOP_CHUNKS } from './workshop-map';
import { WORKSHOP_SKILLS } from './workshop-skills';
import { questGoals, tellBuilds } from './workshop-status';
import { WORKSHOP_TEMPLATES } from './workshop-templates';

/** What the workshop's gamemaster may put down besides the kit's things. */
const ITEMS = ['apple', 'loaf', 'candle', 'jug', 'brass_key', 'iron_sword', 'short_bow', 'shaman_staff', 'healing_draught', 'mana_draught'];

/** Thoughts a request's failures may wake the gamemaster for: past them, a failure waits for the player to speak again. */
const RETRIES = 2;

/** Per game, how many thoughts each gamemaster began since it was last spoken to. */
const thoughts = new WeakMap<GameHost, Map<string, number>>();

/**
 * The gamemaster thinks when the player speaks to it, or when what it did failed (to fix it, or say why), at most
 * {@link RETRIES} times a request: woken by each failure, it could build a house again and again. Not at the start, nor after a
 * change that worked. The people it makes think as any do.
 */
function mayThink(host:GameHost, id:string, reason:ThoughtReason):boolean {
	if (!host.arc?.gamemaster(id)) {
		return true;
	}
	if (reason === 'major') {
		thoughts.get(host)?.set(id, 0);
		return true;
	}
	// Only an Arc that failed asks: it does not look back on one that went well (`retrospectThreshold`).
	return reason === 'arc' && (thoughts.get(host)?.get(id) ?? 0) <= RETRIES;
}

/** Counts the thoughts gamemasters begin, for {@link mayThink}: it may be asked many times of one. */
function countThought(host:GameHost, event:ThoughtEvent):void {
	if (event.kind === 'start') {
		const counts = thoughts.get(host) ?? new Map<string, number>();
		thoughts.set(host, counts.set(event.who, (counts.get(event.who) ?? 0) + 1));
	}
}

export const WORKSHOP:Scene = {
	id: 'workshop',
	title: 'Workshop',
	blurb: 'An empty meadow and a gamemaster who builds what you ask for.',
	look: WORKSHOP_LOOK,
	music: workshopTheme(),
	knowledge: [],
	minimapFollow: true,
	// Twice the land across, for what is built round the meadow.
	minimapSpan: 2,
	healthBars: true,
	keys: SWORD_KEYS,
	agentChat: 'Gamemaster',
	starters: [
		'Build me a cottage to the south, with a window in its east wall.',
		'Build me a castle!',
		'Make this an island: the sea on every side.',
		'Put 6 pillars in a circle around me.',
	],
	chunks: WORKSHOP_CHUNKS,
	characters: [],
	// The open ground inside the woods, by the name the scene's own words give it.
	rooms: [{ name: 'Meadow', from: [1, 1], to: [14, 14] }],
	// A camera with no body, until the player wants one (V).
	player: { mode: 'camera' },
	// Looking north over the meadow, from its middle; zooming out to twice the camera's own farthest, to see whole towns.
	camera: { yaw: 0, maxZoom: 48 },
	ambient: 'A quiet meadow.',
	// What it made and what was refused shows in the chat from the journal, whatever it says it did.
	hooks: { mayThink, tick: tellBuilds, goals: questGoals },
	brief: `A blank slate. Say what you want built (Enter opens the box): the gamemaster hears it from anywhere and puts things down with spawn, move, copy and remove, and lays out towns, farms and forests with zone, road and river, by names, never numbers. It starts nothing unasked.`,
	direct: (host, director) => {
		const craft = new DemoWorldbuilding(host, ITEMS, WORKSHOP_TEMPLATES);
		return director
			.onThought((event) => countThought(host, event))
			// What the player can do with what is built (`playerKit`).
			.withRPG({ ...BODY_VERBS, ...REST_VERBS, ...fightVerbs(host) })
			.withQuests()
			.withVerbs((v) => addHomeVerbs(v).addStockGamemaster())
			// What the people made here can do; the gamemaster has its own kit, and so has the player.
			.withDefaultKit({ verbs: [...GAME_VERBS, 'offer', 'take_quest', 'sit', 'sleep', 'attack', 'block', 'protect'] })
			// The land round the meadow, laid out by zones on landmarks: towns, farms, forests.
			.withWorldbuilding(craft, { land: DEMO_LAND })
			.withDials((d) => craft.addDials(d))
			// Its gamemaster sees the trees it builds and clears, as does whoever carries an axe.
			.withSight({ notice: { ...NOTICE, tree: [{ when: NOTICE.tree }, { when: (ctx) => !!director.gamemaster(ctx.character.id) }] } })
			.withItemBehaviors({}, craft)
			// How to build what is asked for: a castle, a village, a person.
			// A request that names no skill by its words picks one by meaning, with a small embedding model of its own (this
			// scene's alone: it would change every mind's memory). The cutoff suits this model.
			.addLMStudio({ name: 'embedder', baseURL: `${LM_STUDIO_ROOT}/v1`, models: { embed: { id: 'text-embedding-embeddinggemma-300m', embedding: true } } })
			.withSkills((s) => Object.entries(WORKSHOP_SKILLS).reduce((skills, [name, skill]) => skills.add(name, skill), s).withMeaning({ cutoff: 0.38 }))
			// It knows the player's voice, so a request reads as the Player's.
			// It thinks when spoken to, never on the timer, at the start or after what went well: idle, it would narrate and wait on nothing.
			.addGamemaster('Gamemaster', { knows: { Player: true }, vantage: 'Player', mind: { rethinkingThreshold: 0, retrospectThreshold: 0, skipStart: true, skipStrategic: true }, identity: { role: 'Gamemaster of the workshop: you build what the player asks for, and have no body' } });
	},
};
