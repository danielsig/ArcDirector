import { STOCK_HOLDER_VERBS, ThoughtReason, type MadeItem, type SimCall, type SimMeasures } from 'arc-director';
import { OPEN_WORLD } from '../../audio/songs';
import { ArenaSim } from '../../director/ArenaSim';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { GamemasterBriefFeature } from '../../director/GamemasterBriefFeature';
import { DEMO_LAND } from '../../director/land-kinds';
import { fightVerbs } from '../../director/fight-verbs';
import { addHomeVerbs, BODY_VERBS, GAME_VERBS, restVerbs } from '../../director/game-verbs';
import type { GameHost } from '../../director/adapter';
import { LM_STUDIO_ROOT } from '../../director/server-roots';
import { playerDial } from '../../director/player-dial';
import { defOfType } from '../../items/instance';
import { LIFT_KINDS } from '../../kit/lift/lift';
import { WORKSHOP_DAY, WORKSHOP_LOOK } from '../../render/look';
import type { CameraLook } from '../../world/spawn';
import { SWORD_KEYS, type Scene } from '../scene';
import { MAP_EDGES } from './map-edges';
import { WORKSHOP_CHUNKS, WORKSHOP_SHOWCASE_CHUNKS } from './workshop-map';
import { WORKSHOP_SKILLS } from './workshop-skills';
import { questGoals, tellBuilds } from './workshop-status';
import { WORKSHOP_TEMPLATES } from './workshop-templates';

/** What the workshop's gamemaster may put down besides the kit's things. */
const ITEMS = ['apple', 'loaf', 'candle', 'jug', 'brass_key', 'iron_sword', 'short_bow', 'shaman_staff', 'healing_draught', 'mana_draught', 'axe'];

/** A weapon the gamemaster makes is tried first: Red wields it against Blue in the arena, three times. Its help line is no part of how it fights, so a weapon only worded anew is not tried again. */
function weaponTrial(made:MadeItem):SimCall | undefined {
	const { help, ...fights } = made.behavior;
	return defOfType(made.like ?? made.name)?.components.Weapon ? { template: 'arena', runs: 3, setup: { ...made, behavior: fights } } : undefined;
}

/** A fair weapon: Red wins with it sometimes, not every time. */
function isFair({ red_wins, runs }:SimMeasures):boolean {
	return red_wins > 0 && red_wins < runs;
}

/**
 * The gamemaster thinks when the player speaks to it, or when its Verifier says what is still to do, for as many rounds as
 * the Verifier allows, and once more when its reply to either did not read. Not at the start, nor after a change, failed
 * or not. The people it makes think as any do.
 */
function mayThink(host:GameHost, id:string, reason:ThoughtReason):boolean {
	return !host.arc?.gamemaster(id) || reason === ThoughtReason.Major;
}

/** Looking north over the sand, from its middle; zooming out to twice the camera's own farthest, to see whole towns. */
const CAMERA:CameraLook = { yaw: 0, maxZoom: 48 };

export const WORKSHOP:Scene = {
	id: 'workshop',
	title: 'Workshop',
	blurb: 'Open sand and a gamemaster who builds what you ask for.',
	look: WORKSHOP_LOOK,
	day: WORKSHOP_DAY,
	canSetHour: true,
	music: OPEN_WORLD,
	knowledge: [],
	minimapFollow: true,
	// Twice the land across, for what is built round the map.
	minimapSpan: 2,
	healthBars: true,
	keys: SWORD_KEYS,
	agentChat: 'Gamemaster',
	starters: [
		'Make a horn that calls down snow when used.',
		'Build me a castle!',
		'Make a seed pouch that grows a tree where it is used, three times only.',
		'Create an oasis.',
	],
	chunks: WORKSHOP_CHUNKS,
	characters: [],
	// On the menu, an oasis in the sand, seen low enough to show the sky over it.
	showcase: { chunks: WORKSHOP_SHOWCASE_CHUNKS, camera: { ...CAMERA, pitch: 0.33 } },
	orbit: { x: 9, z: 7 },
	// The whole map, as Sands, and the strip along each edge of the map, to build along.
	rooms: [
		{ name: 'Sands', from: [0, 0], to: [15, 15] },
		{ name: 'NorthEdge', from: [0, 0], to: [15, 0] },
		{ name: 'SouthEdge', from: [0, 15], to: [15, 15] },
		{ name: 'EastEdge', from: [15, 0], to: [15, 15] },
		{ name: 'WestEdge', from: [0, 0], to: [0, 15] },
	],
	// A camera with no body, until the player wants one (V), with a purse to pay those it makes from afar.
	player: { mode: 'camera', wallet: 50 },
	camera: CAMERA,
	ambient: 'Quiet, open sand.',
	// What it made and what was refused shows in the chat from the journal, whatever it says it did.
	hooks: { mayThink, tick: tellBuilds, goals: questGoals },
	brief: `A blank slate. Say what you want built (Enter opens the box): the gamemaster hears it from anywhere and puts things down with spawn, move, copy and remove, and lays out towns, farms and forests with zone, road and river, by names, never numbers. It starts nothing unasked.`,
	direct: (host, director) => {
		const craft = new DemoWorldbuilding(host, ITEMS, WORKSHOP_TEMPLATES);
		const arena = new ArenaSim(ITEMS, host.world);
		host.stageView = () => arena.getView();
		return director
			// What the player can do with what is built (`playerKit`).
			.withRPG({ ...BODY_VERBS, ...restVerbs(host), ...fightVerbs(host) })
			.withQuests()
			.withVerbs((v) => addHomeVerbs(v, host).addStockGamemaster())
			// What the people made here can do; the gamemaster has its own kit, and so has the player.
			.withDefaultKit({ verbs: [...GAME_VERBS, ...STOCK_HOLDER_VERBS, 'offer', 'take_quest', 'sit', 'sleep', 'attack', 'block', 'protect', 'operate'] })
			// The land round the map, laid out by zones on landmarks: towns, farms, forests.
			.withWorldbuilding(craft, { land: DEMO_LAND })
			// A lift it puts down is worked by a panel of these.
			.withControls({ kinds: LIFT_KINDS })
			// What it builds can carry what is said and seen between places: an intercom, a lookout's eye and its screen.
			.addRelays({})
			// A place the sea drowned (an edge, once the map is an island) is no place to reach.
			.withReachability({ mustReach: (place) => !craft.isDrowned(place) })
			.withDials((d) => {
				craft.addDials(d);
				d.add('player', playerDial());
			})
			// Its gamemaster is shown what it has most reason to look at, and the trees, rocks and pillars it does not notice
			// once it asks after them.
			.withSight({ limit: 48 })
			.withItemBehaviors({}, craft)
			// A weapon it makes is fought with in the arena before it is made; its judges read how that went.
			.withSimulation({ world: arena, on: { item: weaponTrial }, passes: { arena: isFair } })
			// How to build what is asked for: a castle, a village, a person.
			// A request that names no skill by its words picks one by meaning, with a small embedding model of its own (this
			// scene's alone: it would change every mind's memory). The cutoff suits this model.
			.addLMStudio({ name: 'embedder', baseURL: `${LM_STUDIO_ROOT}/v1`, models: { embed: { id: 'text-embedding-embeddinggemma-300m', embedding: true } } })
			// What it keeps to at the map's edges, whatever it builds.
			.addFeature(new GamemasterBriefFeature(MAP_EDGES))
			.withSkills((s) => Object.entries(WORKSHOP_SKILLS).reduce((skills, [name, skill]) => skills.add(name, skill), s).withMeaning({ cutoff: 0.38 }))
			// It knows the player's voice, so a request reads as the Player's.
			// It thinks when spoken to, never on the timer, at the start or after what went well: idle, it would narrate and wait on nothing.
			.addGamemaster('Gamemaster', { knows: { Player: true }, vantage: 'Player', mind: { rethinkingThreshold: 0, retrospectThreshold: 0, skipStart: true, skipStrategic: true }, identity: { role: 'Gamemaster of the workshop: you build what the player asks for, and have no body' } })
			// The Guard is told whose ground a part would reshape, and keeps it as it is.
			.addGuard({ id: 'Guard', constraints: ['the ground under anyone standing on it is never reshaped, though it may come to look different'] })
			// Two judges more. A Verifier checks that what was asked is built, with a screenshot of the
			// world (for a model that sees) and the whole map at every check. A Reviewer then looks over the whole world, with
			// the whole map and its own screenshots, since sight does not say what a thing stands in. The map gives the
			// shapes and sizes that a picture leaves to the eye.
			.addVerifier({ tools: ['screenshot', 'see_map'], always: ({ tools }) => tools.screenshot().see_map({ zoom: 0 }) })
			.addReviewer({ tools: ['screenshot', 'see_map'], always: ({ tools }) => tools.see_map({ zoom: 0 }), constraints: ['every house someone lives in has a road to it', 'nothing built stands in water or on a road', 'nothing built cuts through something else built, and nothing is built twice where one was asked'] });
	},
};
