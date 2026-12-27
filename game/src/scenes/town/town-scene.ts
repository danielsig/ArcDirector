import type { GamemasterSpec, Goal, LawSpec, Recipe } from 'arc-director';
import type { GameObject } from '@arc-director/kindling';
import { HEROS_TALE } from '../../audio/songs';
import { addHomeVerbs, BODY_VERBS, restVerbs } from '../../director/game-verbs';
import { ATTACKS } from '../../director/fight';
import { fightVerbs } from '../../director/fight-verbs';
import { weatherDial } from '../../director/weather';
import { isAtLeisure, SitDownFeature } from '../../director/SitDownFeature';
import { DemoShoulderCamera } from '../../engine/DemoShoulderCamera';
import { hourAt } from '../../render/day-cycle';
import { createMountains } from '../../kit/land/mountains';
import { TOWN_DAY, TOWN_LOOK } from '../../render/look';
import { MORRIGAN, VALERIUS, type PartyHero } from '../party-heroes';
import { STAFF, SWORD, SWORD_KEYS, type Scene, type SceneCharacter } from '../scene';
import { addTownsfolk, isEvening, TOWN_VERBS, TOWNSFOLK_CHARACTERS } from './town-hive';
import { addTownControls } from './town-controls';
import { addTownRelays } from './town-relays';
import { TOWN_KNOWLEDGE } from './town-knowledge';
import { TOWN_CHUNKS } from './town-map';
import { GUARD, STRIKE, tickWolves, wolfPackDial, WOLVES } from './town-wolves';

/** The way the heroes and the camera face at the start: north-east, across the square to the mountains. */
const NORTH_EAST = -0.79;

/** What a hero does in town: what everyone does, and fight, for the wilds. */
const HERO_VERBS = [...TOWN_VERBS, 'attack', 'block', 'protect'];

/**
 * `hero` in town, standing as `body` says: what brought them here (`arrived`), what they want tonight, and the `laws`
 * they fight wolves by. Each knows the other's voice.
 */
function guest(hero:PartyHero, body:SceneCharacter['body'], arrived:string, goals:Goal<GameObject>[], laws:LawSpec[]):SceneCharacter {
	const memories = [...hero.memories ?? [], { text: arrived, tags: ['backstory', 'Brackenford'], pinned: true }];
	return { ...hero, body, mind: {}, kit: { verbs: HERO_VERBS }, memories, goals, laws, knows: { [VALERIUS.id]: true, [MORRIGAN.id]: true } };
}

/** Who never sits down to wait: the watch. */
const ON_WATCH = ['Wynne'];

/** A hero the player does not hold keeps up with `other` once more than 6 m behind, dropping what it was doing. */
function keepUp(other:string):LawSpec {
	return { name: 'keep_up', who: 'me', watch: `!(me is "played") && !isNear(me, ${other}, 6)`, arc: `follow(${other}, distance=3)`, pinned: true };
}

/** The two who walked into town at sunset: Valerius by the bridge's end, Morrigan in the square. Each keeps up with the other unless played; the fight laws come first. */
const HEROES:SceneCharacter[] = [
	guest(
		VALERIUS,
		{ meshID: 'KnightMale', cell: [52, 42], yaw: NORTH_EAST, hp: 90, wallet: 30, streams: true, equip: SWORD, moves: ['cleave'] },
		'Morrigan and I walked into Brackenford at sunset, three days down from the hills, and took a room at StagTavern. I mean to see her fed, buy bread and candles for the road, and ask what the road south is like.',
		[{ text: 'See Morrigan fed, and buy bread and candles for the road.', priority: 2 }, { text: 'Ask the townsfolk what the road south is like.', priority: 1 }],
		[GUARD, STRIKE, keepUp(MORRIGAN.id)],
	),
	guest(
		MORRIGAN,
		{ meshID: 'Witch', cell: [56, 39], yaw: NORTH_EAST, hp: 50, wallet: 30, streams: true, equip: STAFF },
		'Valerius and I walked into Brackenford at sunset, crypt silver in my purse. I want a hot pie, a seat by the fire, and one person in this town who can beat me at riddles.',
		[{ text: 'Get a hot pie, and a seat by the fire at StagTavern.', priority: 2 }, { text: 'Find someone in Brackenford who can beat you at riddles.', priority: 1 }],
		[STRIKE, keepUp(VALERIUS.id)],
	),
];

const HERO_IDS = HEROES.map(({ id }) => id);

/** The verbs by which a hero deals with a townsman, and the arg that names them. */
const HEEDED_BY = { say: 'to', offer: 'to', give: 'to', use: 'target', ...Object.fromEntries(['attack', ...Object.keys(ATTACKS)].map((verb) => [verb, 'target'])) };

/** What the smithy, the sawhorse and the Forge make. Tools to gather with are sold in town; what they gather is worked here. */
const RECIPES:{ readonly [item:string]:Recipe } = {
	Iron: { from: { IronOre: 2 }, at: 'Forge', seconds: 4 },
	IronSword: { from: { Iron: 2 }, at: 'Anvil', seconds: 6 },
	Pickaxe: { from: { Iron: 2, Wood: 1 }, at: 'Anvil', seconds: 6 },
	Jug: { from: { Clay: 2 }, at: 'Forge', seconds: 4 },
	Plank: { from: { Wood: 1 }, at: 'Sawhorse', seconds: 2 },
};

/**
 * The town's gamemaster: it runs the town and builds nothing, hears only what is said to it by name, looks from the
 * hero played (Tab moves it), and never orders either hero: both are players to it. Its dials are the sky and the wolves.
 */
const GAMEMASTER:GamemasterSpec<GameObject> = {
	knows: { [VALERIUS.id]: true, [MORRIGAN.id]: true },
	vantage: VALERIUS.id,
	canCommand: (character) => !HERO_IDS.includes(character.id),
	kit: { dials: ['weather', 'wolf_pack'], verbs: ['command', 'tell', 'say', 'tag', 'untag', 'set_identity', 'quest', 'drop_quest', 'transfer', 'tune', 'operate', 'requirements', 'revive', 'script', 'unscript', 'law', 'unlaw', 'open', 'close', 'remember', 'set_goal', 'drop_goal', 'finish_goal', 'wait', 'pass'] },
	// It thinks at the start, when spoken to, on major events, and every two minutes while idle.
	mind: { rethinkInterval: 120, skipStrategic: true },
	identity: { role: 'Gamemaster of Brackenford, a river town: you make the town feel lived in for its two guests, and have no body' },
	goals: [
		{ text: 'Brackenford feels like a real place at every hour: people work, trade, gossip and go home as the day turns, each for a reason of their own.', priority: 2 },
		{ text: 'Morrigan and Valerius are the players. Never order them or decide for them: give them things to notice, people to meet, and troubles to take up or leave.', priority: 2 },
		{ text: 'Answer when one of them speaks to you by name. Otherwise stay unseen.', priority: 1 },
	],
};

export const TOWN:Scene = {
	id: 'town',
	title: 'Brackenford',
	blurb: 'A river town at sunset, and two heroes to play in it.',
	look: TOWN_LOOK,
	day: TOWN_DAY,
	music: HEROS_TALE,
	knowledge: TOWN_KNOWLEDGE,
	requirements: [{ verb: 'use', item: 'Axe', condition: '!isInside(me, Town)', reason: 'the trees of the town are not for felling' }],
	minimapFollow: true,
	inspect: true,
	healthBars: true,
	hooks: { tick: tickWolves },
	player: { mode: 'participant' },
	heroes: HERO_IDS,
	// The whole town lives, so its people work anywhere; the camera draws only out past the haze (`TOWN_LOOK`), where the
	// backdrop's hills, shrunk to within that, stand in front of what it leaves out.
	loadsEveryChunk: true,
	camera: { rig: DemoShoulderCamera, yaw: NORTH_EAST, far: 48, uiFade: { full: 12, gone: 20 }, uiHidesBehindWalls: true },
	// Highest to the north-north-east, behind the town as the painting has them.
	backdrop: () => createMountains(-0.5, TOWN_LOOK.background),
	// Between the bridge and the fountain.
	orbit: { x: 54, z: 40 },
	// On the bridge: the eye of the reeve's scrying bowl (`addTownRelays`).
	ravens: [{ x: 43, z: 46.5, yaw: 1.6 }],
	isClearInMenu: true,
	chunks: TOWN_CHUNKS,
	characters: [...HEROES, ...TOWNSFOLK_CHARACTERS],
	// The town to its east edge, and past it the wilds, where ore, wood and clay are got.
	rooms: [
		{ name: 'Town', from: [2, 2], to: [95, 61] },
		{ name: 'Wilds', from: [100, 2], to: [109, 61] },
		{ name: 'Quarry', from: [98, 4], to: [106, 13] },
		{ name: 'EastWoods', from: [97, 14], to: [109, 45] },
		{ name: 'ClayPit', from: [98, 49], to: [107, 58] },
		{ name: 'SmithyYard', from: [64, 7], to: [69, 12] },
	],
	keys: [{ key: 'Tab', action: 'Switch Hero' }, ...SWORD_KEYS],
	ambient: 'A river town.',
	brief: `Brackenford, a river town at sunset. You play Valerius the knight or Morrigan the witch, who walked into town together; Tab hands you to the other, who thinks for themselves while you play the one. The bridge crosses the river onto the cobbled square, with its stalls and tall houses; the cottages lie across the river inside the palisade, and past the town's east edge are the wilds, where ore, wood and clay are got with the tools the smith and the sawyer sell. Whoever either hero speaks to answers for themselves; the gamemaster hears only what is said to it by name.`,
	direct: (host, director) => addTownsfolk(addTownRelays(host, addTownControls(director))
		.withRPG({ ...BODY_VERBS, ...restVerbs(host), ...fightVerbs(host) })
		.withVerbs((v) => addHomeVerbs(v, host).addStockGamemaster())
		.withDefaultKit({ verbs: TOWN_VERBS })
		.withQuests()
		.withRecipes(RECIPES)
		// Thirty-five people and the town's things: each mind is shown what it has most reason to look at.
		.withSight({ limit: 48 })
		// Thirty-five routines ask whether a hero is near: a tenth of a second is soon enough to stop for one.
		.withIntervals({ watch: 0.1 })
		// What the heroes lived stirs as they see each other.
		.withFeelings()
		.withDials((dials) => dials.add('weather', weatherDial(host.world)).add('wolf_pack', wolfPackDial(host)))
		// Evening by the hour the sky shows, for the days kept by it: the tavern's evening crowd.
		.addWatches({ evening: () => isEvening(hourAt(TOWN_DAY, host.world.time)) })
		// The watch stays on her feet.
		.configureFeature(SitDownFeature, () => new SitDownFeature(host), (sitting) => sitting.configure({ when: (call) => isAtLeisure(host, call) && !ON_WATCH.includes(call.runner.id) }))
		// Whoever a hero speaks to, trades with, gives to, uses something on or strikes answers with a mind of its own,
		// still one of its collective, until 30 s pass with none of that. It answers at once, its goals as they are. Six
		// at most think for themselves at once, the watch's wolf law too: the rest wait.
		.withOwnMind({ on: HEEDED_BY, when: ({ by }) => HERO_IDS.includes(by.id), mind: { skipStrategic: true }, quiet: 30, most: 6 }))
		// Empty until a hero goes into the Wilds.
		.addCollective('Wolves', WOLVES)
		.addGamemaster('Gamemaster', GAMEMASTER),
};
