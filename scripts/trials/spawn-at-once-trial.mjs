// Trial (13d step 3): with units to command, the gemmas spawn a thing and then order a unit to carry it where the brief
// said (`spawn(Key, from=Wagon)` + `command(who=Odo) { … use(Key, target=Chest) }`), 33 to 42 of 54 thinks in
// gamemaster-witch-trial. Arms over that trial: `base`, `help` (spawn's help says it is put there at once),
// `line` (the same as a line of its own at the end of the system message), `user` (at the end of the user message).
//
//   node scripts/trial.mjs scripts/trials/spawn-at-once-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/spawn-at-once-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6
import witch from './gamemaster-witch-trial.mjs';

const SAID = 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.';
export default {
	...witch,
	variants: {
		base: witch.variants.base,
		help: [...witch.variants.base, { replace: ['spawn — puts something new down, as', `spawn — puts something new down where its args say, at once (no one needs to carry or place it there), as`] }],
		line: [...witch.variants.base, { append: SAID }],
		// Where a feature can put it: its section, at the end of the user message.
		user: [...witch.variants.base, { in: 'user', append: SAID }],
	},
};
