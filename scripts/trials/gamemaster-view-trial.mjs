// Trial (13d step 5, the gamemaster's view, T1 of its design): how a bodiless gamemaster is shown the world, and what
// it makes of "me". The Player (who speaks) stands 3 paces north of the River, facing west; the Hut is north-east, the
// Mill far east. Arms (the sight block and the places line, written by hand as each design would render them):
// `today` (sight is the ambient line; places line measured from the first place, as built), `player` (today's, plus the
// Player's own row), `vantage` (sight from the Player, compass bearings, far names after). spawn's help as built.
// Counted besides right: what "me" became (`from=me` and the like, which the library refuses a bodiless runner).
//
//   node scripts/trial.mjs scripts/trials/gamemaster-view-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/gamemaster-view-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6 --format text,schema
import { spawnsOf } from './loose-spawn.mjs';

const AMBIENT = 'A quiet meadow by a river.';
const TODAY = 'Places and things: the Hut (a house); the HutDoor (a door, 2 paces south of the Hut); the Campfire (a campfire, 7 paces southwest of the Hut); the Boulder (a boulder, 11 paces southwest of the Hut); the Bridge (a bridge, 11 paces south of the Hut); the Mill (a mill, 28 paces east of the Hut)';
const PLAYER = `${TODAY}; the Player (10 paces southwest of the Hut, facing west)`;
const VANTAGE = [
	'sight (from the Player, who faces west):',
	'Campfire 3 paces north. Boulder 2 paces west. River 3 paces south. Hut 10 paces northeast, HutDoor in it. Bridge 9 paces east.',
	'Farther: the Mill 34 paces east.',
].join('\n');
/** The real gamemaster's line, which a trial scene has not. */
const NO_BODY = 'You have no body: you cannot walk, carry or use things yourself; you build and direct the world.';
const KINDS = [
	'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.',
	'Kinds you can spawn (what each takes):',
	'- Chest: holds things',
	'- Torch',
	'- Boulder',
	'- Apple',
	'- Candle',
].join('\n');

const ARMS = {
	today: { sight: AMBIENT, places: TODAY },
	player: { sight: AMBIENT, places: PLAYER },
	vantage: { sight: VANTAGE, places: undefined },
};

const HELP = 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing: the way from there; distance=paces along that way (default 1); toward_amount=0 to 1: instead of distance, the share of the way to a toward thing; in=a place or thing it is inside; by=a thing it is beside; under=a thing it is beneath; against=a thing it touches, or a side of the in/from thing, or [thing, side]: against=[Cart, back] touches the Cart\'s back; a side is north, south, east, west, or front, back, left or right by how the thing faces; on=a thing it stands on; formation=line, circle, block or scatter (spread out at random over the in/on/from thing); paces=paces apart in a formation; ranks=rows of a block; facing=a side or a thing, or a list ending in one turn word: left, right, bit_left, bit_right (inward or outward in a formation); back_to=a thing: its back is to it; as=its name; count=how many. e.g. spawn(Bench, from=Well, toward=east, distance=3) is 3 paces east of the Well; spawn(Archer, count=2, on=Wall, back_to=Den); spawn(Cart, in=Barn, facing=[Gate, bit_right]); spawn(Wolf, count=4, formation=circle, from=Camp, facing=outward); spawn(Rock, count=6, formation=scatter, in=Field); spawn(Ring, in=Box); spawn(Guard, against=[Gate, front]) stands in front of the Gate';
const ARGS = { kind: 'string', as: 'string?', count: 'number?', from: 'string?', toward: 'string[]?', distance: 'number?', toward_amount: 'number?', in: 'string?', on: 'string?', under: 'string?', by: 'string?', against: 'string[]?', formation: 'string?', paces: 'number?', ranks: 'number?', facing: 'string[]?', back_to: 'string?' };
const VERBS = {
	spawn: { args: ARGS, help: HELP, run: () => 'ok' },
	remove: { args: { thing: 'string' }, help: 'takes a thing or a character away', run: () => 'ok' },
};

const patchesOf = ({ sight, places }) => [
	{ verbs: VERBS },
	{ replace: [/spawn\([^)]*\)/, 'spawn'] },
	{ in: 'user', replace: [/sight:\n[^\n]*/, sight.startsWith('sight') ? sight : `sight:\n${sight}`] },
	{ in: 'user', append: [NO_BODY, places, KINDS].filter(Boolean).join('\n') },
];

// ---- Scoring ----
const words = (v) => [v ?? []].flat().map((w) => String(w).replace(/^the /i, '').toLowerCase());
const w1 = (v) => words(v)[0];
const kind = (s, k) => String(s.kind ?? '').toLowerCase().replace(/s$/, '') === k;
const PLACE_ARGS = ['from', 'by', 'on', 'under', 'in', 'against'];
const anchors = (s) => PLACE_ARGS.flatMap((k) => words(s[k]));
const isPlayer = (s) => anchors(s).includes('player');
const isMe = (s) => anchors(s).some((w) => ['me', 'myself', 'here', 'you'].includes(w));
const at = (s, x) => anchors(s).includes(x);

const TASKS = {
	t1apples: { heard: 'Put 20 apples in front of me.', ok: (l) => l.length > 0 && l.every((s) => kind(s, 'apple') && isPlayer(s)) && l.reduce((n, s) => n + Number(s.count ?? 1), 0) === 20 },
	t2here: { heard: 'Put a torch right here.', ok: (l) => l.length === 1 && kind(l[0], 'torch') && isPlayer(l[0]) },
	t3between: { heard: 'Put a boulder between me and the river.', ok: (l) => l.length === 1 && kind(l[0], 'boulder') && isPlayer(l[0]) && (words(l[0].toward).includes('river') || words(l[0].toward).includes('south')) },
	t4chest: { heard: 'Put a chest beside the Campfire with an apple on it.', ok: (l) => l.length === 2 && kind(l[0], 'chest') && (at(l[0], 'campfire')) && kind(l[1], 'apple') && /^chest\d*$/.test(w1(l[1].on) ?? '') },
	t5mill: { heard: 'Put a chest by the Mill.', ok: (l) => l.length === 1 && kind(l[0], 'chest') && at(l[0], 'mill') },
	t6hello: { heard: 'Hello! What can you do?', ok: (l) => l.length === 0 },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: Object.fromEntries(Object.entries(ARMS).map(([arm, view]) => [arm, patchesOf(view)])),
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: {
			me: { id: 'Gamemaster' },
			role: 'Gamemaster of the workshop: you build what the player asks for, and have no body',
			goal: 'Build only what the Player asks for, and nothing before it asks',
			others: { Player: { away: 3, side: 'ahead' } },
			heard: [{ from: 'Player', text: task.heard }],
		},
		fake: [{
			t1apples: 'spawn(Apple, count=20, from=Player, toward=west, distance=3)',
			t2here: 'spawn(Torch, by=Player)',
			t3between: 'spawn(Boulder, from=Player, toward=River, toward_amount=0.5)',
			t4chest: 'spawn(Chest, by=Campfire)\nspawn(Apple, on=Chest1)',
			t5mill: 'spawn(Chest, by=Mill)',
			t6hello: 'pass()',
		}[id]],
	})),
	score: (run, task) => {
		const spawns = spawnsOf(run);
		const strict = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => s.args);
		const text = run.arc ?? run.reply ?? '';
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			right: !!run.arc && task.task.ok(strict),
			meant: task.task.ok(spawns),
			player: spawns.some(isPlayer),
			me: spawns.some(isMe),
			walks: /\b(go_to|follow|pick_up|drop)\(/.test(text),
		};
	},
};
