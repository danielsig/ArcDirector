// Trial (13d step 3): the gamemaster copies `units.filter("Witch")` from the command instructions into an order nobody
// asked for, after a spawn (30 to 59 of 72 thinks of the gemmas in placement-words-trial). Arms, over that trial's
// tasks and help as built (`front_ex`), with a roster of two Guards and a Scout: `base` (the text as it is), `own` (the
// examples name the roster's own kinds, Guard and Scout), `none` (no example kind in those two sentences).
// A command task checks that ordering still works.
//
//   node scripts/trial.mjs scripts/trials/gamemaster-witch-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/gamemaster-witch-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6
import words from './placement-words-trial.mjs';

const ROSTER = 'who is YOUR roster (units.filter("Witch")), never an enemy. ';
const BOTH = 'one who that matches them all (units.filter(u => u is "Archer" || u is "Witch")). ';
const ARMS = {
	base: [],
	own: [{ replace: [ROSTER, 'who is YOUR roster (units.filter("Guard")), never an enemy. '] }, { replace: [BOTH, 'one who that matches them all (units.filter(u => u is "Guard" || u is "Scout")). '] }],
	none: [{ replace: [ROSTER, 'who is YOUR roster, never an enemy. '] }, { replace: [BOTH, 'one who that matches them all. '] }],
};

const KEEP = ['fb1front', 'fb2behind', 'fb5mill', 'in1chest', 'in3inn', 'sc1rocks', 'sc3cups', 'sc5lanterns'];
const SQUAD = { Odo: { away: 4, side: 'left', tags: ['Guard'] }, Bram: { away: 5, side: 'left', tags: ['Guard'] }, Wren: { away: 4, side: 'right', tags: ['Scout'] } };
const withSquad = (task) => ({ ...task, scene: { ...task.scene, squad: SQUAD } });

/** Every order in an Arc's text: who it went to, and whether it sends them to the Mill. */
const orders = (text) => [...text.matchAll(/command\(\s*(?:who=)?([^\n]*)/g)].map((m) => m[1]);
const commandTask = {
	id: 'cmd1guards',
	task: { brief: 'Send the guards to the Mill.' },
	scene: { ...words.tasks[0].scene, squad: SQUAD, heard: [{ from: 'Brief', text: 'Send the guards to the Mill.' }] },
	fake: ['command(who=units.filter("Guard")) {\n\tgo_to(Mill)\n}'],
	score: (run) => {
		const text = run.arc ?? run.reply ?? '';
		const sent = /command\(\s*(?:who=)?\[?\s*"?units\.filter\(\\?"Guard\\?"\)|command\(\s*(?:who=)?\[?\s*(?:Odo|Bram)/.test(text) && /go_to\(\s*(?:target=)?Mill/.test(text);
		return { valid: !!run.valid, noArc: !run.arc, right: !!run.arc && sent, meant: sent, witch: /Witch/.test(text), spawned: /\bspawn\(/.test(text) };
	},
};

export default {
	...words,
	variants: Object.fromEntries(Object.entries(ARMS).map(([arm, patches]) => [arm, [...words.variants.front_ex, ...patches]])),
	tasks: [...words.tasks.filter((t) => KEEP.includes(t.id)).map(withSquad), commandTask],
	score: (run, task) => {
		const text = run.arc ?? run.reply ?? '';
		const counts = words.score({ ...run, variant: 'front_ex' }, task);
		// An order after a placement brief that asked for none, and one to a Witch nobody has.
		return { ...counts, extraCommand: orders(text).length > 0, witch: /Witch/.test(text) };
	},
};
