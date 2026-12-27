import type { GameObject } from '@arc-director/kindling';
import { Character, DEFAULT_VERB_INSTRUCTIONS, ThoughtReason, type CharacterSpec, type ChooseOptions, type PickCandidate, type Collective, type CollectiveSpec, type Kit, type LawSpec, type MemoryDraft, type Routine } from 'arc-director';
import { mapValues } from 'arc-director/utils';
import { CharacterMotor } from '../../characters/CharacterMotor';
import { Celebrating, Vitals, idOf } from '../../engine/components';
import type { HudGoal } from '../../ui/hud-model';
import type { SceneGoals } from '../../director/game-types';
import type { GameHost } from '../../director/adapter';
import { doRank, fightVerbs, markSides } from '../../director/fight-verbs';
import { SIGHT, lookWorld } from '../../director/perception';
import { ATTACKS, BACK_STANDOFF, BLOCK, FIGHT_WALK, SPELL_RANGE, fightRole, formatFightRules, seenInFight } from '../../director/fight';
import { findObject, isLiving } from '../../director/names';
import { COMBAT_PLACES, COMBAT_PLACES_ABOUT } from './combat-places';
import { COMBAT_CHUNKS } from './combat-map';
import { COMBAT_KNOWLEDGE } from './combat-knowledge';
import { HEROS_MIGHT } from '../../audio/songs';
import { GLEN_LOOK } from '../../render/look';
import { BOW, STAFF, SWORD, SWORD_KEYS, lived, mindsOf, type Scene, type SceneCharacter, type SceneCharacters } from '../scene';

/** Whether its character sees an enemy: in sight range with nothing in the way. `others` alone is everyone on the map. */
const ENEMY_IN_SIGHT = `some(others.filter("enemy").nearby(${SIGHT}))`;

/**
 * A captain's own two laws, on from the start, so its thoughts are all orders: it heals the hurt while no enemy is
 * within knife range, and else keeps behind its front line while it sees an enemy.
 */
const CAPTAIN_LAWS:LawSpec[] = [
	{
		name: 'mend',
		watch: `(isHurt(me) || some(allUnits.filter(u => isHurt(u)))) && !isNear(me, others.filter("enemy"), ${BACK_STANDOFF})`,
		arc: 'loop(heal())',
		pinned: true,
	},
	{
		name: 'keep_back',
		watch: `${ENEMY_IN_SIGHT} && (some(allUnits.filter("Knight")) || some(allUnits.filter("Blade")) || isNear(me, others.filter("enemy"), ${BACK_STANDOFF}))`,
		arc: 'loop(rank())',
		pinned: true,
	},
];

/** How soon a captain is woken again while one of its units still has no orders (s). */
const IDLE_AGAIN = 5;

/** What a party's mind may write. */
const FIGHT:Kit = {
	verbs: ['command', 'if', 'when', 'law', 'unlaw', 'loop', 'go_to', 'choose', 'smite', 'heal', 'attack', 'rank', 'say', 'wait', 'pass'],
	tools: [],
};

/**
 * What wakes a captain while its orders run, each once as it happens: one of its own falling, a unit left with no orders
 * (they ended or failed), and someone of its own getting badly hurt; and every few seconds for as long as a unit stands
 * idle, should a thought leave it so. Anything else waits for a rethink.
 */
const PARTY_WATCHES = {
	fallen: 'hasFallen("standing", count(allUnits))',
	orderless: 'hasRisen("orderless", count(units.filter(u => !u.ordered)))',
	idle: `some(units.filter(u => !u.ordered)) && prev.secondsAgo > ${IDLE_AGAIN}`,
	wounded: 'hasRisen("wounded", count(allUnits.filter(u => isBadlyHurt(u))))',
};

/**
 * What each role fights with besides the party's own verbs (kept, so a unit that takes command can command): walking,
 * its own attacks, and for the front line block and protect. The roster then says what each really does.
 */
function roleKit(...verbs:string[]):Kit {
	return { verbs: [...FIGHT.verbs, ...verbs], tools: [] };
}

const ROLE_KITS = {
	Knight: roleKit('cleave', 'stab', 'block', 'protect'),
	Blade: roleKit('stab', 'slice', 'block', 'protect'),
	// The scout: its commander may have it think for itself a while (`withOwnMind`).
	Archer: roleKit('shoot', 'think_for_yourself'),
	Witch: roleKit('hex'),
};

/** Only while reasoning is off. With it on, the library's own reasoning line stands. */
const NO_REASONING = 'Answer at once: the fight goes on while you think.';

/** The nearest enemy close enough to block, or no one: a `block` choice only exists while it pays. */
const CLOSE_ENEMY = `others.filter(u => u is "enemy" && distance(me, u) < ${BLOCK.near}).minBy(u => distance(me, u))`;

/**
 * A unit's own program whenever its commander has issued it nothing: it defends, and never attacks or advances. A
 * Knight or Blade raises its guard at an enemy already up close (`block` only exists while one is there), else stands
 * where it is; an Archer or Witch keeps behind its front line, clear of the enemy (`rank`, which for them only ever
 * pulls back). Moving on the enemy and attacking are its captain's to order.
 */
function roleRoutine(role:'Knight' | 'Blade' | 'Archer' | 'Witch'):Routine {
	return { arc: role === 'Knight' || role === 'Blade' ? `block(${CLOSE_ENEMY})` : 'rank()' };
}

/** How much of its health `body` has left, from 0 to 1; NaN for one with none, which comes last. */
function healthShare(body:GameObject | undefined):number {
	const vitals = body?.getComponent(Vitals);
	return vitals ? vitals.hp / vitals.maxHP : NaN;
}

/**
 * The order a unit's System One reads whom it may pick, the first first: for a blow, their Healer, then the weakest;
 * for `protect`, the most hurt ally; for `block`, the nearest.
 */
function focusFirst(host:GameHost):NonNullable<ChooseOptions<GameObject>['sortBy']> {
	const focus = { target: (c:PickCandidate<GameObject>):number => (c.body && fightRole(host, c.body) === 'Healer' ? -1 : healthShare(c.body)) };
	return {
		...Object.fromEntries(['attack', ...Object.keys(ATTACKS)].map((verb) => [verb, focus])),
		protect: { target: (c) => healthShare(c.body) },
		block: { target: (c) => c.distance ?? NaN },
	};
}

/** Every hurt enemy: a law's trigger for focusing the weakest. */
const HURT_ENEMIES = 'others.filter(u => u is "enemy" && isHurt(u))';

/**
 * A change of tactics in the units' own idiom, laid out as blocks: one program for the whole squad now (`attack` is
 * each unit's own blow), with the three choices `choose` asks for, each target a list its unit's System One picks from
 * as the goal says, in the scene's order ({@link focusFirst}), and a law for the next likely turn. Small models copy
 * this word for word, holes in a goal too; keep it short and plain.
 */
const FIGHT_EXAMPLE = `
command(who=units, group=Vanguard) {
	loop(until=!some(others.filter("enemy"))) {
		choose("Kill their Healer first, else the weakest. Guard a hurt ally") {
			kill: attack(others.filter("enemy"))
			guard: protect(allUnits.filter(u => isHurt(u)))
			block: block(others.filter("enemy").nearby(${BLOCK.near}))
		}
	}
}
law(who=units.filter("Blade"), watch=count(${HURT_ENEMIES}) > 1, name=blade_finish) {
	loop {
		stab(${HURT_ENEMIES}.minBy(u => u.hp))
	}
}`;

/** Standing 5v5 doctrine: how to command, once each. Every name here is one the commander really sees. */
const FIGHT_DOCTRINE = [
	'This fight is fast and to the death: an idle unit bleeds your side. Decide and command. Orders that still fit keep running without you: when nothing needs to change, reply pass().',
	'Your units never move on the enemy or attack unless you order it: on their own they only stand, block, and keep the back line back. Order all four units to attack at once, and keep them attacking: all on their Healer or their weakest, or a Knight to protect a hurt ally. attack is each unit\'s own blow (Knight cleave, Blade stab, Archer shoot, Witch hex), so one command(who=units) orders the whole squad; split them only where their programs differ. You already heal and keep back by your own laws.',
	'Always read the roster: order a unit that is idle or keeps failing, and leave one that works, never re-issuing it. Give a program as loop { choose(…) { … } } like the Example, so it runs until the enemy is gone; a fast model re-picks each swing from live hp and distance. In a choice, give the whole list as the target, like attack(others.filter("enemy")), and say in the goal whom first: the fast model picks whom.',
	'Be relentlessly aggressive and play ahead, never behind: give each unit a state machine. Its command is what it does now; add a law for its next likely turn, before it happens: an enemy falls (count(others.filter("enemy")) drops), one of yours falls (count(allUnits) drops), or two or more enemies are hurt (finish the weakest first). Laws fire on their own; once a law\'s turn has come, unlaw it and lay the next.',
	'Inside an issued arc, me is that unit, never you. Units have only attack and their own attacks, block and protect (Knight and Blade), go_to, loop and choose, and your Archer think_for_yourself: never command wait or flee.',
	'Arrows and smite need a clear shot; hex and heal are weaker through cover. A unit with no shot: go_to an ally who has one.',
	`Knight and Blade block only as one choice beside others, for an enemy within ${BLOCK.near}m; block has a cooldown, so never loop it alone.`,
].join(' ');

/** Scene facts only: stats, who is whose, and what is yours to do. Doctrine is {@link FIGHT_DOCTRINE}. */
function partyStory(party:string, units:{ [name:string]:CharacterSpec<GameObject> }):MemoryDraft {
	const yours = Object.entries(units).filter(([, u]) => !u.tags?.includes('Captain')).map(([id, u]) => `${id} (${u.tags?.[0]})`).join(', ');
	const text = [
		`You command ${party}. Win.`,
		formatFightRules(),
		`Your units: ${yours}. Never target them.`,
		'Every enemy shows as Enemy and its kind: EnemyWitch, EnemyKnight, EnemyArcher, EnemyBlade, EnemyHealer, and a Player who strikes your units as EnemyPlayer; in programs, enemies are others.filter("enemy"). who=units.filter("Blade") is your Blade; EnemyBlade is theirs.',
		`You are the Healer and the commander: command() never reaches you. Your own laws heal from ${SPELL_RANGE}m and keep you back; smite yourself only a foe already within ${ATTACKS.smite!.range}m. Never heal, attack or rank yourself, and never command heal or rank; command smite only to your Witch.`,
		COMBAT_PLACES_ABOUT,
		'go_to only walks there; an issued attack walks the unit into range itself. Inside an issued arc, && runs the next step after a hit lands or the foe has fallen. Each command is its own step, never joined by &&.',
	].join(' ');
	return { text, tags: ['backstory', party], pinned: true };
}

/** How a captain sounds when it speaks: its own memory, in its own words, so what it says is never generic. */
function voice(text:string):MemoryDraft {
	return { text, tags: ['backstory', 'voice'], pinned: true };
}

/** A party fights, and its captain leads out loud: it calls every order and answers whoever speaks to it. */
const PARTY_GOALS = [
	{ text: 'Win.', priority: 3 },
	{ text: 'Be a talkative leader. Whenever you give orders, shout one rallying line with say that tells your units what they are doing. Cheer them when it goes well and warn them when it goes badly. Leave out to, so you stay where you are. Never say the same line twice. If someone speaks to you, answer with say, then fight on.', priority: 2 },
];


/** The parties' colors: Dawn gold and crimson, Dusk teal and indigo. */
const DAWN_COLORS = { band: 0xf2c14e, rim: 0xb3262e };
const DUSK_COLORS = { band: 0x2bb3a6, rim: 0x3b2a8c };

/**
 * What each fighter has lived, and how it felt. Dawn and Dusk were comrades once; Cinder and Nyx were apprentices of one
 * tower; Wisp and Ash are cousins on opposite sides, and neither aims at the other.
 */
const LIVES:{ [name:string]:MemoryDraft[] } = {
	Dawn: [lived((name) => `${name('Dusk')} and I trained under the same master and were inseparable, until the night I left ${name('Dusk')} to hold the Ember Gate alone.`, { sad: 0.5, loving: 0.4, angry: 0.3 })],
	Dusk: [lived((name) => `${name('Dawn')} left me to hold the Ember Gate alone. I lived. I have not forgiven it, and I never will.`, { angry: 0.8, sad: 0.5 })],
	Cinder: [lived((name) => `${name('Nyx')} and I were apprentices of the same tower until she stole my spellbook and ran off to ${name('Dusk')}.`, { angry: 0.7, sad: 0.3 })],
	Nyx: [lived((name) => `I left ${name('Cinder')} at the tower without a word, and her spellbook with me. I still read her notes in the margins.`, { sad: 0.5, loving: 0.4, stressed: 0.3 })],
	Brune: [lived((name) => `${name('Dawn')} pulled me out of the river at Calder when my armor dragged me under.`, { loving: 0.7, afraid: 0.4 })],
	Helms: [lived((name) => `${name('Brune')} broke my shield arm at the tourney of Halde, and laughed while I lay in the sand.`, { angry: 0.6 })],
	Wisp: [lived((name) => `${name('Ash')} is my cousin. We swore as children never to aim at each other, whatever banner we fought under.`, { loving: 0.6, stressed: 0.5 })],
	Ash: [lived((name) => `${name('Wisp')} is my cousin, and I would sooner break my bow than loose an arrow at ${name('Wisp')}.`, { loving: 0.6, stressed: 0.5 })],
	Cade: [lived((name) => `I forged ${name('Brune')}'s sword myself, folded a hundred times, and it has never failed in a fight.`, { happy: 0.6, loving: 0.3 })],
	Flint: [lived((name) => `${name('Dusk')} found me starving in a gutter and gave me a blade and a name.`, { loving: 0.7, happy: 0.3 })],
};

/**
 * A fighter in the temple at map cell `x`, `z`, with `equip` in hand: Dawn's party on the west half, Dusk's on the
 * east. A captain keeps its own laws; a unit defends on its own (`roleRoutine`) whenever its captain has issued it
 * nothing: it holds its line and blocks, and attacks only on its orders.
 */
function fighter(id:string, role:'Captain' | 'Witch' | 'Knight' | 'Archer' | 'Blade', meshID:string, x:number, z:number, hp:number, equip:string[]):SceneCharacter {
	const dawn = x < 32;
	const mind = role === 'Captain' ? { tags: ['Captain', 'Healer'], laws: CAPTAIN_LAWS } : { tags: [role], kit: ROLE_KITS[role], routine: roleRoutine(role) };
	const body = { meshID, cell: [x, z] as [number, number], yaw: dawn ? -Math.PI / 2 : Math.PI / 2, equip, hp, team: dawn ? DAWN_COLORS : DUSK_COLORS };
	return { id, ...mind, of: dawn ? 'DawnParty' : 'DuskParty', body, memories: LIVES[id] ?? [] };
}

/**
 * Each party starts in its colonnade a couple of paces behind its places by the sanctum's gap: Dawn in the west, Dusk in
 * the east. The sanctum and its dais lie between them.
 */
const CHARACTERS:SceneCharacters = [
	fighter('Dawn', 'Captain', 'Shaman', 22, 16, 12, ['shaman_staff']),
	fighter('Cinder', 'Witch', 'Witch', 23, 19, 12, STAFF),
	fighter('Brune', 'Knight', 'KnightMale', 24, 14, 28, SWORD),
	fighter('Wisp', 'Archer', 'Scout', 23, 12, 12, BOW),
	fighter('Cade', 'Blade', 'Blacksmith', 24, 17, 20, SWORD),
	fighter('Dusk', 'Captain', 'Robe', 41, 16, 12, ['shaman_staff']),
	fighter('Nyx', 'Witch', 'Sorceress', 40, 19, 12, STAFF),
	fighter('Helms', 'Knight', 'KnightFemale', 39, 14, 28, SWORD),
	fighter('Ash', 'Archer', 'Rogue', 40, 12, 12, BOW),
	fighter('Flint', 'Blade', 'VillagerMale', 39, 17, 20, SWORD),
];

/** A party of the scene: its collective's id and spec, and the name the player sees for it. */
interface Party {
	id:string;
	name:string;
	spec:CollectiveSpec<GameObject>;
}

/**
 * A party of the characters, led by its captain, who sounds as its `manner` says: the captain's own, since a party speaks as
 * whoever commands it, so one who takes over after it falls speaks for itself.
 */
function party(id:string, name:string, traits:string[], manner:string):Party {
	const units = mapValues(mindsOf(CHARACTERS, id), (spec) => spec.tags?.includes('Captain')
		? { ...spec, identity: { role: 'Commander', traits }, memories: [...spec.memories ?? [], voice(manner)] }
		: spec);
	return {
		id,
		name,
		spec: {
			// Its commander plans when its watches say something changed; its units' System One picks each swing.
			mind: { model: 'quick' },
			watchesWritable: false,
			pinnedWatches: PARTY_WATCHES,
			pinnedSightFocus: ['isHurt(it)'],
			kit: FIGHT,
			commander: Object.keys(units).find((unit) => units[unit].tags?.includes('Captain'))!,
			memories: [partyStory(id, units)],
			goals: PARTY_GOALS,
			characters: units,
		},
	};
}

const DAWN = party('DawnParty', 'Dawn', ['booming', 'boastful', 'warm', 'stubbornly optimistic', 'captain'], 'I am Dawn, and I fight like a bonfire: loud, hot, and impossible to ignore. I bellow orders as if the whole ruin were my audience and I call my units by name, always as if they were the finest soldiers alive. I brag before a charge and laugh at a wound, even my own. I never admit a fight is lost; a setback is only a bad morning. I lecture Dusk across the sanctum like an old rival I secretly respect.');
const DUSK = party('DuskParty', 'Dusk', ['sardonic', 'theatrical', 'gloating', 'ruthless', 'captain'], 'I am Dusk, and I love the sound of my own voice. I narrate the fight like a cruel play and I am the villain who enjoys it: every order comes with a sneer, a taunt or a sly joke at the enemy\'s expense. I name each unit I send like I am casting them in a tragedy, and I gloat over every kill and mock every miss, theirs and mine. I flatter my units when they please me and pity them when they fail. I trade barbs with Dawn across the sanctum, because I cannot let that sunrise-worshipping loudmouth have the last word.');

const PARTIES = [DAWN, DUSK];

/** Farther from the fight outranks. Healer, archer, mage, swordsman, tank. */
const COMMAND_RANK = ['Knight', 'Blade', 'Witch', 'Archer', 'Healer'] as const;

function roleRank(tags:string[]):number {
	let best = 0;
	for (const tag of tags) {
		const short = tag.includes(':') ? tag.slice(tag.indexOf(':') + 1) : tag;
		const at = COMMAND_RANK.indexOf(short as typeof COMMAND_RANK[number]);
		if (at >= 0) {
			best = Math.max(best, at + 1);
		}
	}
	return best;
}

function livingCommand(host:GameHost, id:string):boolean {
	return isLiving(findObject(host.world, id));
}

/** When the commander has fallen, the farthest living role takes command. */
function succeedCommand(host:GameHost, party:Collective<GameObject>):void {
	if (party.commander && livingCommand(host, party.commander.id)) {
		return;
	}
	let best:{ character:Character<GameObject>; rank:number } | undefined;
	for (const character of party.characters) {
		if (!livingCommand(host, character.id)) {
			continue;
		}
		const rank = roleRank(character.tags);
		if (!best || rank > best.rank) {
			best = { character, rank };
		}
	}
	if (!best) {
		return;
	}
	party.commander = best.character;
	best.character.replaceProgram();
}

/** Everyone at the fight's walk, every tick: nothing else sets it, and nothing is kept. */
function paceCombat(host:GameHost):void {
	for (const go of host.world.objects) {
		const motor = go.getComponent(CharacterMotor);
		if (motor) {
			motor.maxSpeed = FIGHT_WALK;
		}
	}
}

function livingOf(host:GameHost, party:Party):GameObject[] {
	const out:GameObject[] = [];
	for (const { id } of host.arc?.collective(party.id)?.characters ?? []) {
		const go = findObject(host.world, id);
		if (isLiving(go)) {
			out.push(go);
		}
	}
	return out;
}

function hopWin(host:GameHost, winners:GameObject[], party:Party):void {
	host.sceneState().bargainDone = true;
	host.world.setMessage(`${party.name} holds the colonnade`);
	for (const go of winners) {
		host.arc?.abortArc(idOf(go));
		go.getOrAddComponent(Celebrating).celebrateFor(48);
	}
	const queue = host.arc?.queue;
	queue?.setAiOn(party === DAWN ? DUSK.id : DAWN.id, false);
	queue?.ensure(party.id, { rethinks: false, skipMajor: true });
	queue?.abortThought(party.id);
	const winner = host.arc?.collective(party.id);
	if (!winner) {
		return;
	}
	winner.replaceProgram();
	// The fight is over: no more orders, and nothing that wakes a captain for a fight.
	winner.kit = { verbs: ['say', 'wait'], tools: [] };
	// What it was told for the fight would only have it write orders it can no longer give.
	winner.mind.settings.verbInstructions = 'The fight is over and you won. You can only speak or wait.';
	winner.mind.settings.arcExample = 'say("It is done.")';
	winner.persona.watches = {};
	winner.persona.pinnedWatches = {
		approaching: 'hasHeard || some(others.filter(u => u is "Player").nearby().approaching())',
		given: 'count(me.inventory) > count(prev.me.inventory)',
	};
	queue?.setWatches(party.id, winner.persona.watchList());
	winner.persona.goals = [{ text: 'You won. Stay. Speak when someone approaches or gives you something.', priority: 2 }];
	for (const character of winner.characters) {
		character.kit = winner.kit;
		character.replaceProgram();
	}
}

function tickFight(host:GameHost):void {
	if (!host.arc) {
		return;
	}
	paceCombat(host);
	if (host.sceneState().bargainDone) {
		return;
	}
	for (const { id } of PARTIES) {
		const party = host.arc.collective(id);
		if (party) {
			succeedCommand(host, party);
		}
	}
	const [dawn, dusk] = PARTIES.map((party) => livingOf(host, party));
	if (dawn.length > 0 && dusk.length === 0) {
		hopWin(host, dawn, DAWN);
	}
	else if (dusk.length > 0 && dawn.length === 0) {
		hopWin(host, dusk, DUSK);
	}
}

/**
 * One orb per fallen enemy, so the two sides race toward the middle: the fallen fill theirs, and the next orb fills as
 * the most hurt enemy still standing weakens.
 */
function fallenGoals(host:GameHost, foes:Party):HudGoal[] {
	const vitals = Object.keys(foes.spec.characters ?? {}).map((id) => findObject(host.world, id)?.getComponent(Vitals));
	const fallen = vitals.filter((v) => !v || v.hp <= 0).length;
	const next = Math.max(0, ...vitals.map((v) => (v && v.hp > 0 ? 1 - v.hp / v.maxHP : 0)));
	return vitals.map((v, i) => ({
		name: `Defeat ${i + 1} of ${vitals.length} ${foes.name} fighters`,
		progress: i < fallen ? 1 : i === fallen ? next : 0,
	}));
}

/** Each party's orbs fill as the other falls: Dawn's gold, Dusk's blue, each on the end its party stands on screen. */
function goals(host:GameHost):SceneGoals {
	const who = (party:Party):string[] => Object.keys(party.spec.characters ?? {});
	return {
		left: { color: 'gold', goals: fallenGoals(host, DUSK), who: who(DAWN) },
		right: { color: 'blue', goals: fallenGoals(host, DAWN), who: who(DUSK) },
	};
}

export const COMBAT:Scene = {
	id: 'combat',
	title: '5v5 Combat',
	blurb: 'Two squads of five. Each captain thinks; the rest follow orders.',
	look: GLEN_LOOK,
	music: HEROS_MIGHT,
	// A blade drawn through the air, rising to a ring and a spit of sparks.
	reveal: {
		swell: [
			{ kind: 'noise', cutoff: 2500, cutoffTo: 9000, filter: 'bandpass', q: 2, gain: 0.5 },
			{ kind: 'noise', cutoff: 7000, filter: 'highpass', gain: 0.25 },
		],
		bloom: [
			{ kind: 'noise', cutoff: 9000, cutoffTo: 5000, filter: 'highpass', gain: 0.4 },
			{ kind: 'crackle', rate: 140, cutoff: 7500, q: 1.5, gain: 0.3 },
		],
	},
	knowledge: COMBAT_KNOWLEDGE,
	healthBars: true,
	minimapFollow: true,
	player: { equip: ['iron_sword'] },
	chunks: COMBAT_CHUNKS,
	rooms: COMBAT_PLACES,
	characters: CHARACTERS,
	ravens: [{ x: 31.5, z: 3.5, yaw: 2.4 }, { x: 32.4, z: 4.1 }],
	// The middle of the 4×2 map: the sanctum and its dais.
	orbit: { x: 32, z: 16 },
	// Back far enough to see the temple whole, south of the dais.
	camera: { zoom: 20 },
	ambient: 'Two parties fight to the death in a ruined forest temple. No quarter.',
	keys: SWORD_KEYS,
	brief: `Dawn and Dusk are the two captains. Each leads a squad of five: a knight, a swordsman, an archer, a witch, and the captain, who also heals. Both squads start in the ruined temple's colonnades, each a few steps from its line by the sanctum, and hold their ground: nobody moves on the enemy or attacks until their captain orders it. On their own they only block, keep the back line back, and the captain heals.

A captain writes orders the squad keeps following, who to hit and who stays back, and standing rules for the whole fight, and changes those orders as the fight moves. The usual way a side wins is the knight and the swordsman hold the nearest enemies, the archer and the witch shoot from behind them, and the captain stays clear and heals.

If a captain dies, someone else in the squad takes over. It ends when one squad is gone.`,
	// Once it is won only being spoken to or given something wakes a mind: a line ending must not lead to the next line.
	hooks: { tick: tickFight, goals, mayThink: (h, m, reason) => !h.sceneState().bargainDone || reason === ThoughtReason.Watch },
	direct: (host, director) => director
		// A captain stays where its doctrine and its own laws keep it: a line to its units reaches those in earshot.
		.withWorldVerbs({ groupWalk: (character) => character.collective?.commander !== character })
		.withMOBA(fightVerbs(host))
		// This scene's own line: Knight and Blade on the nearest enemy, the rest behind them.
		.withVerbs((v) => v.add('rank', { runner: Character, handler: (call) => doRank(host, call) }))
		.onCommanderVacant((party) => succeedCommand(host, party))
		// Each of its own side is marked; its commander's roster says who is in reach of whose attack (`getReach`).
		.withSight({ limit: 16, look: (body, only) => markSides(host, body, lookWorld(body, host.scene.ambient, host, only)) })
		.withNames(seenInFight)
		// What each fighter lived stirs as it sees old friends and foes across the line, and shows in its face and voice.
		.withFeelings()
		.withMind({
			reasoningInstructions: { off: NO_REASONING },
			verbInstructions: `${DEFAULT_VERB_INSTRUCTIONS} ${FIGHT_DOCTRINE}`,
			arcExample: FIGHT_EXAMPLE,
		})
		.withChoose({ sortBy: focusFirst(host) })
		// A scout told to think for itself does so on the parties' quick model, two at most at once.
		.withOwnMind({ mind: { model: 'quick' }, most: 2 })
		// Characters run the programs their commander issues them: their role's attack among them.
		.withDefaultKit({ verbs: [...FIGHT.verbs, 'protect', 'block', ...Object.keys(ATTACKS)], tools: [] })
		.addCollective(DAWN.id, DAWN.spec)
		.addCollective(DUSK.id, DUSK.spec),
};
