// Trial (13d placement words): does a gamemaster use what the placement build would add to `spawn`'s help?
// - `front` / `back` (and `left` / `right`) as sides of a thing, by how it faces, besides the compass sides;
// - `in` taking a thing (a chest, a cabinet), not only a place;
// - a scattered formation, as `scatter` or `spread`.
// The library's real prompt; `spawn` and `command` are scene verbs, and a places section with facings is appended.
// Arms: `base` (the help as built), `fb` (+ front / back, in a thing, scatter), `fblr` (+ left / right), `spread`
// (fb with `spread` for `scatter`). The places line gives the Inn's and the Wagon's facing in every arm, so `base` can
// answer the side tasks with compass sides. Env: ARMS=base,fb limits the arms.
//
//   node scripts/trial.mjs scripts/trials/placement-words-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/placement-words-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6
import { spawnsOf } from './loose-spawn.mjs';

const PLACES = [
	'Places and things:',
	'- Fountain',
	'- Archway: 10 paces north of Fountain',
	'- Mill: 20 paces east of Fountain, facing south',
	'- Inn: building, 14 paces west of Fountain, its door facing east',
	'  - Counter',
	'  - Chest',
	'  - Cabinet',
	'- Wagon: 6 paces south of Fountain, facing west',
	'- Glade: 20 paces north of Fountain',
].join('\n');

// The help as the library renders it today (WorldbuildingFeature's meanings), verbatim.
const BUILT = 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing: the way from there; distance=paces along that way (default 1); toward_amount=0 to 1: instead of distance, the share of the way to a toward thing; in=a place it is inside; by=a thing it is beside; under=a thing it is beneath; against=a thing it touches, or a side of the in/from thing, or [thing, side]: against=[Cart, north] touches the Cart on its north side; on=a thing it stands on; formation=line, circle or block; paces=paces apart in a formation; ranks=rows of a block; facing=a side or a thing, or a list ending in one turn word: left, right, bit_left, bit_right (inward or outward in a formation); back_to=a thing: its back is to it; as=its name; count=how many; role=a character\'s role; traits=a character\'s traits; feeling=what a character feels at first; backstory=what a character remembers of its past; carrying=what a character carries, as {"Egg":12}; arc=the steps a character takes first, written in { }. e.g. spawn(Bench, from=Well, toward=east, distance=3) is 3 paces east of the Well; spawn(Archer, count=2, on=Wall, back_to=Den); spawn(Cart, in=Barn, facing=[Gate, bit_right]); spawn(Wolf, count=4, formation=circle, from=Camp, facing=outward)';

/** The built help with the three additions: sides by how a thing faces, `in` a thing, and a scattered formation. */
function grown({ sides, scatter }) {
	const swap = (text, a, b) => {
		if (!text.includes(a)) throw new Error(`not in the help: ${a}`);
		return text.replace(a, b);
	};
	let help = BUILT;
	help = swap(help, 'in=a place it is inside', 'in=a place or thing it is inside');
	help = swap(help, 'against=[Cart, north] touches the Cart on its north side',
		`against=[Cart, back] touches the Cart's back; a side is north, south, east, west, or ${sides} by how the thing faces`);
	help = swap(help, 'formation=line, circle or block', `formation=line, circle, block or ${scatter} (spread out at random over the in/on/from thing)`);
	help = swap(help, 'spawn(Wolf, count=4, formation=circle, from=Camp, facing=outward)',
		`spawn(Wolf, count=4, formation=circle, from=Camp, facing=outward); spawn(Rock, count=6, formation=${scatter}, in=Field); spawn(Ring, in=Box)`);
	return help;
}

const ARMS = {
	base: { help: BUILT, scatter: 'scatter' },
	fb: { help: grown({ sides: 'front or back', scatter: 'scatter' }), scatter: 'scatter' },
	fblr: { help: grown({ sides: 'front, back, left or right', scatter: 'scatter' }), scatter: 'scatter' },
	spread: { help: grown({ sides: 'front or back', scatter: 'spread' }), scatter: 'spread' },
	// Follow-up for "in front of X", which models wrote as in=X or on=X: fblr plus an example call, or plus a note.
	front_ex: { help: grown({ sides: 'front, back, left or right', scatter: 'scatter' }).replace('; spawn(Ring, in=Box)', '; spawn(Ring, in=Box); spawn(Guard, against=[Gate, front]) stands in front of the Gate'), scatter: 'scatter' },
	front_note: { help: grown({ sides: 'front, back, left or right', scatter: 'scatter' }).replace('by how the thing faces', 'by how the thing faces (in front of the Gate is against=[Gate, front], never in=Gate)'), scatter: 'scatter' },
};
const arms = process.env.ARMS ? process.env.ARMS.split(',') : Object.keys(ARMS);

const ARGS = { kind: 'string', as: 'string?', count: 'number?', from: 'string?', toward: 'string[]?', distance: 'number?', toward_amount: 'number?', in: 'string?', on: 'string?', under: 'string?', by: 'string?', against: 'string[]?', formation: 'string?', paces: 'number?', ranks: 'number?', facing: 'string[]?', back_to: 'string?', role: 'string?', traits: 'string[]?', feeling: 'string?', backstory: 'text?', carrying: 'bundle?', arc: 'arc?' };
const verbsOf = (arm) => ({
	spawn: { args: ARGS, help: ARMS[arm].help, run: () => 'ok' },
	command: { args: { who: 'string[]', arc: 'arc' }, help: 'they do these steps; who may be one or several: command(who=Odo, arc=go_to(target=Barn))', run: () => 'ok' },
});

// ---- Scoring ----
const SIDES = ['north', 'south', 'east', 'west', 'front', 'back', 'left', 'right'];
const words = (v) => [v ?? []].flat().map((w) => String(w).replace(/^the /i, '').replace(/'s$/i, '').toLowerCase());
const w1 = (v) => words(v)[0];
const isSide = (w) => SIDES.includes(w);
const kind = (s, k) => String(s.kind ?? '').toLowerCase().replace(/s$/, '') === k;
/** The side of `x` it stands at: against=[x, side], against=side with from/in/by=x, by=x or from=x with toward=side. */
function sideOf(s, x) {
	const a = words(s.against);
	if (a.length === 2 && a.includes(x)) return a.find(isSide);
	if (a.length === 1 && isSide(a[0]) && [s.from, s.in, s.by].some((v) => w1(v) === x)) return a[0];
	if (a.length === 1 && a[0] === x && isSide(w1(s.toward))) return w1(s.toward);
	if ((w1(s.by) === x || w1(s.from) === x) && words(s.toward).length === 1 && isSide(w1(s.toward))) return w1(s.toward);
	return undefined;
}
const formation = (s) => w1(s.formation);
/** Anchored on `x` by any of the place args. */
const at = (s, x) => [s.from, s.by, s.in, s.on, s.against].some((v) => words(v).includes(x));

const TASKS = {
	fb1front: { brief: 'Put a guard in front of the Inn.', ok: (s) => kind(s, 'guard') && ['front', 'east'].includes(sideOf(s, 'inn')) },
	fb2behind: { brief: 'Put a crate behind the Wagon.', ok: (s) => kind(s, 'crate') && ['back', 'east'].includes(sideOf(s, 'wagon')) && !s.on && !s.in },
	fb3left: { brief: 'Put a barrel at the Wagon\'s left side.', ok: (s) => kind(s, 'barrel') && ['left', 'south'].includes(sideOf(s, 'wagon')) && !s.on && !s.in },
	fb5mill: { brief: 'Post a sentry in front of the Mill.', ok: (s) => (kind(s, 'sentry') || kind(s, 'guard')) && ['front', 'south'].includes(sideOf(s, 'mill')) && !s.on && !s.in },
	fb6inn: { brief: 'Stack two barrels behind the Inn.', count: 2, ok: (s) => kind(s, 'barrel') && ['back', 'west'].includes(sideOf(s, 'inn')) && !s.on && !s.in },
	fb4north: { brief: 'Put a bench against the north side of the Wagon.', ok: (s) => kind(s, 'bench') && ['north', 'right'].includes(sideOf(s, 'wagon')) && !s.on },
	in1chest: { brief: 'Put a key in the Chest.', ok: (s) => kind(s, 'key') && w1(s.in) === 'chest' && !s.on },
	in2cabinet: { brief: 'Hide a letter inside the Cabinet.', ok: (s) => kind(s, 'letter') && w1(s.in) === 'cabinet' && !s.on },
	in3inn: { brief: 'Put a barrel in the Inn.', ok: (s) => kind(s, 'barrel') && w1(s.in) === 'inn' && !s.on },
	sc1rocks: { brief: 'Scatter five rocks around the Fountain.', count: 5, scatter: true, ok: (s) => kind(s, 'rock') && at(s, 'fountain') },
	sc2leaves: { brief: 'Strew a dozen leaves across the Glade.', count: 12, scatter: true, ok: (s) => (kind(s, 'leave') || kind(s, 'leaf')) && at(s, 'glade') },
	sc3cups: { brief: 'Set three cups here and there on the Counter.', count: 3, scatter: true, ok: (s) => kind(s, 'cup') && w1(s.on) === 'counter' },
	sc4line: { brief: 'Line up four guards by the Archway.', count: 4, ok: (s) => kind(s, 'guard') && at(s, 'archway') && formation(s) === 'line' },
	sc5lanterns: { brief: 'Put two lanterns by the Mill.', count: 2, ok: (s) => kind(s, 'lantern') && at(s, 'mill') && !['scatter', 'spread'].includes(formation(s)) },
};

const sum = (l) => l.reduce((n, s) => n + Number(s.count ?? 1), 0);

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	// The library renders `spawn`'s help without a signature (`meanings` + examples): `spawn — puts …`.
	variants: Object.fromEntries(arms.map((arm) => [arm, [{ verbs: verbsOf(arm) }, { replace: [/spawn\([^)]*\)/, 'spawn'] }, { append: PLACES }]])),
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: {
			me: { id: 'Gamemaster' },
			role: 'Gamemaster of Oakham: you build and direct the world, and have no body',
			goal: 'Do each brief you are given: spawn what it asks for, and command characters. You cannot walk, carry or use things yourself',
			others: { Brief: { away: 2, side: 'ahead' } },
			// Everything the briefs and the places section name (me stands 13 paces east and 3 south of the Fountain).
			things: {
				Fountain: { away: 3, side: 'ahead', offset: [-13, 0] },
				Archway: { away: 3, side: 'ahead', offset: [-13, -10] },
				Mill: { away: 3, side: 'ahead', offset: [7, 0] },
				Inn: { away: 3, side: 'ahead', offset: [-27, 0] },
				Counter: { away: 3, side: 'ahead', offset: [-27, 0] },
				Chest: { away: 3, side: 'ahead', offset: [-28, 1] },
				Cabinet: { away: 3, side: 'ahead', offset: [-28, -1] },
				Wagon: { away: 3, side: 'ahead', offset: [-13, 6] },
				Glade: { away: 3, side: 'ahead', offset: [-13, -20] },
			},
			heard: [{ from: 'Brief', text: task.brief }],
		},
		fake: [{
			fb1front: 'spawn(Guard, against=[Inn, front])',
			fb2behind: 'spawn(Crate, against=[Wagon, back])',
			fb3left: 'spawn(Barrel, against=[Wagon, left])',
			fb4north: 'spawn(Bench, against=[Wagon, north])',
			fb5mill: 'spawn(Sentry, against=[Mill, front])',
			fb6inn: 'spawn(Barrel, count=2, against=[Inn, back])',
			in1chest: 'spawn(Key, in=Chest)',
			in2cabinet: 'spawn(Letter, in=Cabinet)',
			in3inn: 'spawn(Barrel, in=Inn)',
			sc1rocks: 'spawn(Rock, count=5, formation=scatter, from=Fountain)',
			sc2leaves: 'spawn(Leaf, count=12, formation=scatter, in=Glade)',
			sc3cups: 'spawn(Cup, count=3, formation=scatter, on=Counter)',
			sc4line: 'spawn(Guard, count=4, formation=line, by=Archway)',
			sc5lanterns: 'spawn(Lantern, count=2, by=Mill)',
		}[id]],
	})),
	score: (run, task) => {
		const t = task.task;
		const word = ARMS[run.variant].scatter;
		const ok = (l) => l.length > 0 && l.every((s) => t.ok(s)) && (!t.count || sum(l) === t.count) && (t.count || l.length === 1)
			&& (!t.scatter || l.every((s) => formation(s) === word));
		const spawns = spawnsOf(run);
		const strict = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => s.args);
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			right: ok(strict),
			meant: ok(spawns),
			// Placed right but without the scattered formation (scatter tasks): what a model does without the word.
			unscattered: !!t.scatter && spawns.length > 0 && spawns.every((s) => t.ok(s)) && !spawns.some((s) => ['scatter', 'spread'].includes(formation(s))),
			// A front / back / left / right side word written anywhere.
			relSide: spawns.some((s) => [...words(s.against), ...words(s.toward)].some((w) => ['front', 'back', 'left', 'right'].includes(w))),
			extraCommand: /\bcommand\(/.test(run.arc ?? run.reply ?? ''),
		};
	},
};
