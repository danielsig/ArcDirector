// The game for trials that play it with no page: its modules loaded through Vite as the game's tests load them, and a
// scene of it set up on a trial's model (`trial.mjs` hands `play` the model's settings), played on tick by tick.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../game/', import.meta.url));
const { createServer } = createRequire(`${ROOT}package.json`)('vite');

/** What `openGame` needs of the game, once `loadGame` has loaded it. */
const OWN = ['@arc-director/kindling', 'arc-director', '/src/engine/spawn-scene.ts', '/src/director/adapter.ts', '/src/engine/demo-world.ts', '/src/engine/systems.ts', '/src/prefs.ts'];
let own;

/**
 * Text replaced in the game's modules as they load, to trial a change to the library or the game without making it:
 * `ARC_TRIAL_SOURCE`, JSON rows of `{ file, replace: [[from, to], …] }`, `file` the end of a module's path, each
 * `from` replaced wherever it stands there.
 */
function trialSource() {
	const rows = JSON.parse(process.env.ARC_TRIAL_SOURCE ?? '[]');
	return {
		name: 'trial-source',
		enforce: 'pre',
		transform(code, id) {
			const mine = rows.filter((row) => id.replace(/\\/g, '/').endsWith(row.file));
			return mine.length === 0 ? undefined : mine.flatMap((row) => row.replace).reduce((text, [from, to]) => text.split(from).join(to), code);
		},
	};
}

/**
 * The game's modules at `files` (paths in `game/`, or packages), in order, loaded with those `openGame` needs. Once a
 * thread, so the trial and the game share one copy of each. A thread plays one game at a time: the game's clock, prefs
 * and page are its thread's (`trial.mjs` plays game tasks side by side, each in a worker thread, `game-workers.mjs`).
 */
export async function loadGame(...files) {
	if (own) {
		throw new Error('the game is loaded already');
	}
	const vite = await createServer({ root: ROOT, configFile: `${ROOT}vite.config.ts`, appType: 'custom', logLevel: 'error', plugins: [trialSource()], optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
	/** The host reads its page's address. */
	globalThis.window = { location: { search: '', pathname: '/' } };
	try {
		const all = await Promise.all([...OWN, ...files].map((file) => vite.ssrLoadModule(file)));
		own = all.slice(0, OWN.length);
		return all.slice(OWN.length);
	}
	finally {
		await vite.close();
	}
}

/** Enough of a page for Three to ask for pictures, and for a fight to ask for its dust: what it draws on is nothing. */
const canvas = new Proxy({}, { get: () => () => canvas });
const PAGE = { createElementNS: () => ({ addEventListener() {}, removeEventListener() {} }), createElement: () => ({ getContext: () => canvas }) };

export const TICK = 0.05;
/** Seconds with nothing thought or done before `playOn` is over. */
const QUIET = 4;
/** Lets what is under way go on: a model's reply, else the steps a tick woke. */
const pause = (isLong) => new Promise((done) => (isLong ? setTimeout(done, 5) : setImmediate(done)));

/**
 * `scene` set up on the trial's `provider`, `mind` and `onThought`, as the player `player` (a `prefs` mode), its director
 * by `dress(director, host)` before the host's own: its game, host and director, what `who`'s thoughts and steps came to
 * (`heard`), and `playOn`, which ticks it until `seconds` pass or it has been `isQuiet` a while. The world waits while a
 * model is asked, and ticks on while a thought waits on it (to see whether a step its reply began fails at once). Connect
 * the director, and `dispose` it at the end.
 */
export async function openGame(scene, { provider, mind, onThought }, { who, player, dress }) {
	const [{ Game }, lib, { spawnScene }, { GameHost }, { DemoWorld }, { DirectorPulse }, { setPrefs }] = own;
	await provider.resolve('main');
	let asking = 0;
	/** Puts back each function `count` wrapped. */
	const restores = [];
	/** `on[method]` counted in `asking` while it is under way, until `dispose`. */
	const count = (on, method) => {
		const ask = on[method];
		restores.push(() => (on[method] = ask));
		on[method] = async (...args) => {
			asking += 1;
			try {
				return await ask.apply(on, args);
			}
			finally {
				asking -= 1;
			}
		};
	};
	// A reply, to its end; and whatever a thought asks a server before it (a model's context, an embedding). The provider
	// took its own `fetch` before this, so its embeddings are counted on it.
	count(provider.transport, 'chat');
	count(provider.transport, 'embed');
	count(globalThis, 'fetch');
	setPrefs({ arcFormat: mind.arcFormat, model: provider.model('main').id, systemOne: 'off', player });
	// With no page, the game makes no canvas of its own.
	delete globalThis.document;
	const game = new Game(new DemoWorld());
	globalThis.document = PAGE;
	const { world } = game;
	const { systems } = spawnScene(world, scene);
	const host = new GameHost(world, [], [], scene);
	const director = new lib.ArcDirector();
	dress?.(director, host);
	// The trial's model in place of the menu's; its server where the game asks for another.
	director.addProvider = () => director;
	host.configure(director);
	delete director.addProvider;
	director.addProvider(provider).withMind(mind).onThought(onThought);
	const { addLMStudio } = director;
	director.addLMStudio = (config) => (provider.transport.baseURL ? addLMStudio.call(director, { ...config, baseURL: provider.transport.baseURL }) : director);
	host.bind(scene.direct(host, director));
	const heard = { refused: [], error: undefined, isThinking: false, thoughts: 0 };
	director.onThought((e) => {
		if (e.who === who) {
			heard.thoughts += e.kind === 'start' ? 1 : 0;
			heard.isThinking = e.kind === 'start' || (heard.isThinking && e.kind !== 'end');
			heard.error ??= e.error;
		}
	}).addFeature(Object.assign(new lib.Feature(), {
		stepEnded: (runner, { verb }, { status, reason = '' }) => {
			if (runner.id === who && status === 'failed') {
				heard.refused.push(`${verb}: ${lib.showNamingText(reason)}`);
			}
		},
	}));
	systems.addComponent(DirectorPulse, { director: host });
	world.add(systems);
	const playOn = async (seconds, isQuiet = () => false) => {
		for (let quiet = 0, left = seconds; quiet < QUIET && left > 0 && !heard.error;) {
			await pause(asking > 0);
			if (asking > 0) {
				quiet = 0;
				continue;
			}
			game.tick(TICK);
			left -= TICK;
			quiet = !heard.isThinking && isQuiet() ? quiet + TICK : 0;
		}
	};
	const dispose = () => {
		restores.forEach((restore) => restore());
		host.dispose();
		game.dispose();
	};
	return { game, world, host, director, heard, playOn, dispose };
}
