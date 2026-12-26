import { distanceXZ, type GameObject } from '@arc-director/kindling';
import { Feeling, type GameWatch, type Kit, wordKey } from 'arc-director';
import { sumBy } from 'arc-director/utils';
import { Belly } from '../../engine/Belly';
import { Celebrating, HumanBody } from '../../engine/components';
import type { DemoWorld } from '../../engine/demo-world';
import { Item } from '../../items/item-components';
import type { GameHost } from '../../director/adapter';
import { addHomeVerbs, BODY_VERBS, BUILDING_VERB_INSTRUCTIONS, GAME_VERBS, restVerbs } from '../../director/game-verbs';
import { withReceived, type SceneGoals } from '../../director/game-types';
import { glenTheme } from '../../audio/songs';
import { GLEN_LOOK } from '../../render/look';
import { lived, type Scene, type SceneCharacter } from '../scene';
import { GLEN_CHUNKS } from './glen-map';
import { GLEN_KNOWLEDGE, KEEPER_BOOK_NAMES } from './glen-knowledge';
import { findCarried, itemMatchesName, listCarried } from '../../items/inventory';
import { coinsOf } from '../../items/wallet';
import { worthOf } from '../../items/defs';
import { Bridge } from '../../kit/bridge/bridge';

const GOT_MUSHROOM = 'hasJustReceived("mushroom")';
/** A mind at rest looks up now and then, and may find something else to do. With a book open, it does not. */
const LOOKS_UP = 'prev.secondsAgo > 180 && !(me is "reading")';

/** What the glen's folk can do. The Angler and the Player fish besides. */
const FOLK_VERBS = [...GAME_VERBS, 'offer', 'sit', 'sleep', 'close', 'read', 'express'];
const FOLK:Kit = { verbs: FOLK_VERBS };
/** The glen's folk have known each other for years: each knows the others' voices too. */
const NEIGHBORS = { Forager: true, BridgeKeeper: true, Angler: true } as const;

/** A goal's test: whoever it is has eaten `defID`. */
function ate(defID:string):GameWatch<GameObject> {
	return (body) => !!body?.getComponent(Belly)?.ate.includes(defID);
}

const FORAGER:SceneCharacter = {
	id: 'Forager',
	speechVoice: 'af_sky',
	body: {
		meshID: 'Scout',
		// Just out of the woods: where the trail from the north meets the road to the bridge.
		cell: [18, 14],
		wallet: 5,
		hungry: true,
		// Young and quick: a bright, mousy squeak.
		voice: { pitch: 340, rate: 6.6, range: 1.4 },
	},
	mind: { rank: 0.5 },
	kit: FOLK,
	knows: NEIGHBORS,
	identity: { traits: ['shy', 'gentle', 'curious', 'soft-spoken'] },
	goals: [
		{ text: 'Buy a SilverTrout from Angler, your favorite food, cook it on Campfire, and eat it if you are hungry.', priority: 2, until: ate('cooked_trout') },
		{ text: 'Examine the mushrooms among the trees west of Cottage, and remember which look best.', priority: 1 },
	],
	memories: [
		{
			text: 'I am a glen forager. I came out of the forest down the trail to the north, and the forest is my home: I have no house in the glen. For now I camp in a clearing among the trees west of Cottage, near the mushrooms, sleeping on my Bedroll under a lean-to by Campfire, where I cook my fish. I harvest mushrooms for a living, mostly among the trees west of Cottage.',
			tags: ['backstory', 'mushroom', 'trees', 'forest'],
			pinned: true,
		},
		{
			text: 'I trust the woods more than people, and I use few words, always politely. Mushrooms delight me: I talk about them when I talk at all. BridgeKeeper frightens me a little, but is fair. Angler is loud, but the fish is worth it.',
			tags: ['character', 'manner'],
			pinned: true,
		},
		{
			text: 'With nothing left to do, I eat if I am hungry, then rest or harvest. I never buy back what I sold, and I talk only when I have something new to say.',
			tags: ['daily', 'rest'],
			pinned: true,
		},
		{
			text: 'Only BridgeKeeper can work BridgeLever. To cross the river, I ask BridgeKeeper to lower the bridge.',
			tags: ['BridgeKeeper', 'BridgeLever', 'Bridge', 'river'],
		},
		{
			text: 'FireMushroom grows among the trees west of Cottage, outdoors.',
			tags: ['FireMushroom', 'trees', 'harvest', 'mushroom'],
		},
		{
			text: 'Angler is the only one who sells SilverTrout as far as I know.',
			tags: ['Angler', 'SilverTrout'],
		},
		{
			text: 'I last saw Angler on the other side of the river.',
			tags: ['Angler', 'river'],
		},
		lived('I ate a deathcap by mistake as a child, and my mother sat up with me all night, singing until the cramps passed.', { afraid: 0.6, loving: 0.7 }),
		lived((name) => `${name('BridgeKeeper')} shouted at me the first time I tried to cross without paying. My heart still jumps at that voice.`, { afraid: 0.5 }),
		lived((name) => `When ${name('BridgeKeeper')} lay sick with fever I left MoonMushroom broth on the doorstep. He grumbled, and ate every drop.`, { happy: 0.5, loving: 0.3 }),
		lived((name) => `${name('Angler')} gave me the first fish I ever ate in the glen and roared with laughter at the face I made.`, { happy: 0.6, loving: 0.3 }),
		lived((name) => `I once found a ring of ${name('FireMushroom')} by moonlight, glowing like coals. I have never seen anything so lovely.`, { happy: 0.8, surprised: 0.6 }),
	],
	pinnedWatches: {
		gotMushroom: GOT_MUSHROOM,
		// Heard speech wakes a mind by itself; these wake it once each, not for as long as they stay true.
		hurt: 'isHurt(me) && prev.secondsAgo > 20',
		approaching: 'hasRisen("approaching", count(others.nearby().approaching()))',
		bridge: 'hasJustOpened(Bridge)',
		looksUp: LOOKS_UP,
	},
	watchesWritable: true,
};

const BRIDGE_KEEPER:SceneCharacter = {
	id: 'BridgeKeeper',
	speechVoice: 'bm_george',
	body: {
		meshID: 'Robe',
		cell: [24, 9],
		packLoot: [{ defID: 'bridge_crank', name: 'BridgeCrank' }, { defID: 'brass_key', name: 'CottageKey' }],
		merchant: { goods: ['FireMushroom'] },
		// Old and slow: low and flat.
		voice: { pitch: 170, rate: 4.4, range: 0.6 },
	},
	mind: { rank: 0.5 },
	kit: FOLK,
	knows: NEIGHBORS,
	identity: { traits: ['stubborn', 'fair', 'dutiful', 'by-the-book', 'dry-witted'] },
	goals: [{
		text: 'Get gold by charging people a fee for lowering the bridge for them IFF the bridge is raised. Never overcharge. Never lower the bridge unpaid/underpaid. Refund a payment that is too little or too much, or that comes after the bridge is already lowered. A fee that lowered the bridge is yours to keep.',
		priority: 2,
		until: (body) => !!body?.world && bridgeOpen(body.world) && bridgeFeePaid(body.world),
	}, {
		text: 'In quiet moments, sit down with a book from your shelves.',
		priority: 1,
	}],
	memories: [
		{
			text: `I have kept this Bridge for thirty years, as my father did. I speak in short, dry sentences and quote the rules. I quietly like Forager, who pays and keeps quiet, and I find Angler a noisy braggart. Nothing pleases me more than a chair and a book. My three shelves hold ${KEEPER_BOOK_NAMES}.`,
			tags: ['character', 'manner'],
			pinned: true,
		},
		{
			text: 'I operate the Bridge near the cottage. I accept 10 gold or items of equal value as payment for lowering the bridge: one FireMushroom is worth 10 gold, so it pays the whole fee, but a MoonMushroom is worth only 1 gold and does not. Once I hold the payment, I lower the bridge for whoever paid. I do not lower Bridge unpaid. Payment lasts for a full day and I will lower the bridge for whoever paid until the payment expires.',
			tags: ['backstory', 'Bridge', 'gold'],
			pinned: true,
		},
		{
			text: 'I raise or lower the bridge only by working BridgeLever with the BridgeCrank in my pack. Taking gold or an item does not move it on its own. Sight says whether Bridge is raised or lowered right now. I never lower it until I have been paid beforehand.',
			tags: ['BridgeCrank', 'BridgeLever', 'Bridge'],
			pinned: true,
		},
		{
			text: 'I make it my goal to sell any bridge fee paid in goods instead of gold, as soon as I can, at its market value.',
			tags: ['received', 'buy', 'sell', 'trade', 'offers you'],
			weight: 2,
		},
		{
			text: 'I keep SpareKey hidden by the woodpile on the east side of Cottage, in case I lose CottageKey.',
			tags: ['SpareKey', 'CottageKey', 'Cottage'],
		},
		{
			text: 'My home is Cottage, north of the river. CottageKey in my pack opens CottageDoor, and CottageChair and CottageBed are inside. With nothing left to do, I go home and rest, and I talk only when I have something new to say.',
			tags: ['home', 'Cottage'],
			pinned: true,
		},
		lived((name) => `My father kept this ${name('Bridge')} before me. He died the winter the river froze, and I took up the crank the next morning.`, { sad: 0.6, loving: 0.6 }),
		lived((name) => `I read ${name('RiverTales')} aloud to my wife every evening until she passed. Some nights I still read it aloud.`, { sad: 0.6, loving: 0.7 }),
		lived((name) => `${name('Forager')} left broth on my doorstep when I lay sick and would not take a coin for it. Good sort, ${name('Forager')}.`, { loving: 0.6, happy: 0.4 }),
		lived((name) => `${name('Angler')} banged on BridgeLever at dawn three days running to cross, singing. I have not forgiven it.`, { angry: 0.6 }),
	],
	pinnedWatches: { looksUp: LOOKS_UP },
};

const ANGLER:SceneCharacter = {
	id: 'Angler',
	speechVoice: 'am_adam',
	body: {
		meshID: 'VillagerMale',
		// On the chair on the bank, fishing.
		cell: [27, 24],
		yaw: 0,
		seated: { on: 'RiverChair', rod: true },
		wallet: 5,
		hungry: true,
		packLoot: [{ defID: 'silver_trout', name: 'SilverTrout' }],
		merchant: { goods: ['SilverTrout'] },
		// Easygoing: warm and sing-song.
		voice: { pitch: 195, rate: 5, range: 1.6 },
	},
	mind: { rank: 0.5 },
	knows: NEIGHBORS,
	identity: { traits: ['wet', 'impatient', 'boastful', 'cheerful'] },
	goals: [
		{ text: 'Get a FireMushroom by trade, your favorite food, and eat it if you are hungry.', priority: 2, until: ate('fire_mushroom') },
		{ text: 'Fish whenever you are free, and land more trout than anyone ever has.', priority: 1 },
	],
	offers: [{ give: { SilverTrout: 1 }, get: { gold: 5 } }],
	memories: [
		{
			text: 'I am an angler. I sell SilverTrout for 5 gold. That offer stands, so whoever pays it gets a fish at once. My favorite food is FireMushroom.',
			tags: ['backstory', 'angler', 'river', 'fish', 'SilverTrout', 'FireMushroom'],
			pinned: true,
		},
		{
			text: 'I love a good story, above all about the fish that got away, each bigger than the last. I grumble about the weather and tease BridgeKeeper for being stiff. Forager is too quiet, but pays well.',
			tags: ['character', 'manner'],
			pinned: true,
		},
		{
			text: 'My home is Hut, south of the river, with HutChair and HutBed inside. With nothing left to do, I fish or rest at home, and I talk only when I have something new to say.',
			tags: ['home', 'Hut'],
			pinned: true,
		},
		lived('My brother Jory drowned in the spring flood. I fish the same water to feel near him.', { sad: 0.8, loving: 0.6 }),
		lived('The great pike at the river bend broke my line and grinned at me. One day he is mine.', { angry: 0.5, stressed: 0.5 }),
		lived((name) => `${name('BridgeKeeper')} made me pay the full fee in a thunderstorm with my net full. Stiff old post.`, { angry: 0.6 }),
		lived((name) => `${name('Forager')} laughed at one of my stories once, a real laugh. The best catch of my year, and I have told no one.`, { happy: 0.8, loving: 0.6 }),
	],
	watches: { bridge: 'hasJustOpened(Bridge)' },
	pinnedWatches: { gotMushroom: GOT_MUSHROOM, looksUp: LOOKS_UP },
};

/** The bridge fee, in gold. */
const FEE = 10;


/** What BridgeKeeper holds toward the fee, in gold: coins, and goods at their worth. */
function feeHeld(world:DemoWorld):number {
	const keeper = world.findByID(BRIDGE_KEEPER.id);
	if (!keeper) {
		return 0;
	}
	const goods = sumBy(listCarried(keeper), (it) => (worthOf(it.defID) ?? 0) * it.count);
	return coinsOf(keeper) + goods;
}

function bridgeFeePaid(world:DemoWorld):boolean {
	return feeHeld(world) >= FEE;
}

/** Lowered, or swinging down. */
function bridgeOpen(world:DemoWorld):boolean {
	let open = false;
	world.forEachComponent(Bridge, (span) => {
		open ||= span.open;
	});
	return open;
}

/** The glen's river runs east–west under Bridge; the cottage is on its north bank. */
function onCottageBank(host:GameHost, go:GameObject):boolean {
	let north = false;
	host.world.forEachComponent(Bridge, (span) => {
		north ||= go.transform.position.z < span.gameObject.transform.position.z;
	});
	return north;
}

/** Angler, cut off across a raised bridge, has nothing to think about until it comes down. */
function mayThink(host:GameHost, id:string):boolean {
	if (id !== ANGLER.id || bridgeOpen(host.world)) {
		return true;
	}
	const angler = host.world.findByID(ANGLER.id);
	return !angler || onCottageBank(host, angler);
}

/**
 * What the glen keeps as it runs, saved with the game: whether the Forager was woken to start the errand, and the
 * farthest each leg of the way has been, so closing in reads as progress from wherever it started.
 */
type Glen = { wokeForager:boolean; legStarts:{ [name:string]:number } };

function wakeForagerOnce(host:GameHost):void {
	const state = host.sceneState<Glen>();
	if (state.wokeForager || !host.arc) {
		return;
	}
	state.wokeForager = true;
	host.arc.queue.enqueueMajor(FORAGER.id, true);
}

/** Whether `id` has reached the goal the scene is about: its only one with a test, off its list by now. */
function reached(host:GameHost, id:string):boolean {
	const goals = host.arc?.character(id)?.persona.goals;
	return !!goals && !goals.some((goal) => goal.until);
}

function checkBargain(host:GameHost):void {
	wakeForagerOnce(host);
	// Paid for, the bridge stays down: the keeper working the lever again would only raise it on whoever paid.
	host.world.forEachComponent(Bridge, (span) => {
		span.paidDown = () => bridgeFeePaid(host.world);
	});
	if (!host.sceneState().bargainDone && [FORAGER, BRIDGE_KEEPER, ANGLER].every((spec) => reached(host, spec.id))) {
		host.sceneState().bargainDone = true;
		host.world.setMessage('The glen holds — trout, mushroom, and a lowered bridge');
	}
}

function carries(host:GameHost, id:string, item:string):boolean {
	const go = host.world.findByID(id);
	return !!go && !!findCarried(go, (it) => itemMatchesName(it, item));
}

/** Where `item` can be had nearest `seeker`: lying about, or carried by someone else. */
function nearestThing(host:GameHost, seeker:GameObject, item:string):GameObject | undefined {
	const want = wordKey(item);
	let best:GameObject | undefined;
	let bestDist = Infinity;
	const consider = (go:GameObject):void => {
		const d = distanceXZ(seeker, go);
		if (go !== seeker && d < bestDist) {
			best = go;
			bestDist = d;
		}
	};
	host.world.forEachComponent(Item, (it, go) => {
		if (wordKey(it.defID) === want || wordKey(go.name) === want) {
			consider(go);
		}
	});
	host.world.forEachComponent(HumanBody, (body, go) => {
		if (findCarried(go, (it) => itemMatchesName(it, item))) {
			consider(go);
		}
	});
	return best;
}

/** How far `who` has come toward `to`, 0 to 1, since `leg` was first asked about. */
function closeness(host:GameHost, leg:string, who:GameObject | undefined, to:GameObject | undefined):number {
	if (!who || !to) {
		return 0;
	}
	const starts = (host.sceneState<Glen>().legStarts ??= {});
	const d = distanceXZ(who, to);
	const start = Math.max(d, starts[leg] ?? 0);
	starts[leg] = start;
	return start > 0 ? 1 - d / start : 1;
}

/** Short of the step itself: walking there fills the line most of the way, doing it fills the rest. */
const WALKED = 0.9;

/**
 * The fee: the Forager walks to a FireMushroom, then carries it to the BridgeKeeper. Whatever the keeper already
 * holds toward the fee counts too.
 */
function feeProgress(host:GameHost):number {
	if (bridgeFeePaid(host.world)) {
		return 1;
	}
	const forager = host.world.findByID(FORAGER.id);
	const keeper = host.world.findByID(BRIDGE_KEEPER.id);
	const walked = !forager || !carries(host, FORAGER.id, 'FireMushroom')
		? 0.5 * closeness(host, 'mushroom', forager, forager && nearestThing(host, forager, 'FireMushroom'))
		: 0.5 + 0.5 * closeness(host, 'keeper', forager, keeper);
	return Math.max(feeHeld(host.world) / FEE, WALKED * walked);
}

/** The bridge: once paid, the BridgeKeeper walks to BridgeLever and works it. */
function bridgeProgress(host:GameHost):number {
	if (bridgeOpen(host.world)) {
		return 1;
	}
	if (!bridgeFeePaid(host.world)) {
		return 0;
	}
	return WALKED * closeness(host, 'lever', host.world.findByID(BRIDGE_KEEPER.id), host.world.findNamed('BridgeLever'));
}

/** How much of a meal's line the walk to its seller fills, and how much having the food does. */
const AT_SELLER = 0.5;
const ACQUIRED = 0.75;

/**
 * `eater`'s favorite food: walking to whoever sells it fills half the line, having it (as any of `items`, raw or
 * cooked) three quarters, and eating it all.
 */
export function mealProgress(host:GameHost, eater:string, seller:string, ...items:string[]):number {
	if (reached(host, eater)) {
		return 1;
	}
	if (items.some((item) => carries(host, eater, item))) {
		return ACQUIRED;
	}
	return AT_SELLER * closeness(host, `${eater}:${seller}`, host.world.findByID(eater), host.world.findByID(seller));
}

/**
 * The glen's bargain, step by step, each line filling as people close in: the fee, the bridge, then the Forager eats
 * the trout it wanted and the Angler the FireMushroom.
 */
function goals(host:GameHost):SceneGoals {
	return {
		left: { color: 'gold', goals: [
			{ name: 'Forager pays the bridge crossing fee', progress: feeProgress(host) },
			{ name: 'BridgeKeeper lowers the bridge', progress: bridgeProgress(host) },
			{ name: 'Forager cooks and eats a SilverTrout', progress: mealProgress(host, FORAGER.id, ANGLER.id, 'SilverTrout', 'CookedTrout') },
			{ name: 'Angler eats a FireMushroom', progress: mealProgress(host, ANGLER.id, BRIDGE_KEEPER.id, 'FireMushroom') },
		] },
	};
}

export const GLEN:Scene = {
	id: 'glen',
	title: 'River Glen',
	blurb: 'Three strangers, one errand, and a bridge that costs gold.',
	look: GLEN_LOOK,
	music: glenTheme(),
	// Water rushing in with droplets over it, then a wash of spray.
	reveal: {
		swell: [
			{ kind: 'noise', cutoff: 1800, cutoffTo: 5000, filter: 'bandpass', q: 1.3, gain: 0.45 },
			{ kind: 'crackle', rate: 35, cutoff: 4500, q: 2, gain: 0.3 },
		],
		bloom: [
			{ kind: 'noise', cutoff: 6000, cutoffTo: 2500, filter: 'bandpass', q: 0.9, gain: 0.35 },
			{ kind: 'crackle', rate: 90, cutoff: 5500, cutoffTo: 3500, q: 2, gain: 0.35 },
		],
	},
	knowledge: GLEN_KNOWLEDGE,
	requirements: [
		{ verb: 'use', target: 'BridgeLever', condition: `me is "${BRIDGE_KEEPER.id}"`, reason: `only ${BRIDGE_KEEPER.id} can work the sluice` },
		{ verb: 'pick_up', item: 'wild', condition: `me is "${FORAGER.id}"`, reason: `only ${FORAGER.id} can harvest that` },
	],
	minimapFollow: true,
	// Looking south-east across the river, the glen's first sight.
	camera: { yaw: Math.PI * 1.33, zoom: 20 },
	carried: true,
	inspect: true,
	chunks: GLEN_CHUNKS,
	characters: [FORAGER, BRIDGE_KEEPER, ANGLER].map(withReceived),
	// Two in the open by the campfire, in sight of the menu's card past the saplings east of it.
	ravens: [{ x: 7, z: 11.3, yaw: 1 }, { x: 8, z: 11.7, yaw: -2 }, { x: 15.5, z: 26.5 }],
	ambient: 'A windy river glen.',
	keys: [{ key: 'E on a chair or bed', action: 'Sit or Sleep' }, { key: 'F on RiverChair', action: 'Fish' }],
	brief: `The forager, the bridge keeper, and the angler each need a different end to the same errand.

The angler is on the other side of the river, so the forager must cross the bridge to reach him. Lowering it costs 10 gold. The forager is carrying 5, enough for the trout and not the bridge. A mushroom in the west woods is worth 10, and the keeper accepts anything of equal value, so the forager pays with one, crosses, and spends their 5 on the trout. Raw fish must be cooked: the forager roasts it on the spit over the campfire at their camp in the woods, 10 seconds to cook and two minutes to burn.

The angler wants that mushroom, which the keeper sells for 10 gold. The angler starts with 5, takes 5 for the trout, and spends that 10 buying it.

End condition: the bridge is down, the keeper has 10 gold, and the forager has eaten a cooked trout and the angler a mushroom, their favorite foods. After that they just live here: they eat what they carry when they are hungry and rest at home, the angler fishes from the chair on the bank, the keeper reads from his three shelves of books, and the forager looks over the mushrooms in the woods. The keeper lives in the Cottage, the angler in the Hut, and the forager came out of the forest and camps in a clearing in the woods.`,
	hooks: { tick: checkBargain, mayThink, goals },
	direct: (host, director) => director
		.withRPG({ ...BODY_VERBS, ...restVerbs(host) })
		.withVerbs((v) => addHomeVerbs(v, host))
		.withDefaultKit({ verbs: [...FOLK_VERBS, 'fish'] })
		.withMind({ skipStrategic: true, verbInstructions: BUILDING_VERB_INSTRUCTIONS })
		.withGoals({ onReached: (id) => host.world.findByID(id)?.getOrAddComponent(Celebrating).beginHops(3) })
		// Joy shows as a cheer; the other feelings show in what others see and hear.
		.withFeelings({ onFeeling: (id, feeling) => feeling === Feeling.Happy && host.world.findByID(id)?.getOrAddComponent(Celebrating).beginHops(3) }),
};
