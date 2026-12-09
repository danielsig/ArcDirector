// Game tasks of a trial played side by side, each in a worker thread: a game's clock (Kindling's `Time`), prefs and page
// are its thread's, so one thread plays one game at a time. `trial.mjs` keeps every request a game's thought makes: the
// worker hands each to it, and runs it on the game's own provider once `trial.mjs` has patched and counted it, so the
// trial's variants, budget and slots hold for game tasks as for any other.
import { MessageChannel, Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { providerOf, sceneOf } from '../trial-thought.mjs';

/** `err` as it passes between threads: its name and message. */
const sent = (err) => (err instanceof Error ? { name: err.name, message: err.message } : { name: 'Error', message: String(err) });
/** An error passed between threads, an `Error` again. */
const received = ({ name, message }) => Object.assign(new Error(message), { name });

/**
 * Workers playing `trial.play` for the trial at `trialFile` (a path), each on the library copy at `dist`: one game at a
 * time each, and a worker more whenever every one is busy. A worker loads the game as it starts, and plays game after
 * game until `close`.
 */
export class GameWorkers {
	#idle = [];
	/** Each worker, to when it has loaded the game. */
	#all = new Map();

	#data;

	constructor(trialFile, dist) {
		this.#data = { trialFile, dist };
	}

	/**
	 * What `trial.play` returns for `job` (`{ task, variant, format, isFake, config, mind }`, `task` its id), played in a
	 * worker. Each request of its thoughts is `ask(req, send)`, where `send` runs the request in the worker; its thought
	 * events go to `onThought`.
	 */
	async play(job, { ask, onThought }) {
		const worker = this.#idle.pop() ?? this.spawn();
		const { port1: port, port2 } = new MessageChannel();
		/** Each request handed back to the worker to run, by id, until its answer. */
		const running = new Map();
		const send = (id) => ({ onRequest, ...req }) => new Promise((resolve, reject) => {
			running.set(id, { resolve, reject, onRequest });
			port.postMessage({ type: 'send', id, req });
		});
		const reply = async (id, req) => {
			try {
				port.postMessage({ type: 'reply', id, res: await ask(req, send(id)) });
			}
			catch (err) {
				port.postMessage({ type: 'reply', id, error: sent(err) });
			}
		};
		let stopped;
		try {
			return await new Promise((resolve, reject) => {
				stopped = (err) => reject(err ?? new Error('the game worker stopped'));
				worker.once('error', stopped).once('exit', stopped);
				port.on('message', (m) => {
					if (m.type === 'thought') {
						onThought(m.event);
					}
					else if (m.type === 'ask') {
						void reply(m.id, m.req);
					}
					else if (m.type === 'sent') {
						running.get(m.id).onRequest?.(m.sent);
					}
					else if (m.type === 'answer') {
						const { resolve: done, reject: failed } = running.get(m.id);
						running.delete(m.id);
						if (m.error) {
							failed(received(m.error));
						}
						else {
							done(m.res);
						}
					}
					else if (m.error) {
						reject(received(m.error));
					}
					else {
						resolve(m.end);
					}
				});
				worker.postMessage({ job, port: port2 }, [port2]);
			});
		}
		finally {
			port.close();
			worker.off('error', stopped).off('exit', stopped);
			if (this.#all.has(worker)) {
				this.#idle.push(worker);
			}
		}
	}

	/**
	 * Once `count` workers have loaded the game: started now where there are fewer, so the first games of a wave start
	 * together rather than as each worker is loaded.
	 */
	async start(count) {
		while (this.#all.size < count) {
			this.#idle.push(this.spawn());
		}
		await Promise.all(this.#all.values());
	}

	/** Every worker stopped. */
	async close() {
		const all = [...this.#all.keys()];
		this.#all.clear();
		this.#idle = [];
		await Promise.all(all.map((worker) => worker.terminate()));
	}

	/** A new worker, with the trial's flags as its own (a trial may read them), forgotten once it stops. */
	spawn() {
		const worker = new Worker(new URL(import.meta.url), { workerData: this.#data, argv: process.argv.slice(2) });
		this.#all.set(worker, new Promise((loaded) => worker.once('message', loaded)));
		worker.on('error', (err) => console.log(`game worker stopped: ${err.message}`)).on('exit', () => {
			this.#all.delete(worker);
			this.#idle = this.#idle.filter((w) => w !== worker);
		});
		return worker;
	}
}

// ---- A worker ----

/** The fields of a request that stay in the worker: what the provider calls back or listens to, and its token ratio. */
const OWN = ['signal', 'onDelta', 'onRequest', 'tokens'];

/**
 * The game's provider for `job`, its every request asked of `trial.mjs` over `port` (without its `OWN` fields, which do
 * not pass between threads): `trial.mjs` sends it back patched, it runs on the provider as the director configured it,
 * and its answer goes back to `trial.mjs`, whose reply ends it.
 */
function providerAsking(lib, job, port) {
	const provider = providerOf(lib, job);
	const chat = provider.transport.chat.bind(provider.transport);
	/** Each request asked and not yet replied to, by id. */
	const asked = new Map();
	let next = 0;
	const run = async (id, patched) => {
		const { req } = asked.get(id);
		const own = Object.fromEntries(OWN.map((key) => [key, req[key]]));
		try {
			const res = await chat({ ...patched, ...own, onRequest: (body) => {
				req.onRequest?.(body);
				port.postMessage({ type: 'sent', id, sent: body });
			} });
			port.postMessage({ type: 'answer', id, res });
		}
		catch (err) {
			port.postMessage({ type: 'answer', id, error: sent(err) });
		}
	};
	port.on('message', (m) => {
		if (m.type === 'send') {
			void run(m.id, m.req);
			return;
		}
		const { resolve, reject } = asked.get(m.id);
		asked.delete(m.id);
		if (m.error) {
			reject(received(m.error));
		}
		else {
			resolve(m.res);
		}
	});
	provider.transport.chat = (req) => new Promise((resolve, reject) => {
		const id = next++;
		asked.set(id, { req, resolve, reject });
		port.postMessage({ type: 'ask', id, req: Object.fromEntries(Object.entries(req).filter(([key]) => !OWN.includes(key))) });
	});
	return provider;
}

if (!isMainThread && workerData?.trialFile) {
	const { trialFile, dist } = workerData;
	const lib = await import(pathToFileURL(join(dist, 'index.js')).href);
	const testing = await import(pathToFileURL(join(dist, 'testing/index.js')).href);
	const trial = (await import(pathToFileURL(trialFile).href)).default;
	const variants = trial.variants ?? { base: {} };
	parentPort.postMessage('loaded');
	parentPort.on('message', async ({ job, port }) => {
		const task = trial.tasks.find((t) => t.id === job.task);
		const provider = providerAsking({ lib, testing }, { ...job, task }, port);
		const onThought = (event) => port.postMessage({ type: 'thought', event });
		try {
			const end = await trial.play(sceneOf(task, job.variant, job.format, [variants[job.variant]].flat()), { provider, mind: job.mind, onThought });
			port.postMessage({ type: 'end', end });
		}
		catch (err) {
			port.postMessage({ type: 'end', error: sent(err) });
		}
		finally {
			port.close();
		}
	});
}
