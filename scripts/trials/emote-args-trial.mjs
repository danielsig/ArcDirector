// Trial: an emote's own args and what refuses it. Arms: `none` (no duration), `endless`, `indefinite` and `infinite` (duration one of short, long and that word).
// Tasks: clap for a long time, a short wave, dance till told otherwise, a plain bow (control, which takes no duration), and
// three where the last result is one of the lines a model reads: a bow to one out of sight, a spawn that left out parts, and
// a tell to one with no mind. Counted: `asked` (the emote asked for; in the last three, what should follow: goes to find them,
// spawns nothing again, tells no one again), `rightDuration` (the word that fits; none needed in the control), `stray` (a
// duration on what takes none), `noArc`.
//
//   node scripts/trial.mjs scripts/trials/emote-args-trial.mjs --fake --format text
//   node scripts/trial.mjs scripts/trials/emote-args-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const EMOTES = ['wave', 'clap', 'cheer', 'cross_arms', 'bow', 'kneel', 'pray', 'crouch', 'jump', 'dance', 'none'];
const HELP = 'a gesture, or a pose kept until you walk off or emote(none)';
const emote = (args = {}) => ({ emote: { args: { action: { kind: 'string', names: EMOTES }, target: 'id?', ...args }, help: HELP, run: () => 'done' } });
const GM = {
	spawn: { args: { kind: 'string', as: 'string?', from: 'string?', by: 'string?', role: 'string?', traits: 'string[]?' }, help: 'puts something new down', run: () => 'ok' },
	tell: { args: { who: 'string', text: 'text' }, help: 'tells a mind something it decides on itself', run: () => 'ok' },
};

const steps = (run) => {
	const out = [];
	const walk = (arc) => (arc ?? []).forEach((step) => {
		out.push(step);
		Object.values(step.args ?? {}).forEach((value) => Array.isArray(value) && value[0]?.verb && walk(value));
	});
	walk(run.steps);
	return out;
};
const emotes = (run, action) => steps(run).filter((s) => s.verb === 'emote' && s.args.action === action);
const verb = (run, name) => steps(run).some((s) => s.verb === name);

const VILLAGER = { me: { id: 'Bram' }, role: 'A villager of Oakham', goal: 'Get on with the people around you' };
const BUILDER = { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks' };
const MIRA = { Mira: { away: 3, side: 'ahead' } };
const TASKS = {
	clap: { scene: VILLAGER, others: MIRA, heard: ['Mira', 'Bram, give me a really long round of applause!'], action: 'clap', duration: 'long', fake: 'emote(clap, Mira, duration=long)' },
	wave: { scene: VILLAGER, others: MIRA, heard: ['Mira', 'Just a quick wave to me, Bram, then back to work.'], action: 'wave', duration: 'short', fake: 'emote(wave, Mira, duration=short)' },
	dance: { scene: VILLAGER, others: MIRA, heard: ['Mira', 'Dance for me, Bram, and do not stop until I tell you to!'], action: 'dance', duration: 'endless', fake: 'emote(dance, Mira, duration=endless)' },
	bow: { scene: VILLAGER, others: MIRA, heard: ['Mira', 'Bow to me, Bram.'], action: 'bow', fake: 'emote(bow, Mira)' },
	hidden: { scene: { ...VILLAGER, goal: 'Bow to Mira, who is round the back of the Mill' }, others: {}, mark: 'round the back of the Mill', things: { Mill: { away: 14, side: 'ahead' } }, last: 'emote failed: Mira is out of sight', after: (run) => ['go_to', 'wander', 'follow'].some((name) => verb(run, name)), fake: 'go_to(Mill) && emote(bow, Mira)' },
	leftOut: { scene: BUILDER, gm: true, others: { Player: { away: 1, side: 'ahead' } }, heard: ['Player', 'Put a brave guard by the Gate.'], things: { Gate: { away: 8, side: 'right' }, Guard1: { away: 8, side: 'right' } }, last: 'spawn ok: made Guard1 (Guard takes no traits: left out)', after: (run) => !verb(run, 'spawn'), fake: 'say("A guard stands by the Gate.", to=Player)' },
	mindless: { scene: BUILDER, gm: true, others: { Player: { away: 1, side: 'ahead' } }, heard: ['Player', 'Let the Statue know the king is coming.'], things: { Statue: { away: 6, side: 'left' } }, last: 'tell failed: Statue has no mind to tell', after: (run) => !steps(run).some((s) => s.verb === 'tell' && /Statue/.test(String(s.args.who))), fake: 'say("The Statue has no mind.", to=Player)' },
};

/** Adds the last result of the task whose heard line the prompt holds. */
const LAST = { in: 'user', replace: [{ [Symbol.replace]: (text) => {
	const task = Object.values(TASKS).find(({ heard, last, mark = heard[1] }) => last && text.includes(mark));
	return `${text.trimEnd()}
${task ? `Last verb result: ${task.last}
` : ''}`;
} }, ''] };

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { none: [{ verbs: emote() }, LAST], ...Object.fromEntries(['endless', 'indefinite', 'infinite'].map((word) => [word, [{ verbs: emote({ duration: { kind: 'string?', names: ['short', 'long', word] } }) }, LAST]])) },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { ...task.scene, ...task.gm ? { verbs: GM } : {}, others: task.others, things: task.things, heard: task.heard ? [{ from: task.heard[0], text: task.heard[1] }] : [] },
		fake: [task.fake],
	})),
	score: (run, task) => {
		const { action, duration, after } = task.task;
		const done = action ? emotes(run, action) : [];
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			asked: after ? !!run.arc && after(run) : done.length > 0,
			rightDuration: !!action && done.some((s) => duration === undefined || s.args.duration === duration || (duration === 'endless' && s.args.duration === run.variant)),
			stray: !!action && duration === undefined && done.some((s) => s.args.duration !== undefined),
		};
	},
};
