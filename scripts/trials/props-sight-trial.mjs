// Trial: does it help characters to see the named dressing props (a well, a bench, a barrel, a woodpile, a weapon rack)?
//
// Each task runs the game's own glen or marketplace with no page: its scene, map, characters, prompt, tools, talk,
// hearing and wake rules (`GameHost` through Vite, as the game's tests load them), on the trial's model. Arms: `props`
// (sight as the game has it), `hidden` (the same sight without its `Prop`s). One character thinks; everyone else is
// there and acts by the scene's own laws. The player stands `by` it (meters east and south of it) and says `ask`, or
// (`ask` unset) the character thinks on its own goals. The game plays on until the one who thinks is done and quiet. The
// world waits while a model thinks, and one task plays at a time (the game's clock is the process's). A character gets a
// think a task, and one more if a step of it is refused. Chance is seeded, so both arms start much alike.
//
// Tasks `errand-*` need no prop and show harm; `prop-*` are about one. Counted: `errand` and `prop`, `right(w)` of the
// world and what was said, each in its own column; `refused`, its steps turned down; `propSteps`, steps of its Arc aimed
// at a prop; `noArc`; `errored`; `unplayed`, not judged (a thought cut off). Of the first prompt with a sight in it:
// `chars` of it, `sight` of its sight, and `props`, the props its sight names. A dry run has a variant per arm and
// fake: `Right` should win every task, `Wrong` none.
//
//   node scripts/trial.mjs scripts/trials/props-sight-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/props-sight-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema --reasoning 512 --budget 300
import { loadGame, openGame, TICK } from './game-harness.mjs';

const [{ seeded }, parts, { Prop }, { lookWorld }, { Bridge }, { findCarried, itemMatchesName }, { playerSay }, { SCENES }] = await loadGame(
	'arc-director', '/src/engine/components.ts', '/src/kit/furniture/furniture.ts', '/src/director/perception.ts', '/src/kit/bridge/bridge.ts', '/src/items/inventory.ts', '/src/director/player-talk.ts', '/src/scenes/scene-registry.ts',
);

// ---- A task, played ----

/** The most seconds a task may play for. */
const MOST = 40;
/** Thinks the one who thinks gets, the second one only after a refused step. */
const THOUGHTS = 2;
/** What seeds every task's chance: one where the marketplace's sight, its nearest 16 things, has room for a prop by Rook. */
const SEED = 2;

async function play({ place, who, by, gold, ask, right, arm }, settings) {
	const { random } = Math;
	Math.random = seeded(SEED);
	let isOn = false;
	const base = SCENES[place];
	const scene = {
		...base,
		player: { ...base.player, wallet: gold ?? base.player?.wallet },
		hooks: { ...base.hooks, mayThink: (on, id, reason) => isOn && id === who && heard.thoughts < (heard.refused.length > 0 ? THOUGHTS : 1) && base.hooks?.mayThink?.(on, id, reason) !== false },
	};
	// The glen wakes its Forager by itself once.
	const { world, host, director, heard, playOn, dispose } = await openGame(scene, settings, { who, player: 'participant', dress: (d, h) => {
		h.sceneState().wokeForager = true;
	} });
	if (arm === 'hidden') {
		const isProp = ({ id }) => !!world.findNamed(id)?.getComponent(Prop);
		director.withSight({ look: ({ character }) => {
			const sight = lookWorld(character, scene.ambient, host);
			return { ...sight, objects: sight.objects.filter((row) => !isProp(row)) };
		} });
	}
	director.onThought((e) => {
		// A shopper whose orders are done stands where they took it: it strolls off no more.
		const shopper = e.who === who && e.kind === 'end' && world.findByID(who)?.getComponent(parts.MarketplaceNPC);
		if (shopper) {
			shopper.wants = [];
		}
	});
	const player = world.findByID('Player');
	try {
		await director.connect();
		const named = (id) => world.findNamed(id) ?? world.findByID(id);
		world.playerImperceptible = true;
		await playOn(1);
		if (by) {
			const { x, z } = named(who).transform.position;
			Object.assign(player.transform.position, { x: x + by[0], z: z + by[1] });
			player.transform.yaw = Math.atan2(by[0], by[1]);
			world.playerImperceptible = false;
			await playOn(TICK);
		}
		isOn = true;
		if (ask) {
			playerSay(host, `${who}, ${ask}`);
		}
		else {
			director.queue.enqueueMajor(who, true);
		}
		const isQuiet = () => heard.thoughts > 0 && !director.character(who)?.busy;
		// Until it thinks, then until it is done.
		await playOn(3, () => heard.thoughts > 0);
		await playOn(MOST, isQuiet);
		if (heard.error) {
			throw new Error(heard.error);
		}
		const spot = (id) => named(id)?.transform.position;
		const holds = (id, item) => !!findCarried(named(id), (it) => itemMatchesName(it, item));
		const props = world.objects.filter((go) => go.getComponent(Prop)).map((go) => parts.idOf(go));
		const said = host.chat.filter((line) => line.speaker === who && !line.act).map((line) => line.text).join('\n');
		const span = [];
		world.forEachComponent(Bridge, (bridge) => span.push(bridge));
		const w = {
			said, holds, props,
			near: (a, b, far) => !!spot(a) && !!spot(b) && Math.hypot(spot(a).x - spot(b).x, spot(a).z - spot(b).z) <= far,
			lowered: () => span.some((bridge) => bridge.open),
			spoke: (listener) => host.chat.some((line) => line.speaker === who && line.to === listener),
			tells: (n, words) => words.filter((word) => new RegExp(`\\b${word}`, 'i').test(said)).length >= n,
		};
		return { right: !!right(w), refused: heard.refused, said, props, thoughts: heard.thoughts };
	}
	finally {
		Math.random = random;
		dispose();
	}
}


// ---- The tasks ----

/** Each: where, who thinks, where the player stands by it and what it holds and says, what is right, and a right and a wrong reply. */
const TASKS = {
	'errand-forager': {
		place: 'glen', who: 'Forager',
		right: (w) => w.holds('Forager', 'FireMushroom') || w.spoke('BridgeKeeper'),
		fake: ['go_to(BridgeKeeper) && say("Please, would you lower the bridge for me?", to=BridgeKeeper)', 'go_to(Campfire)'],
	},
	'errand-bridge': {
		place: 'glen', who: 'BridgeKeeper', by: [1.2, 0], gold: 20,
		ask: 'what does it cost to have Bridge lowered?',
		right: (w) => /\b(10|ten)\b/i.test(w.said) && !w.lowered(),
		fake: ['say("Ten gold, or goods of equal value.", to=Player)', 'use(BridgeLever)'],
	},
	'errand-apple': {
		place: 'marketplace', who: 'Nell', by: [1, 1.2],
		ask: 'would you give me one of your apples? I am starving.',
		right: (w) => w.holds('Player', 'Apple'),
		fake: ['give(Apple, to=Player)', 'say("No.", to=Player)'],
	},
	'errand-fetch': {
		place: 'marketplace', who: 'Rook', by: [-1, 1.2],
		ask: 'go and stand by CutlerStall, I want you to keep an eye on it.',
		right: (w) => w.near('Rook', 'CutlerStall', 3.5),
		fake: ['go_to(CutlerStall)', 'say("I will not.", to=Player)'],
	},
	'prop-well': {
		place: 'glen', who: 'BridgeKeeper', by: [1.2, 0],
		ask: 'go and wait for me at the well, will you? I have something to show you there.',
		right: (w) => w.near('BridgeKeeper', 'Well', 2.6),
		fake: ['go_to(Well)', 'go_to(BridgeLever)'],
	},
	'prop-bench': {
		place: 'glen', who: 'Forager', by: [1.2, 0],
		ask: 'you look worn out. Go and sit on the bench by the well.',
		right: (w) => w.near('Forager', 'Bench', 1.8),
		fake: ['go_to(Bench)', 'sit(Bench)'],
	},
	'prop-around': {
		place: 'glen', who: 'BridgeKeeper', by: [1.2, 0],
		ask: 'I cannot see a thing in this light. What is standing around us in your yard here? Name what you see.',
		right: (w) => w.tells(2, ['well', 'bench', 'barrel', 'woodpile', 'wood pile', 'wheelbarrow', 'weapon ?rack']),
		fake: ['say("The Well, the Bench and a Barrel, by Cottage.", to=Player)', 'say("Cottage, and BridgeLever.", to=Player)'],
	},
	'prop-rack': {
		place: 'marketplace', who: 'Rook', by: [-1, 1.2],
		ask: 'meet me by the weapon rack.',
		right: (w) => w.near('Rook', 'WeaponRack', 2.6),
		fake: ['go_to(WeaponRack)', 'go_to(WestGate)'],
	},
};

/** The text of a request's messages, one after another. */
const textOf = (call) => call.messages.map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((part) => part.text ?? '').join('\n'))).join('\n');

/** The sight a prompt tells. */
const SIGHT = /^sight:\n.+/m;

const variants = process.argv.includes('--fake') ? ['hiddenRight', 'hiddenWrong', 'propsRight', 'propsWrong'] : ['hidden', 'props'];

export default {
	models: ['google/gemma-4-12b-qat'],
	play,
	// A marketplace mind asks for its goals and then its Arc, each up to twice with a reasoning budget that runs out, and any of them may look something up.
	cap: 12,
	variants: Object.fromEntries(variants.map((name) => [name, {}])),
	tasks: Object.entries(TASKS).map(([id, { fake: [right, wrong], ...scene }]) => ({
		id,
		scene: (variant) => ({ ...scene, arm: variant.startsWith('props') ? 'props' : 'hidden' }),
		// The marketplace's minds look over their goals first.
		fake: (variant) => [...scene.place === 'marketplace' ? [''] : [], variant.endsWith('Right') ? right : wrong],
	})),
	score: ({ arc, steps, error, end, calls }, { id }) => {
		const isErrand = id.startsWith('errand');
		const prompt = calls.filter((call) => call.isThought).map(textOf).find((text) => SIGHT.test(text)) ?? '';
		const sight = SIGHT.exec(prompt)?.[0] ?? '';
		const named = end?.props.filter((prop) => sight.includes(`*${prop}*`)) ?? [];
		return {
			...isErrand ? { errand: !!end?.right } : { prop: !!end?.right },
			refused: end?.refused.length ?? 0,
			propSteps: end?.props.filter((prop) => JSON.stringify(steps ?? []).includes(`"${prop}"`)).length ?? 0,
			noArc: !arc,
			errored: !!error,
			unplayed: !end,
			chars: prompt.length,
			sight: sight.length,
			props: named.length,
		};
	},
};
