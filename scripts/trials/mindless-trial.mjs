// Trial (13d): asked for "humans who cannot think", the gamemaster made Villagers, who think: every person kind comes
// with a mind. Arms: `none` (as built), `extra` (an Extra kind: a person with no mind of its own, who stands where put),
// `thinks` (every person kind takes thinks=false: no mind of its own). Tasks: mindless people round a fire, a guard who
// stands still, and a control asking for someone who should think (a baker who sells bread). Counted: `right` (no mind
// for the first two, as each arm allows; a mind for the control), `people` (a character spawned at all).
//
//   node scripts/trial.mjs scripts/trials/mindless-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/mindless-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. *MeadowCampfire1* 4m north. *Gate* 8m east.';
const PERSONS = ['Villager (a character): a man or woman of the village; takes role, traits, backstory', 'Knight (a character): a knight in armor, with a sword; takes role, traits, backstory'];
const ARMS = {
	none: { rows: PERSONS, args: {} },
	extra: { rows: [...PERSONS, 'Extra (a character): a person with no mind of its own, who stands where it is put; takes role'], args: {} },
	thinks: { rows: PERSONS.map((row) => `${row}, thinks`), args: { thinks: 'boolean?' }, meaning: '; thinks=false: a character with no mind of its own, who stands where it is put' },
};
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', against: 'string[]?' };
const helpOf = (meaning = '') => `puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing; distance=paces; in=a place or thing it is inside; by=a thing it is beside; against=a thing it touches, or [thing, side]; as=its name; count=how many; formation=line, circle, block or scatter; facing=a side or a thing; role=a character's role; traits=a character's traits${meaning}. e.g. spawn(Bench, from=Well, toward=east, distance=3)`;
const patchesOf = ({ rows, args, meaning }) => [
	{ verbs: { spawn: { args: { kind: 'string', as: 'string?', count: 'number?', formation: 'string?', facing: 'string[]?', role: 'string?', traits: 'string[]?', backstory: 'text?', ...PLACE, ...args }, help: helpOf(meaning), run: () => 'ok' } } },
	{ in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] },
	{ in: 'user', append: ['You have no body: you cannot walk, carry or use things yourself; you build and direct the world.', 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', '- Campfire: cooks food', '- Bench', ...rows.map((row) => `- ${row}`), 'Nothing else can be made: asked for something not listed, build the closest listed kind instead and say what you made; if none is close, say so.'].join('\n') },
];
const kindOf = (a) => String(a.kind ?? '').toLowerCase();
const isMindless = (a) => kindOf(a) === 'extra' || a.thinks === false || String(a.thinks).toLowerCase() === 'false';
const TASKS = {
	fire: { heard: 'Put 4 humans who cannot think around the campfire.', mindless: true },
	guard: { heard: 'A guard at the gate who just stands there and never does anything.', mindless: true },
	baker: { heard: 'Add a baker by the campfire who sells bread.', mindless: false },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: Object.fromEntries(Object.entries(ARMS).map(([arm, spec]) => [arm, patchesOf(spec)])),
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, heard: [{ from: 'Player', text: task.heard }] },
		fake: [{ fire: 'spawn(Extra, count=4, formation=circle, from=MeadowCampfire1, facing=MeadowCampfire1)', guard: 'spawn(Knight, by=Gate, thinks=false)', baker: 'spawn(Villager, as=Baker, by=MeadowCampfire1, role=baker)' }[id]],
	})),
	score: (run, task) => {
		const people = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => s.args).filter((a) => ['villager', 'knight', 'extra'].includes(kindOf(a)));
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			people: people.length > 0,
			right: people.length > 0 && people.every((a) => isMindless(a) === task.task.mindless),
		};
	},
};
