// Trial (13d): does a gamemaster asked for people in a pose spawn them in it? Arms: `arc` (as built: the block a character
// takes first, `arc={ emote(dance) }`, and the emote verb the characters have) and `arg` (spawn takes emote= too). Tasks:
// dancers round a fire, one praying, one with crossed arms by the gate, and a control (a baker, no pose asked for).
// Counted: `posed` (every person spawned with the pose asked for; in the control, none posed), `people` (one spawned at all),
// `byArc` and `byArg` (how it was posed), `noArc`.
//
//   node scripts/trial.mjs scripts/trials/spawn-pose-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/spawn-pose-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. *MeadowCampfire1* 4m north. *Gate* 8m east.';
const EMOTES = ['wave', 'clap', 'cheer', 'cross_arms', 'bow', 'kneel', 'pray', 'crouch', 'jump', 'dance', 'none'];
const ROWS = ['Campfire: cooks food', 'Bench', 'Villager (a character): a man or woman of the village; takes role, traits, backstory', 'Extra (a character): a person with no mind of its own, who stands where it is put; takes role'];
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', against: 'string[]?' };
const helpOf = (meaning) => `puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing; distance=paces; in=a place or thing it is inside; by=a thing it is beside; against=a thing it touches, or [thing, side]; as=its name; count=how many; formation=line, circle, block or scatter; facing=a side or a thing; role=a character's role; traits=a character's traits; arc=the steps a character takes first, written in { }${meaning}. e.g. spawn(Bench, from=Well, toward=east, distance=3)`;
const patchesOf = (args, meaning = '') => [
	{
		verbs: {
			spawn: { args: { kind: 'string', as: 'string?', count: 'number?', formation: 'string?', facing: 'string[]?', role: 'string?', traits: 'string[]?', backstory: 'text?', ...PLACE, arc: 'arc?', ...args }, help: helpOf(meaning), run: () => 'ok' },
			emote: { args: { action: { kind: 'string', names: EMOTES }, target: 'id?' }, help: 'a gesture, or a pose kept until you walk off or emote(none)', run: () => 'ok' },
		},
	},
	{ in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] },
	{ in: 'user', append: ['You have no body: you cannot walk, carry or use things yourself; you build and direct the world.', 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', ...ROWS.map((row) => `- ${row}`), 'Nothing else can be made: asked for something not listed, build the closest listed kind instead and say what you made; if none is close, say so.'].join('\n') },
];
const TASKS = {
	dancers: { heard: 'Put 4 people around the campfire, dancing.', pose: ['dance'], fake: 'spawn(Extra, count=4, formation=circle, from=MeadowCampfire1, arc={ emote(dance) })' },
	prayer: { heard: 'I want a monk praying by the gate.', pose: ['pray'], fake: 'spawn(Villager, by=Gate, role=monk, arc={ emote(pray) })' },
	guard: { heard: 'A guard with his arms crossed next to the gate, please.', pose: ['cross_arms'], fake: 'spawn(Extra, by=Gate, role=guard, arc={ emote(cross_arms) })' },
	baker: { heard: 'Add a baker by the campfire who sells bread.', pose: [], fake: 'spawn(Villager, by=MeadowCampfire1, role=baker)' },
};
const arcEmotes = (a) => (Array.isArray(a.arc) ? a.arc : []).filter((s) => s?.verb === 'emote').map((s) => String(s.args?.action));
const argEmotes = (a) => (a.emote === undefined || a.emote === 'none' ? [] : [String(a.emote)]);

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { arc: patchesOf({}), arg: patchesOf({ emote: { kind: 'string?', names: EMOTES.filter((name) => name !== 'none') } }, '; emote=a pose a character holds from the start') },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, heard: [{ from: 'Player', text: task.heard }] },
		fake: [task.fake],
	})),
	score: (run, task) => {
		const people = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => s.args).filter((a) => ['villager', 'extra'].includes(String(a.kind ?? '').toLowerCase()));
		const { pose } = task.task;
		const posesOf = (a) => [...arcEmotes(a), ...argEmotes(a)];
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			people: people.length > 0,
			posed: people.length > 0 && people.every((a) => (pose.length === 0 ? posesOf(a).length === 0 : posesOf(a).some((name) => pose.includes(name)))),
			byArc: people.some((a) => arcEmotes(a).length > 0),
			byArg: people.some((a) => argEmotes(a).length > 0),
		};
	},
};
