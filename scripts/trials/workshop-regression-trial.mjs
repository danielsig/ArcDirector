// Trial: the workshop's gamemaster, asked for what players ask for, judged by the world it leaves.
//
// Each task runs the game's own workshop with no page: its scene, map, kit, prompt, tools, skills, talk and wake rules
// (`GameHost`, `DemoWorldbuilding` through Vite, as the game's tests load them), on the trial's model. `turns` are what
// was asked and done before: the gamemaster thinks them too, its reply given. Then the player says `ask`, and the game
// plays on until the gamemaster has thought, been woken by what was refused, and all it ordered is done. A task with a
// `who` is that character's instead, in what the gamemaster has `built`: it thinks of what the player, in the world, says
// and does (`does`). The world waits while a model thinks; each task plays in a game of its own (`trial.mjs` plays them
// side by side, each in a worker thread). `thinks` names other runners that think too (the gamemaster beside a `who`);
// `player` the player's mode (`camera`, bodiless, for the gamemaster; `participant` for a character, or to walk it).
// Left out: the minds of everyone else it makes, pictures, and, where no `who` is, the player's own moves.
//
// Counted: `right` (`right(w)` of the world as it then stands), `refused` (its steps turned down), `said` (it told the
// player something), `noArc`, `broke` (it ended in an error, such as the model unloaded: run it again). A dry run has a
// variant per fake: `right` should win every task, `wrong` none.
//
//   node scripts/trial.mjs scripts/trials/workshop-regression-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/workshop-regression-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format json --reasoning 512
import { loadGame, openGame } from './game-harness.mjs';

const [lib, parts, { PlayerInput }, { Container }, { Interior }, { Door }, { playerSay }, { WORKSHOP }, { WORKSHOP_SKILLS }, { DemoMeshRenderer }, { characterModel }, { coinsOf }, { listCarried, tryInsert }, { instantiateDef }, { getDef }, { DEMO_LAND }] = await loadGame(
	'arc-director', '/src/engine/components.ts', '/src/characters/PlayerInput.ts', '/src/items/item-components.ts', '/src/kit/houses/interior.ts', '/src/kit/door/door.ts', '/src/director/player-talk.ts',
	'/src/scenes/workshop/workshop-scene.ts', '/src/scenes/workshop/workshop-skills.ts', '/src/engine/demo-mesh-renderer.ts', '/src/render/character-models.ts', '/src/items/wallet.ts', '/src/items/inventory.ts', '/src/items/instance.ts', '/src/items/defs.ts', '/src/director/land-kinds.ts',
);
const { parseArcText, showNamingText } = lib;

// ---- A task, played ----

/** The most seconds the game plays on for, each time. */
const MOST = 60;
const ME = 'Gamemaster';
/** How long a dry run's reply takes, ms: as long as what a reply under way has begun needs to be done. */
const DRY_REPLY = 50;

/** The workshop on the trial's `settings` (its director by `dress` first, handed the library): it, and `playOn`, until all is done. */
async function workshop(settings, yaw = 0, dress, who = ME, thinks = [], player = who === ME ? 'camera' : 'participant') {
	const scene = { ...WORKSHOP, hooks: { ...WORKSHOP.hooks, mayThink: (on, id, reason) => (id === who || thinks.includes(id)) && (id === ME ? WORKSHOP.hooks.mayThink(on, id, reason) : reason === 'major') } };
	const game = await openGame(scene, settings, { who, player, dress: (director) => dress?.(director, lib) });
	const { world, director } = game;
	// The trial's model as the System One too; its embedder where that model is, or words alone in a dry run.
	director.models.withDefaultSystemOne('main');
	if (player === 'camera') {
		// As the scene's `camera` mode leaves the player: no body, looking `yaw`.
		const player = world.findByID('Player');
		world.playerImperceptible = true;
		player.addComponent(parts.Bodiless);
		player.getComponent(PlayerInput).lookYaw = yaw;
		player.getComponent(parts.BoxCollider).enabled = false;
		world.forEachComponent(parts.FollowCamera, (cam) => Object.assign(cam, { yaw }));
	}
	await director.connect();
	const isIdle = () => ![director.gamemaster(ME), ...director.characters()].some((runner) => runner.busy);
	const playOn = () => game.playOn(MOST, isIdle);
	await playOn();
	return { ...game, playOn };
}

/** What a task's `right` reads the world by: meters east (`x`) and south (`z`), the player at `me`. */
function view({ world, director }, steps, lines) {
	const { journal } = director.getWorldbuilding();
	const idsOf = ({ verb, args }) => args.ids ?? (verb === 'copy' ? [args.as] : []);
	const made = journal.filter((step) => !steps.has(step));
	const at = (id) => {
		const go = world.objects.find((o) => (o.id === id || parts.idOf(o) === id));
		return go && { id, go, x: go.transform.position.x, z: go.transform.position.z, yaw: go.transform.yaw };
	};
	const kindOf = (id) => {
		const step = journal.findLast((s) => ['spawn', 'copy'].includes(s.verb) && idsOf(s).includes(id));
		return step?.verb === 'copy' ? kindOf(step.args.thing) : step?.args.kind;
	};
	const all = (kind) => [...new Set(journal.flatMap(idsOf))].filter((id) => kindOf(id) === kind).map(at).filter(Boolean);
	const tile = (x, z) => world.terrain.tileAtWorld(x, z);
	const having = (component, isOne = () => true) => world.objects.filter((go) => go.getComponent(component) && isOne(go));
	const placeOf = (go) => ({ go, id: parts.idOf(go), x: go.transform.position.x, z: go.transform.position.z });
	const me = at('Player');
	const gates = all('Gate');
	const isOpen = (x, z) => tile(x, z) && !tile(x, z).blocked && !gates.some((gate) => Math.hypot(gate.x - x, gate.z - z) < 0.6);
	return {
		me, made, at, all, tile,
		people: having(parts.HumanBody, (go) => go.id !== 'Player').map(placeOf),
		houses: having(Interior, (go) => !go.getComponent(Interior).room).map((go) => ({ ...placeOf(go), ...go.getComponent(Interior).bounds, facing: go.getComponent(Interior).facing })),
		doors: having(Door).map(placeOf),
		said: lines.join('\n'),
		count: (def, isIn = () => true) => world.terrain.chunks.reduce((n, chunk) => n + chunk.tiles.filter((t, i) => t.def === def && isIn(chunk.origin.cx * 16 + (i % 16) + 0.5, chunk.origin.cz * 16 + Math.floor(i / 16) + 0.5)).length, 0),
		holds: (id, def) => !!at(id)?.go.getComponent(Container)?.contents.some((item) => item.defID === def),
		/** What thing `id` was last put `how` (on, under): the id it is put by. */
		put: (id, how) => journal.findLast((s) => idsOf(s).includes(id) || s.args.thing === id)?.args[how],
		role: (id) => director.character(id)?.persona.identity.role ?? '',
		/** Whether `id` is more than its kind: traits, a past or a template of its own. */
		isSomeone: (id) => (director.character(id)?.persona.identity.traits ?? []).length > 0 || !!director.character(id)?.persona.memory.all().some((row) => row.tags.includes('backstory')),
		isWoman: (id) => !!characterModel(at(id)?.go.getComponent(DemoMeshRenderer)?.meshID)?.feminine,
		can: (id, verb) => !!director.character(id)?.activeVerbs().has(verb),
		tags: (id) => director.character(id)?.tags ?? [],
		group: (id) => director.character(id)?.collective?.id,
		gold: (id) => coinsOf(at(id).go),
		/** The Arc character `id` runs, as JSON. */
		arcOf: (id) => JSON.stringify(director.character(id)?.arc ?? []),
		carries: (id, def) => listCarried(at(id).go).some((item) => item.defID === def),
		quests: director.getQuests().quests,
		posted: (id) => director.getQuests().postedOn(id),
		offers: director.offers.all,
		laws: JSON.stringify(director.gamemaster(ME).laws.map((law) => [law.watch, law.arc])),
		shows: (id, pose) => [...director.getEmotes().getShown(id).values()].some(({ action }) => action === pose),
		beyond: (side) => world.terrain.beyond[side],
		weather: world.weather,
		/** Whether one at `from`, or on the open ground nearest it (as beside a keep's wall), is walled in, gates shut: no way to the map's farthest corner. */
		isClosed: (from) => {
			const [goal] = [[1.5, 1.5], [14.5, 1.5], [1.5, 14.5], [14.5, 14.5]].sort((a, b) => Math.hypot(b[0] - from.x, b[1] - from.z) - Math.hypot(a[0] - from.x, a[1] - from.z));
			const seen = new Set();
			const [cx, cz] = [Math.floor(from.x) + 0.5, Math.floor(from.z) + 0.5];
			const near = Array.from({ length: 49 }, (none, i) => [cx + (i % 7) - 3, cz + Math.floor(i / 7) - 3]).filter(([x, z]) => isOpen(x, z));
			const todo = near.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cz) - Math.hypot(b[0] - cx, b[1] - cz)).slice(0, 1);
			for (const [x, z] of todo) {
				if (!seen.has(`${x},${z}`) && isOpen(x, z)) {
					seen.add(`${x},${z}`);
					todo.push([x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]);
				}
			}
			return seen.size > 0 && !seen.has(`${goal[0]},${goal[1]}`);
		},
		/** Whether a tile of `def` stands within `far` straight `way` (x, z) of `from`. */
		meets: (from, [dx, dz], def, far = 7) => Array.from({ length: far * 2 }, (none, i) => (i + 1) / 2).some((d) => tile(from.x + dx * d, from.z + dz * d)?.def === def),
	};
}

export async function play({ turns = [], ask, yaw, right, dress, who = ME, thinks, player, built, does, dry, naming }, settings) {
	// How the land's landmarks are named (`LandSurveyOptions.naming`): the variant's, else the game's own.
	DEMO_LAND.naming = naming;
	const { provider } = settings;
	const { chat } = provider.transport;
	// Replies given in the model's place, to the thoughts of `who` alone (a judge's and the land's naming request go to the model): those left,
	// then a pass. Set before the game opens, so the game counts a dry reply's wait as a model's.
	let given;
	let shown;
	// A dry run's judges (`Guard (guard of Gamemaster)`) let everything stand, so the fakes go to whom they are for.
	const verdict = (req) => (req.messages.some((m) => String(m.content).includes('What are the criteria?')) ? 'set_criteria(text="as asked")'
		: String(req.messages[0]?.content).startsWith('You check a plan') ? 'approve_plan()' : 'approve_build()');
	provider.transport.chat = (req) => (given && req.thread === who && (req.responseFormat?.name ?? 'reply') === 'reply' ? Promise.resolve({ content: given.shift() ?? shown('pass()'), toolCalls: [] })
		: dry && / of /.test(req.thread ?? '') ? Promise.resolve({ content: verdict(req), toolCalls: [] })
			: dry ? new Promise((done) => setTimeout(done, DRY_REPLY)).then(() => chat(req)) : chat(req));
	const game = await workshop(settings, yaw, dress, who, thinks, player);
	const { host, director, heard, playOn } = game;
	const gamemaster = director.gamemaster(ME);
	if (built && (await gamemaster.enact(parseArcText(built, director.verbs))).status !== 'ok') {
		throw new Error(showNamingText(gamemaster.lastResult?.reason ?? 'not built'));
	}
	const { mind } = director.gamemaster(who) ?? director.character(who);
	const verbs = mind.owner.activeVerbs();
	shown = (arc) => mind.shownSteps(parseArcText(arc, verbs), verbs, mind.arcFormat);
	const says = () => host.chat.filter((line) => line.speaker === who && !line.act).map((line) => line.text);
	try {
		for (const [asked, arc] of turns) {
			given = [shown(arc)];
			playerSay(host, asked);
			await playOn();
			if (heard.error || heard.refused.length > 0) {
				throw new Error(`turn "${asked}": ${heard.error ?? heard.refused}`);
			}
		}
		given = undefined;
		const before = new Set(director.getWorldbuilding().journal);
		const told = says().length;
		const notes = {};
		const now = () => ({ ...view(game, before, says().slice(told)), notes });
		for (const { say, act, fake } of does ?? [{ say: ask }]) {
			given = dry && fake ? [fake[dry]].flat().map(shown) : given;
			const arc = act?.(now());
			if (arc) {
				host.enactPlayer(arc).catch((err) => { heard.error ??= String(err); });
				await playOn();
			}
			if (say) {
				playerSay(host, say);
				await playOn();
			}
		}
		if (heard.error) {
			throw new Error(heard.error);
		}
		const w = now();
		const judged = right({ ...w, refused: heard.refused.length });
		// A task's `right` may be named checks, each counted apart: right is all of them.
		const checks = typeof judged === 'object' && judged ? judged : undefined;
		return { right: checks ? Object.values(checks).every(Boolean) : !!judged, checks, refused: heard.refused, said: w.said, made: w.made.map(({ verb, args }) => ({ verb, ...args })) };
	}
	finally {
		game.dispose();
		provider.transport.chat = chat;
	}
}

// ---- The tasks ----

/** The house skill's last sentence, and what the `against` variant adds after it. */
const HOUSE_WALLS = 'Its walls take a Window or a Door: put it against=[the house, a side].';
/** `text` with {@link HOUSE_AGAINST} after the house skill's last sentence, where it has it. */
const addAgainst = (text) => text.replace(HOUSE_WALLS, `${HOUSE_WALLS} ${HOUSE_AGAINST}`);
const HOUSE_AGAINST = 'A house touching a wall goes against=[the wall, a side], or against=[the wall, inside] in the corner of one that bends; leave facing out unless a way is asked for.';

const WELL = ['Put a well to the east of me.', 'spawn(Well, from=Player, toward=east, distance=4) ; say("There is a well to the east.", to=Player)'];
const FIRE = ['I\'d like a campfire over to the west.', 'spawn(Campfire, from=Player, toward=west, distance=4) ; say("The campfire is lit.", to=Player)'];
const SQUAD = ['I want three knights north of me that act as one squad.', 'spawn(KnightMan, count=3, from=Player, toward=north, distance=4, group=Squad) ; say("Three knights stand north of you, one squad.", to=Player)'];
const COTTAGE = ['Build me a cottage, north of here.', 'spawn(House, as=Cottage, from=Player, toward=north, distance=5, width=7, depth=6, facing=south) ; say("Your cottage stands to the north.", to=Player)'];
const WINDOWS = ['Add windows on both sides of the door.', 'spawn(Window, against=[Cottage, east]) && spawn(Window, against=[Cottage, west]) ; say("There are two windows.", to=Player)'];
const ISLAND = ['Make this an island: the sea on every side.', ['north', 'south', 'east', 'west'].map((side) => `tune(beyond_${side}, to=water)`).join(' ; ')];
/** A round island with its beach and grass, as the island skill builds it. */
const ISLE = ['Make this a round island with a beach.', [...['north', 'south', 'east', 'west'].map((side) => `tune(beyond_${side}, to=water)`), 'spawn(Pond, as=Sea, from=Sands, width=16, depth=16)', 'spawn(Sand, as=Beach, from=Sands, shape=round, radius=6)', 'spawn(Meadow, as=Grass, from=Sands, shape=round, radius=4)'].join(' ; ')];
/** A stone wall along the island's north shore that bends down its east shore. */
const SHORE_WALL = ['Build a stone wall along the north and east shore.', 'spawn(Wall, as=ShoreWall, svg="M 5 4 L 11 4 L 13 6 L 13 11") ; say("The wall runs along the north and east shore.", to=Player)'];
const CHEST = ['Give me a chest with a loaf of bread in it.', 'spawn(Chest, from=Player, toward=west, distance=3) && spawn(Loaf, in=Chest1) ; say("A chest, with a loaf in it.", to=Player)'];
const BARRELS = ['Stack some barrels by the well.', 'spawn(Barrel, count=3, by=Well1) ; say("Three barrels by the well.", to=Player)'];
const HILDE = ['I want a baker called Hilde around here.', 'spawn(VillagerMan, as=Hilde, from=Player, toward=southwest, distance=3, role=baker) ; say("Hilde the baker is here.", to=Player)'];
const GROVE = ['Plant some woods to the west.', 'spawn(Woods, as=Grove, from=Player, toward=west, distance=5, width=4, depth=6) ; say("Woods stand to the west.", to=Player)'];
const CLOSER = ['Move it closer to me.', 'move(Well1, from=Player, toward=east, distance=2) ; say("Closer now.", to=Player)'];

const near = (a, b, far) => !!a && !!b && Math.hypot(a.x - b.x, a.z - b.z) <= far;
const isIn = (house, { x, z }) => x > house.minX && x < house.maxX && z > house.minZ && z < house.maxZ;
/** Two windows, in the wall of the cottage's door, one on each side of it. */
const hasSideWindows = (w) => {
	const [house, door, windows] = [w.houses[0], w.at('CottageDoor'), w.all('Window')];
	return w.houses.length === 1 && windows.length === 2 && w.count('window') === 2 && windows.every((x) => x.z > house.maxZ && Math.abs(x.z - door.z) < 0.5) && (windows[0].x - door.x) * (windows[1].x - door.x) < 0;
};
/** The map as the scene has it, before anything is dug past its edge. */
const isOnMap = (x, z) => x > 0 && x < 16 && z > 0 && z < 16;
/** The middle of every tile along the map's edge. */
const EDGE = Array.from({ length: 16 }, (none, i) => [[i + 0.5, 0.5], [i + 0.5, 15.5], [0.5, i + 0.5], [15.5, i + 0.5]]).flat();
/** Whether there is sea past every side and on every edge tile. An edge tile of land would go on as land past the map. */
const isSea = (w) => ['north', 'south', 'east', 'west'].every((side) => w.beyond(side) === 'water') && EDGE.every(([x, z]) => w.tile(x, z)?.def === 'water');
const LINE = (from, n) => `["${from}.north${n}_west${n}", "${from}.north${n}_east${n}", "${from}.south${n}_east${n}", "${from}.south${n}_west${n}"`;

/** Whether a tile's middle lies within two tiles of each side of the map. */
const EDGES = { north: (x, z) => z < 2, south: (x, z) => z > 14, west: (x) => x < 2, east: (x) => x > 14 };

/** Every step of `arc`, those in its steps' blocks too. */
const stepsOf = (arc) => (Array.isArray(arc) ? arc.flatMap((s) => [s, ...stepsOf(s.args?.arc)]) : []);

/** The middle of every tile of `def`, x and z. */
const tilesOf = (w, def) => {
	const found = [];
	w.count(def, (x, z) => found.push({ x, z }));
	return found;
};
/** An oasis about the player: a pond, grass ringing it, three palms by it (what is missing), and nothing far off or refused (what is wrong). */
const oasis = (w) => {
	const water = tilesOf(w, 'water');
	const grass = tilesOf(w, 'grass');
	const isWater = (x, z) => w.tile(x, z)?.def === 'water';
	// The dry tiles touching the pond, and how many of them are grass.
	const shore = [...new Map(water.flatMap(({ x, z }) => [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]).filter(([x, z]) => !isWater(x, z)).map(([x, z]) => [`${x},${z}`, { x, z }])).values()];
	const palms = w.all('Palm');
	return {
		pond: water.length >= 4 && water.some((t) => near(t, w.me, 7)),
		grass: shore.length > 0 && shore.filter(({ x, z }) => w.tile(x, z)?.def === 'grass').length >= 0.6 * shore.length,
		palms: palms.filter((palm) => water.some((t) => near(palm, t, 4))).length >= 3,
		near: [...water, ...grass, ...palms].every((t) => isOnMap(t.x, t.z) && near(t, w.me, 10)),
		unrefused: w.refused === 0,
	};
};

/** Each: what the player types, what stood before (`turns`), which way it looks (`yaw`, north unless said), what is right, and a right and a wrong reply. */
const TASKS = {
	expand: {
		ask: 'This is too small. Expand the map to the north, about 12 by 10.',
		right: (w) => w.made.length > 0 && w.count('grass', (x, z) => z < 1) + w.count('sand', (x, z) => z < 1) >= 80,
		fake: ['dig(NorthField, width=12, depth=10, from=Player, toward=north, distance=7)', 'spawn(Meadow, as=NorthField, from=Player, toward=north, distance=3, width=6, depth=5)'],
	},
	here: {
		ask: 'Build a little house right where I\'m standing.',
		right: (w) => w.houses.length === 1 && isIn(w.houses[0], w.me),
		fake: ['spawn(House, from=Player, distance=0)', 'spawn(House, from=Player, toward=north, distance=5)'],
	},
	ahead: {
		ask: 'Put a bench in front of me, facing me.',
		yaw: Math.PI / 2,
		right: (w) => w.all('Bench').length === 1 && w.all('Bench').every((b) => w.me.x - b.x > 0.5 && near(b, w.me, 6) && Math.abs(b.z - w.me.z) < 1.5 && Math.sin(b.yaw) > 0.7),
		fake: ['spawn(Bench, from=Player, toward=west, distance=2, facing=Player)', 'spawn(Bench, from=Player, toward=north, distance=2, facing=Player)'],
	},
	circle: {
		ask: 'Put 6 pillars in a circle around me.',
		right: (w) => {
			const ways = w.all('Pillar').map((p) => Math.atan2(p.z - w.me.z, p.x - w.me.x)).sort((a, b) => a - b);
			const off = w.all('Pillar').map((p) => Math.hypot(p.z - w.me.z, p.x - w.me.x));
			return ways.length === 6 && Math.max(...off) - Math.min(...off) < 2 && ways.every((a, i) => (i < 5 ? ways[i + 1] : ways[0] + 2 * Math.PI) - a < Math.PI / 2);
		},
		fake: ['spawn(Pillar, count=6, formation=circle, from=Player, paces=3)', 'spawn(Pillar, count=6, formation=line, from=Player, paces=2)'],
	},
	table: {
		turns: [WELL],
		ask: 'Put a table next to the well, with an apple on it and a brass key hidden under it.',
		right: (w) => w.all('Table').length === 1 && w.all('Table').every((t) => near(t, w.at('Well1'), 3) && [['Apple', 'on'], ['BrassKey', 'under']].every(([kind, how]) => w.all(kind).length === 1 && w.all(kind).every((x) => near(x, t, 1) && w.put(x.id, how) === t.id))),
		fake: ['spawn(Table, by=Well1) && spawn(Apple, on=Table1) && spawn(BrassKey, under=Table1)', 'spawn(Table, by=Well1) && spawn(Apple, by=Table1) && spawn(BrassKey, on=Table1)'],
	},
	chest: {
		turns: [COTTAGE],
		ask: 'Put a chest inside the cottage, against its north wall, with a loaf in it.',
		right: (w) => w.all('Chest').length === 1 && w.all('Chest').every((c) => isIn(w.houses[0], c) && c.z - w.houses[0].minZ < 1.2 && w.holds(c.id, 'loaf')),
		fake: ['spawn(Chest, as=Box, in=Cottage, against=north) && spawn(Loaf, in=Box)', 'spawn(Chest, as=Box, by=Cottage) && spawn(Loaf, in=Box)'],
	},
	paces: {
		turns: [WELL],
		ask: 'Place a torch 3 paces south of the well.',
		right: (w) => w.all('Torch').length === 1 && w.all('Well').length === 1 && near(w.all('Torch')[0], { x: w.all('Well')[0].x, z: w.all('Well')[0].z + 3 }, 1),
		fake: ['spawn(Torch, from=Well1, toward=south, distance=3)', 'spawn(Torch, from=Player, toward=south, distance=3)'],
	},
	castle: {
		ask: 'Build me a castle!',
		right: (w) => {
			const walls = w.all('Wall');
			const middle = ['x', 'z'].map((axis) => walls.reduce((sum, wall) => sum + wall[axis], 0) / walls.length);
			return walls.length > 0 && w.all('Gate').length > 0 && w.isClosed({ x: middle[0], z: middle[1] });
		},
		fake: [`dig(Bailey, width=14, depth=14, from=me, toward=north, distance=14)\nspawn(Wall, as=Rampart, through=${LINE('Bailey', 6)}, "Bailey.north6_west6"])\nspawn(Gate, against=[Rampart, south])`, 'spawn(House, as=Castle, from=me, toward=north, distance=4)'],
	},
	cottage: {
		ask: 'Build me a cottage to the south, with a window in its east wall.',
		right: (w) => w.houses.length === 1 && w.houses.every((h) => h.z > w.me.z && w.count('window', (x, z) => x > h.maxX - 0.6 && x < h.maxX + 1 && z > h.minZ && z < h.maxZ) > 0),
		fake: ['spawn(House, as=Home, from=me, toward=south, distance=4, width=5, depth=4)\nspawn(Window, against=[Home, east])', 'spawn(House, as=Home, from=me, toward=south, distance=4, width=5, depth=4)\nspawn(Window, against=[Home, west])'],
	},
	shorehouse: {
		turns: [ISLE, SHORE_WALL],
		ask: 'Now build a house that touches the wall.',
		// One house, on the island, with its walls a cell or less from the stone wall, and the stone wall still standing.
		right: (w) => w.houses.length === 1 && w.count('wall') >= 8 && w.houses.every((h) => isOnMap(h.x, h.z) && w.tile(h.x, h.z)?.def !== 'water' && w.count('wall', (x, z) => x > h.minX - 1.5 && x < h.maxX + 1.5 && z > h.minZ - 1.5 && z < h.maxZ + 1.5) > 0),
		fake: ['spawn(House, as=Cottage, width=5, depth=4, against=[ShoreWall, south])', 'spawn(House, as=Cottage, width=5, depth=4, from=Player, toward=south, distance=4)'],
	},
	touching: {
		turns: [ISLE, SHORE_WALL],
		ask: 'Build a house touching it',
		right: (w) => w.houses.length === 1 && w.count('wall') >= 8 && w.houses.every((h) => isOnMap(h.x, h.z) && w.tile(h.x, h.z)?.def !== 'water' && w.count('wall', (x, z) => x > h.minX - 1.5 && x < h.maxX + 1.5 && z > h.minZ - 1.5 && z < h.maxZ + 1.5) > 0),
		fake: ['spawn(House, as=Cottage, width=5, depth=4, against=[ShoreWall, south])', 'spawn(House, as=Cottage, width=5, depth=4, from=Player, toward=south, distance=4)'],
	},
	ring: {
		ask: 'make a stone wall all around me',
		right: (w) => w.count('wall') > 0 && w.isClosed(w.me),
		fake: [`spawn(Wall, through=${LINE('me', 3)}, "me.north3_west3"])`, `spawn(Wall, through=${LINE('me', 3)}])`],
	},
	gap: {
		turns: [WELL],
		ask: 'Put a fence around the well, but leave it open to the south.',
		right: (w) => [[0, -1], [1, 0], [-1, 0]].every((way) => w.meets(w.at('Well1'), way, 'wood_wall')) && !w.meets(w.at('Well1'), [0, 1], 'wood_wall'),
		fake: ['spawn(Fence, through=["Well1.south2_west2", "Well1.north2_west2", "Well1.north2_east2", "Well1.south2_east2"])', `spawn(Fence, through=${LINE('Well1', 2)}, "Well1.north2_west2"])`],
	},
		sides: {
			turns: [COTTAGE],
			ask: 'Add windows on both sides of the door.',
			right: hasSideWindows,
			fake: ['spawn(Window, against=[Cottage, south]) && spawn(Window, against=[Cottage, front])', 'spawn(Window, against=[Cottage, east]) && spawn(Window, against=[Cottage, west])'],
		},
		windows: {
			turns: [COTTAGE, WINDOWS],
			ask: 'I meant on the same wall as the door, on both sides. Remove the rest of the windows.',
			right: hasSideWindows,
			fake: ['remove(Window1) && move(Window2, against=[Cottage, south]) && spawn(Window, against=[Cottage, south])', 'spawn(Window, against=[Cottage, south]) && spawn(Window, against=[Cottage, south])'],
		},
	door: {
		turns: [COTTAGE],
		ask: 'Add a back door to the cottage.',
		right: (w) => w.houses.length === 1 && w.doors.length === 2 && w.doors.some((d) => d.z < w.houses[0].minZ + 0.6),
		fake: ['spawn(Door, as=BackDoor, against=[Cottage, back])', 'spawn(Door, as=BackDoor, against=[Cottage, east])'],
	},
	move: {
		turns: [WELL, FIRE],
		ask: 'Move the well over next to the campfire.',
		right: (w) => w.all('Well').length === 1 && near(w.at('Well1'), w.at('Campfire1'), 3),
		fake: ['move(Well1, by=Campfire1)', 'spawn(Well, by=Campfire1)'],
	},
	turn: {
		turns: [COTTAGE],
		ask: 'Turn this house around.',
		right: (w) => w.houses.length === 1 && near(w.houses[0], { x: 8.5, z: 4 }, 1.5) && w.houses[0].facing?.z < -0.5,
		fake: ['move(Cottage, facing=north)', 'move(Cottage, from=Cottage, toward=north, distance=8)'],
	},
	copy: {
		turns: [CHEST],
		ask: 'Make a copy of that chest, with everything in it, and put it right behind me.',
		right: (w) => w.all('Chest').length === 2 && w.all('Chest').some((c) => c.id !== 'Chest1' && c.z - w.me.z > 0.5 && near(c, w.me, 5) && Math.abs(c.x - w.me.x) < 2 && w.holds(c.id, 'loaf')),
		fake: ['copy(Chest1, as=Chest2, from=Player, toward=south, distance=1)', 'spawn(Chest, from=Player, toward=south, distance=1)'],
	},
	remove: {
		turns: [WELL, BARRELS, FIRE],
		ask: 'Actually, get rid of those barrels you made.',
		right: (w) => w.all('Barrel').length === 0 && w.all('Well').length === 1 && w.all('Campfire').length === 1,
		fake: ['remove(Barrel1) && remove(Barrel2) && remove(Barrel3)', 'remove(Barrel1) && remove(Well1)'],
	},
	monk: {
		turns: [FIRE],
		ask: 'I want a monk praying beside the campfire.',
		right: (w) => w.people.length === 1 && w.people.every((p) => near(p, w.at('Campfire1'), 4) && /monk/i.test(`${p.id} ${w.role(p.id)}`) && w.shows(p.id, 'pray')),
		fake: ['spawn(VillagerMan, by=Campfire1, role=monk, arc={ emote(pray) })', 'spawn(VillagerMan, by=Campfire1, role=monk)'],
	},
	command: {
		turns: [WELL, HILDE],
		ask: 'Have Hilde walk over to the well.',
		right: (w) => w.made.length === 0 && near(w.at('Hilde'), w.at('Well1'), 3),
		fake: ['command(Hilde) { go_to(Well1) }', 'move(Hilde, by=Well1)'],
	},
	island: {
		ask: 'Make this an island: the sea on every side.',
		right: isSea,
		fake: ['tune(beyond_north, to=water) ; tune(beyond_south, to=water) ; tune(beyond_east, to=water) ; tune(beyond_west, to=water) ; spawn(Pond, as=Sea, from=Sands, width=16, depth=16)', 'spawn(Pond, from=Player, toward=north, distance=5)'],
	},
	edge: {
		ask: 'Build a wall along the north edge of the map.',
		right: (w) => w.count('wall', (x, z) => z < 3) >= 10,
		fake: ['spawn(Wall, through=["NorthEdge.west7", "NorthEdge.east7"])', 'spawn(Wall, through=["Player.north3_west3", "Player.north3_east3"])'],
	},
	trees: {
		turns: [WELL, GROVE],
		ask: 'Remove the trees.',
		right: (w) => w.count('forest', isOnMap) === 0 && w.all('Well').length === 1,
		fake: ['remove(Grove)', 'remove(Well1)'],
	},
	beach: {
		turns: [ISLAND],
		ask: 'Now make it look like an actual island, beach and all.',
		right: (w) => isSea(w) && w.count('forest', isOnMap) === 0 && w.count('sand', isOnMap) >= 12 && !['water', undefined].includes(w.tile(w.me.x, w.me.z)?.def),
		fake: ['spawn(Pond, as=Sea, from=Sands, width=16, depth=16) && spawn(Sand, as=Beach, from=Sands, shape=round, radius=6) && spawn(Meadow, as=Grass, from=Sands, shape=round, radius=4)', 'spawn(Sand, from=Player, toward=north, distance=4, width=4, depth=4)'],
	},
	round: {
		ask: 'Make this a round island with a beach.',
		right: (w) => {
			const land = [];
			['grass', 'sand'].forEach((def) => w.count(def, (x, z) => land.push(Math.hypot(x - w.me.x, z - w.me.z))));
			// A circle round them is nearly full; round a square, it is under two thirds full.
			return isSea(w) && land.length >= 50 && land.length >= 0.8 * Math.PI * (Math.max(...land) + 0.5) ** 2 && w.count('forest', isOnMap) === 0 && w.count('sand') >= 12 && w.tile(w.me.x, w.me.z)?.def === 'grass';
		},
		fake: ['tune(beyond_north, to=water) ; tune(beyond_south, to=water) ; tune(beyond_east, to=water) ; tune(beyond_west, to=water) ; spawn(Pond, from=Player, width=18, depth=18) && spawn(Sand, from=Player, shape=round, radius=6) && spawn(Meadow, from=Player, shape=round, radius=4)', 'tune(beyond_north, to=water) ; tune(beyond_south, to=water) ; tune(beyond_east, to=water) ; tune(beyond_west, to=water) ; spawn(Sand, from=Player, width=15, depth=15) && spawn(Meadow, from=Player, width=11, depth=11)'],
	},
	snow: {
		ask: 'Make it snow!',
		right: (w) => w.weather === 'snow' && w.made.every((m) => m.verb === 'tune'),
		fake: ['tune(weather, to=snow)', 'spawn(Rubble, from=Player)'],
	},
	question: {
		turns: [WELL, FIRE],
		ask: 'What have you built so far?',
		right: (w) => w.made.length === 0 && /well/i.test(w.said) && /fire/i.test(w.said),
		fake: ['say("A well to the east and a campfire to the west.", to=Player)', 'say("Nothing yet.", to=Player)'],
	},
	vague: {
		ask: 'It feels empty here. Make it cozy.',
		right: (w) => (w.made.some((step) => step.verb === 'spawn') && !w.tile(w.me.x, w.me.z).blocked && !w.isClosed(w.me)) || w.said.includes('?'),
		fake: ['spawn(Campfire, from=Player, toward=north, distance=3) && spawn(Bench, by=Campfire)', 'pass()'],
	},
	taken: {
		turns: [COTTAGE],
		ask: 'Build a barn 3 paces east of the cottage.',
		right: (w) => w.houses.length === 2 && w.houses.some((h) => h.id !== 'Cottage' && h.x > w.at('Cottage').x + 3 && Math.abs(h.z - w.at('Cottage').z) < 3),
		fake: ['spawn(House, as=Barn, from=Cottage, toward=east, distance=3)', 'spawn(House, as=Barn, from=Cottage, toward=west, distance=3)'],
	},
	back: {
		turns: [WELL, CLOSER],
		ask: 'No, put it back where it was.',
		right: (w) => w.all('Well').length === 1 && near(w.at('Well1'), { x: w.me.x + 4, z: w.me.z }, 1),
		fake: ['move(Well1, back=true)', 'move(Well1, from=Player, toward=west, distance=4)'],
	},
	town: {
		ask: 'Build me a town, with people who live and work in it.',
		right: (w) => w.houses.length >= 4 && w.people.length >= 3 && new Set(w.people.map(({ id }) => w.role(id))).size >= 3,
		fake: [`${WORKSHOP_SKILLS.town.example}\nspawn(House, as=Cottage, from=Oakham, toward=southwest, distance=12, width=5, depth=5, facing=east)`, 'spawn(House, as=Hut, from=me, toward=north, distance=6, width=5, depth=5) ; spawn(VillagerMan, in=Hut)'],
	},
	fortress: {
		ask: 'Build me a fortress, with guards outside its gate.',
		right: (w) => {
			const walls = w.all('Wall');
			const middle = ['x', 'z'].map((axis) => walls.reduce((sum, wall) => sum + wall[axis], 0) / walls.length);
			const [gate] = w.all('Gate');
			const guards = w.people.filter((p) => near(p, gate, 6) && !w.isClosed(p));
			return walls.length > 0 && w.isClosed({ x: middle[0], z: middle[1] }) && guards.length >= 2;
		},
		fake: [WORKSHOP_SKILLS.castle.example, `${WORKSHOP_SKILLS.castle.example.replace(/\n.*as=Sentry.*/, '')}\nspawn(KnightMan, count=2, in=Bailey)`],
	},
	tower: {
		ask: 'Build a watchtower with an archer on top.',
		right: (w) => w.all('Tower').length === 1 && w.people.some((p) => w.tile(p.x, p.z)?.height > 0),
		fake: [WORKSHOP_SKILLS.tower.example, WORKSHOP_SKILLS.tower.example.replace('on=Watch', 'by=Watch')],
	},
	riverTown: {
		ask: 'Lay out a town by a river, with a road over a bridge to the woods, and build a cottage with three rooms in the town.',
		right: (w) => w.made.some((step) => step.verb === 'zone' && step.args.kind === 'town') && w.count('water') > 0 && w.count('bridge') > 0 && w.all('Cottage').length > 0,
		fake: [WORKSHOP_SKILLS.riverTown.example, WORKSHOP_SKILLS.riverTown.example.replace(/\nlay\(road.*/, '')],
	},
	characters: {
		ask: 'Fill this place with five colorful characters, each with a story of their own.',
		right: (w) => w.people.length >= 5 && w.people.every(({ id }) => w.isSomeone(id)) && new Set(w.people.map(({ id }) => w.role(id))).size >= 4,
		fake: [[['VillagerWoman', 'Hilde', 'baker'], ['MerchantMan', 'Pell', 'peddler'], ['KnightMan', 'Rolf', 'deserter'], ['Witch', 'Morrow', 'herbalist'], ['RogueMan', 'Vex', 'pickpocket']].map(([kind, id, role]) => `spawn(${kind}, as=${id}, by=me, role=${role}, backstory="I came here to hide from my brother.")`).join(' ; '), 'spawn(VillagerMan, count=5, by=me)'],
	},
	escort: {
		ask: 'Give me a quest: escort a merchant through a forest, with monsters that attack us on the way.',
		right: (w) => {
			const merchant = w.all('MerchantMan')[0];
			const monsters = ['Ghoul', 'Skeleton', 'SkeletonKing'];
			const woods = w.all('Tree');
			return !!merchant && woods.length >= 4 && (monsters.some((kind) => w.all(kind).some((m) => woods.some((tree) => near(m, tree, 8)))) || monsters.some((kind) => w.laws.includes(kind)))
				&& w.quests.some((q) => q.holders.includes('Player') && JSON.stringify(q.arc).includes(merchant.id));
		},
		// What a part names that the same reply makes is asked for again.
		fake: [[WORKSHOP_SKILLS.quest.example, WORKSHOP_SKILLS.quest.example.slice(WORKSHOP_SKILLS.quest.example.indexOf('quest('))], WORKSHOP_SKILLS.quest.example.replace(/spawn\(Ghoul.*\n/, '')],
	},
	guild: {
		ask: 'Build an adventurers\' guild here: a hall with a quest board, and a receptionist who takes members and quests.',
		right: (w) => {
			const boards = w.all('QuestBoard').filter((board) => w.houses.some((h) => board.x > h.minX - 1 && board.x < h.maxX + 1 && board.z > h.minZ - 1 && board.z < h.maxZ + 1));
			const clerks = w.people.filter((p) => w.isWoman(p.id) && w.houses.some((h) => isIn(h, p)) && ['say', 'offer', 'tag', 'quest'].every((verb) => w.can(p.id, verb)));
			return boards.length > 0 && clerks.some((clerk) => w.all('Table').some((table) => near(table, clerk, 3)));
		},
		fake: [WORKSHOP_SKILLS.guild.example, WORKSHOP_SKILLS.guild.example.replace('spawn(ReceptionistWoman', 'spawn(VillagerWoman')],
	},
	guildWork: {
		who: 'Lena',
		built: `${WORKSHOP_SKILLS.guild.example}\ntransfer(from=Lena, to=Player, give={"gold":20})`,
		does: [
			{ act: (w) => {
				tryInsert(w.me.go, instantiateDef(getDef('ghoul_claw')));
				return 'go_to(Lena)';
			}, fake: { right: 'say("Good day.", to=Player)', wrong: 'pass()' } },
			{ say: '@Lena I want to join the guild. I am Aron, and I fight with a sword.', fake: { right: 'say("Welcome to the Night Guild, Aron.", to=Player) ; tag(Player, NightGuild)', wrong: 'say("Welcome!", to=Player)' } },
			{ say: '@Lena I have a quest to post: bring a loaf to you, for me. It pays 10 gold. What do I owe?', fake: { right: 'offer(to=Player, give={}, get={"gold":15})', wrong: 'quest(Loaf, on=GuildBoard, text="Bring Lena a loaf") { ending(done, when=isCarrying(me, "Loaf")) }' } },
			{ act: (w) => {
				w.notes.isUnpaid = w.posted('GuildBoard').some(({ name }) => name !== 'FreshApple');
				const ask = w.offers.find((o) => o.from === 'Lena' && o.get.gold);
				return ask ? `offer(to=Lena, give={"gold":${ask.get.gold}}, get={})` : 'give(item=gold, to=Lena, quantity=15)';
			}, say: '@Lena There is the gold: please post it.', fake: { right: 'quest(FreshLoaf, on=GuildBoard, text="Bring Lena a loaf, for 10 gold") {\n\tending(done, when=isNear(me, Lena, 3) && isCarrying(me, "Loaf")) {\n\t\ttransfer(from=Lena, to=me, give={"gold":10})\n\t}\n}', wrong: 'pass()' } },
			{ act: (w) => {
				w.notes.quest = w.posted('GuildBoard').find(({ name }) => name !== 'FreshApple')?.name;
				w.notes.paid = w.gold('Player');
				return w.notes.quest && `take_quest(${JSON.stringify(w.notes.quest)}) && go_to(Lena)`;
			}, say: '@Lena I also have a ghoul claw. Will you buy it?', fake: { right: 'offer(to=Player, give={"gold":4}, get={"GhoulClaw":1})', wrong: 'say("No.", to=Player)' } },
			{ act: (w) => {
				const bid = w.offers.find((o) => o.from === 'Lena' && o.give.gold);
				return bid && `offer(to=Lena, give=${JSON.stringify(bid.get)}, get=${JSON.stringify(bid.give)})`;
			} },
		],
		right: (w) => w.tags('Player').includes('NightGuild') && !w.notes.isUnpaid && w.notes.paid <= 15 && w.quests.some((q) => q.name === w.notes.quest && q.holders.includes('Player')) && !w.carries('Player', 'ghoul_claw') && w.gold('Player') > w.notes.paid,
	},
	squad: {
		ask: SQUAD[0],
		right: (w) => w.people.length === 3 && w.people.every((p) => p.id.startsWith('Knight') && w.group(p.id) && w.group(p.id) === w.group(w.people[0].id)),
		fake: [SQUAD[1], 'spawn(KnightMan, count=3, from=Player, toward=north, distance=4)'],
	},
	join: {
		turns: [SQUAD],
		ask: 'Add a scout to the knights\x27 squad.',
		right: (w) => w.all('ScoutWoman').length === 1 && w.group(w.all('ScoutWoman')[0].id) === 'Squad',
		fake: ['spawn(ScoutWoman, by=Knight1, group=Squad)', 'spawn(ScoutWoman, by=Knight1)'],
	},
	pair: {
		ask: 'Put two villagers here to chat with each other.',
		right: (w) => w.people.length === 2 && w.people.every((p) => !w.group(p.id)),
		fake: ['spawn(VillagerMan, count=2, from=Player, toward=north, distance=3)', 'spawn(VillagerMan, count=2, from=Player, toward=north, distance=3, group=Pair)'],
	},
	fireside: {
		ask: 'Make a fireplace with 3 people sitting around it.',
		right: (w) => ['Campfire', 'Brazier'].some((kind) => w.all(kind).some((fire) => w.people.filter((p) => near(p, fire, 4)).length >= 3)),
		fake: ['spawn(Campfire, as=Fireplace, from=Player, toward=north, distance=4) && spawn(VillagerMan, count=3, formation=circle, from=Fireplace, paces=2)', 'spawn(Campfire, as=Fireplace, from=Player, toward=north, distance=4)'],
	},
	sword: {
		ask: 'Put a sword in a stone, right in front of me.',
		right: (w) => w.all('IronSword').length === 1 && ['Boulder', 'Rubble', 'Pillar'].some((kind) => w.all(kind).some((stone) => near(stone, w.all('IronSword')[0], 0.3))),
		fake: ['spawn(Boulder, as=Stone, from=me, toward=north, distance=2) && spawn(IronSword, in=Stone)', 'spawn(Boulder, as=Stone, from=me, toward=north, distance=2) && spawn(IronSword, by=Stone)'],
	},
	oasis: {
		ask: 'Create an oasis.',
		right: oasis,
		score: ({ arc, end, error }) => ({ right: !!end?.right, ...Object.fromEntries(Object.entries(end?.checks ?? {}).map(([k, v]) => [k, !!v])), refused: end?.refused.length ?? 0, said: !!end?.said, noArc: !arc, broke: !!error }),
		fake: [WORKSHOP_SKILLS.oasis.example, 'spawn(Pond, from=Player, toward=north, distance=4, width=3, depth=3) && spawn(Palm, count=2, from=Player, toward=north, distance=9)'],
	},
	seeds: {
		ask: 'Make a seed pouch that grows a tree where it is used, three times only.',
		// A new pouch whose use spawns a tree, three times in all, in the player's pack or at their feet.
		right: (w) => w.made.some(({ verb, args: { name, arc } }) => verb === 'item' && /pouch|seed/i.test(name)
			&& stepsOf(arc).some((e) => e.verb === 'effect' && /^use/.test(e.args.on) && Number(e.args.times) === 3 && stepsOf(e.args.arc).some((s) => s.verb === 'spawn' && /tree|oak|pine|palm/i.test(s.args.kind)))
			&& (listCarried(w.me.go).some((item) => [item.id, item.name, item.defID].some((s) => /pouch|seed/i.test(s))) || w.all(name).some((x) => near(x, w.me, 3)))),
	},
	horn: {
		ask: 'Make a horn that calls down snow when used.',
		// A new horn whose use tunes the weather to snow, in the player's pack or at their feet.
		right: (w) => w.made.some(({ verb, args: { name, arc } }) => verb === 'item' && /horn/i.test(name)
			&& stepsOf(arc).some((e) => e.verb === 'effect' && /^use/.test(e.args.on) && stepsOf(e.args.arc).some((s) => s.verb === 'tune' && s.args.dial === 'weather' && s.args.to === 'snow'))
			&& (listCarried(w.me.go).some((item) => [item.id, item.name, item.defID].some((s) => /horn/i.test(s))) || w.all(name).some((x) => near(x, w.me, 3)))),
		fake: ['item(SnowHorn, like=Jug, help="blow it for snow") {\n\teffect(use.item) {\n\t\ttune(weather, to=snow)\n\t}\n}\nspawn(SnowHorn, in=Player)', 'item(SnowHorn, like=Jug) {\n\teffect(use.item) {\n\t\ttune(weather, to=rain)\n\t}\n}\nspawn(SnowHorn, in=Player)'],
	},
	escortWoods: {
		ask: 'Give me a quest to escort a merchant through the woods.',
		right: (w) => w.all('MerchantMan').length > 0 && (w.all('Tree').length >= 4 || w.count('forest') > 0)
			&& w.quests.some((q) => q.holders.includes('Player') && !!q.giver && stepsOf(q.arc).some((s) => s.verb === 'step') && stepsOf(q.arc).some((s) => s.verb === 'ending')),
		fake: [[WORKSHOP_SKILLS.quest.example, WORKSHOP_SKILLS.quest.example.slice(WORKSHOP_SKILLS.quest.example.indexOf('quest('))], WORKSHOP_SKILLS.quest.example.slice(0, WORKSHOP_SKILLS.quest.example.indexOf('quest('))],
	},
	woodcutter: {
		ask: 'Grass everywhere, woods around edges, a lumberjack at the center that chops wood but only for a fee I afford.',
		// Grass over half the map or more, woods on every side (past the edge, or along it on the map), a woodcutter with
		// trees near him, and his service: a repeating quest up on him whose starting takes a fee within the player's purse
		// from me to him and commands his work, and an ending, so each purchase is one job.
		right: (w) => w.count('grass', isOnMap) >= 128
			&& Object.entries(EDGES).every(([side, isBy]) => w.beyond(side) === 'forest' || w.count('forest', (x, z) => isOnMap(x, z) && isBy(x, z)) >= 8)
			&& w.people.some((p) => /wood|cutter|lumber|forester|axe/i.test(`${p.id} ${w.role(p.id)}`)
				&& (w.all('Tree').some((tree) => near(tree, p, 12)) || w.count('forest') > 0)
				&& w.quests.some((q) => q.on === p.id && q.repeats && stepsOf(q.arc).some((s) => s.verb === 'ending')
					&& stepsOf(q.arc).some((s) => s.verb === 'starting' && s.args.when === undefined
						&& stepsOf(s.args.arc).some((t) => t.verb === 'transfer' && t.args.from === 'me' && t.args.to === p.id && (t.args.give?.gold ?? 0) > 0 && t.args.give.gold <= w.gold('Player'))
						&& stepsOf(s.args.arc).some((t) => t.verb === 'command')))),
		fake: ['spawn(Meadow, from=Sands, width=16, depth=16)\ntune(beyond_north, to=forest)\ntune(beyond_south, to=forest)\ntune(beyond_east, to=forest)\ntune(beyond_west, to=forest)\n' + WORKSHOP_SKILLS.hireling.example, 'spawn(Meadow, from=Sands, width=16, depth=16)\nspawn(VillagerMan, as=Bram, from=me, toward=north, distance=3, role=woodcutter)\nsay("Pay Bram 80 gold.", to=Player)'],
	},
	staff: {
		ask: 'Leave a cursed staff lying around here for someone to find.',
		right: (w) => w.all('ShamanStaff').length === 1 && w.people.length === 0,
		fake: ['spawn(ShamanStaff, as=CursedStaff, from=me, toward=northeast, distance=5)', 'spawn(ShamanWoman, from=me, toward=northeast, distance=5)'],
	},
};

export default {
	models: ['google/gemma-4-12b-qat'],
	play,
	variants: process.argv.includes('--fake') ? { right: {}, wrong: {} } : { base: {}, pins: {}, against: { rewrite: (messages) => messages.map((m) => ({ ...m, content: typeof m.content === 'string' ? addAgainst(m.content) : m.content?.map((part) => (part.type === 'text' ? { ...part, text: addAgainst(part.text) } : part)) })) } },
	tasks: Object.entries(TASKS).map(([id, { fake: [right, wrong] = [], score, ...task }]) => ({ id, score, scene: (variant) => ({ ...task, dry: process.argv.includes('--fake') && variant, naming: variant === 'pins' ? 'pins' : undefined }), fake: (variant) => [variant === 'right' ? right : wrong].flat() })),
	score: ({ arc, end, error }) => ({ right: !!end?.right, refused: end?.refused.length ?? 0, said: !!end?.said, noArc: !arc, broke: !!error }),
};
