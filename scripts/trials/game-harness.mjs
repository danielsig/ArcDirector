// The game for trials that play it with no page: its modules loaded through Vite as the game's tests load them, and a
// scene of it set up on a trial's model (`trial.mjs` hands `play` the model's settings), played on tick by tick.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../game/', import.meta.url));
const { createServer } = createRequire(`${ROOT}package.json`)('vite');

/** What `openGame` needs of the game, once `loadGame` has loaded it. */
const OWN = ['@arc-director/kindling', 'arc-director', '/src/engine/demo-game.ts', '/src/director/adapter.ts', '/src/engine/demo-world.ts', '/src/engine/systems.ts', '/src/prefs.ts'];
let own;

/**
 * The game's modules at `files` (paths in `game/`, or packages), in order, loaded with those `openGame` needs. Once a
 * process, so the trial and the game share one copy of each.
 */
export async function loadGame(...files) {
	if (own) {
		throw new Error('the game is loaded already');
	}
	const vite = await createServer({ root: ROOT, configFile: `${ROOT}vite.config.ts`, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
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
 * `scene` set up on the trial's `provider`, `mind` and `onThink`, as the player `player` (a `prefs` mode), its director
 * by `dress(director, host)` before the host's own: its game, host and director, what `who`'s thinks and steps came to
 * (`heard`), and `playOn`, which ticks it until `seconds` pass or it has been `isQuiet` a while. The world waits while a
 * model is asked, and ticks on while a think waits on it (to see whether a step its reply began fails at once). Connect
 * the director, and `dispose` it at the end.
 */
export async function openGame(scene, { provider, mind, onThink }, { who, player, dress }) {
	const [{ Game }, lib, { spawnScene }, { GameHost }, { DemoWorld }, { DirectorPulse }, { setPrefs }] = own;
	await provider.resolve('main');
	const { transport } = provider;
	const chat = transport.chat;
	let asking = 0;
	transport.chat = async (req) => {
		asking += 1;
		try {
			return await chat.call(transport, req);
		}
		finally {
			asking -= 1;
		}
	};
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
	director.addProvider(provider).withMind(mind).onThink(onThink);
	const { addLMStudio } = director;
	director.addLMStudio = (config) => (provider.transport.baseURL ? addLMStudio.call(director, { ...config, baseURL: provider.transport.baseURL }) : director);
	host.bind(scene.direct(host, director));
	const heard = { refused: [], error: undefined, isThinking: false, thinks: 0 };
	director.onThink((e) => {
		if (e.who === who) {
			heard.thinks += e.kind === 'start' ? 1 : 0;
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
		transport.chat = chat;
		host.dispose();
		game.dispose();
	};
	return { game, world, host, director, heard, playOn, dispose };
}
