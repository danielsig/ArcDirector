// A thought of a trial's task as `trial.mjs` sets it up, and its game workers alike (`trials/game-workers.mjs`): the
// task's scene, the provider it thinks with, and a dry run's replies.

/** `x`, or what it gives `args` when it is a function. */
export const of = (x, ...args) => (typeof x === 'function' ? x(...args) : x);

/** A copy of `x` deep in its objects and arrays, its functions kept, so no thought changes the next one's scene. */
const copy = (x) => (Array.isArray(x) ? x.map(copy) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, copy(y)])) : x);

const PASS = { text: 'pass()', unconstrained: 'pass()', json: '{"steps":[{"verb":"pass"}]}' };

/**
 * A thought's request: a mind's (on its thread, unlike a model's warm-up), with the reply format of a thought or none;
 * not a `choose` pick's (log probabilities), nor a side request's with a format of its own (a lookup's facts, the
 * landmarks' names).
 */
export const isThought = (req) => req.topLogprobs === undefined && !!req.thread && (req.responseFormat?.name ?? 'reply') === 'reply';

/** The scene of `task` under `variant` and `format`, a copy of its own: the trial's defaults, and the verbs `patches` add. */
export function sceneOf(task, variant, format, patches) {
	const scene = { thoughts: 1, seconds: 3, done: () => false, ...copy(of(task.scene, variant, format)) };
	scene.verbs = Object.assign({ ...scene.verbs }, ...patches.map((p) => p.verbs));
	return scene;
}

/** The fake provider's replies for `task`: its `fake` lines in turn, then `pass`. Picks get `A`. */
function fakeChat(task, format, variant) {
	let n = 0;
	const replies = format === 'json' ? [] : of(task.fake, variant) ?? [];
	return (req) => ({ toolCalls: [], content: req.topLogprobs !== undefined ? 'A' : !isThought(req) ? '{}' : replies[n++] ?? PASS[format] });
}

/** The library's provider class for each `--server` word. */
const SERVER_CLASSES = { lmstudio: 'LMStudio', llamacpp: 'LlamaCPP' };

/**
 * The provider a thought of `task` thinks with, from the library copy `lib` and its `testing`: `server` (LM Studio or
 * llama.cpp's server) on `config`, or with `isFake` the fake provider with the task's replies, holding Arc text to a
 * grammar under `text`.
 */
export function providerOf({ lib, testing }, { isFake, server = 'lmstudio', config, task, format, variant }) {
	if (!isFake) {
		return new lib[SERVER_CLASSES[server]](config).configure(config);
	}
	const fake = { ...config, chat: fakeChat(task, format, variant), takesGrammar: format === 'text' };
	return new testing.Fake(fake).configure(fake);
}
