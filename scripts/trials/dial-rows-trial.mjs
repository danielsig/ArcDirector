// Trial (13d step 3): how the gamemaster's prompt shows the dials `tune` sets. Arms: `none` (today: no rows, a model
// learns a dial's name from a refusal), `colon` (`- wolf_hp: 40, takes 10 to 80`, like the kind rows), `is`
// (`- wolf_hp is 40 (10 to 80)`). `tune`'s help as built.
//
//   node scripts/trial.mjs scripts/trials/dial-rows-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/dial-rows-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6
const DIALS = [
	{ name: 'wolf_hp', now: '40', takes: '10 to 80', range: '10 to 80', help: 'how hard wolves are to kill' },
	{ name: 'bandit_raids', now: 'false', takes: 'true or false', range: 'true or false' },
	{ name: 'weather', now: 'clear', takes: 'clear, rain, storm or fog', range: 'clear|rain|storm|fog' },
	{ name: 'guards_on_duty', now: '4', takes: 'whole 0 to 6', range: 'whole 0 to 6' },
	{ name: 'market_hour', now: '8', takes: 'whole 0 to 23', range: 'whole 0 to 23', help: 'the hour the market opens' },
];
const ROWS = {
	colon: (d) => `- ${d.name}: ${d.now}, takes ${d.takes}${d.help ? `; ${d.help}` : ''}`,
	is: (d) => `- ${d.name} is ${d.now} (${d.range})${d.help ? `: ${d.help}` : ''}`,
};
const ARMS = {
	none: [],
	colon: [{ append: ['Dials you can tune (now, and what each takes):', ...DIALS.map(ROWS.colon)].join('\n') }],
	is: [{ append: ['Dials you can tune (now, and what each takes):', ...DIALS.map(ROWS.is)].join('\n') }],
};

const VERBS = {
	tune: { args: { dial: 'string', to: 'string' }, help: 'sets a dial within its range, to one of its options, or true or false: tune(night_wolves, to=true)', run: () => 'ok' },
	command: { args: { who: 'string[]', arc: 'arc' }, help: 'they do these steps; who may be one or several: command(who=Odo, arc=go_to(target=Barn))', run: () => 'ok' },
};

/** Every tune in the Arc's text, else the reply's: [dial, to]. */
const tunes = (text) => [...text.matchAll(/tune\(\s*(?:dial=)?"?(\w+)"?\s*,\s*(?:to=)?"?([\w.]+)"?/g)].map((m) => [m[1], m[2]]);
const TASKS = {
	d1tough: { brief: 'Make the wolves much tougher.', ok: ([d, to]) => d === 'wolf_hp' && Number(to) > 40 && Number(to) <= 80 },
	d2raids: { brief: 'Start bandit raids on the roads.', ok: ([d, to]) => d === 'bandit_raids' && ['true', 'on', 'yes'].includes(to) },
	d3storm: { brief: 'Bring a storm over the town.', ok: ([d, to]) => d === 'weather' && to === 'storm' },
	d4guards: { brief: 'Halve the guards on duty.', ok: ([d, to]) => d === 'guards_on_duty' && Number(to) === 2 },
	d5dusk: { brief: 'Have the market open at dusk instead.', ok: ([d, to]) => d === 'market_hour' && Number(to) >= 17 && Number(to) <= 21 },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: Object.fromEntries(Object.entries(ARMS).map(([arm, patches]) => [arm, [{ verbs: VERBS }, ...patches]])),
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: {
			me: { id: 'Gamemaster' },
			role: 'Gamemaster of Oakham: you build and direct the world, and have no body',
			goal: 'Do each brief you are given: tune the world\'s dials, and command characters. You cannot walk, carry or use things yourself',
			others: { Brief: { away: 2, side: 'ahead' } },
			things: { Market: { away: 12, side: 'left' }, Gate: { away: 20, side: 'ahead' } },
			heard: [{ from: 'Brief', text: task.brief }],
		},
		fake: [{ d1tough: 'tune(wolf_hp, to=70)', d2raids: 'tune(bandit_raids, to=true)', d3storm: 'tune(weather, to=storm)', d4guards: 'tune(guards_on_duty, to=2)', d5dusk: 'tune(market_hour, to=19)' }[id]],
	})),
	score: (run, task) => {
		const text = run.arc ?? run.reply ?? '';
		const all = tunes(text);
		const ok = all.length === 1 && task.task.ok(all[0]);
		return { valid: !!run.valid, noArc: !run.arc, right: !!run.arc && ok, meant: ok, anyTune: all.length > 0, extraCommand: /\bcommand\(/.test(text) };
	},
};
