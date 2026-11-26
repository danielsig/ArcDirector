import type { ArcDirector } from './ArcDirector.js';
import { Feature } from './Feature.js';

/** How async watches run (`withAsyncWatches`): how often, for how long at most, and how many at once. */
export interface AsyncWatchOptions {
	/** Game seconds between runs of one question, as `withIntervals` counts. Default 2. */
	interval?:number;
	/** Wall-clock milliseconds a run may take before it is dropped and may start again, as HTTP `timeoutMs` counts. Default 30,000. */
	timeoutMs?:number;
	/** Runs at once across the director; the rest wait, one per question. Default 2. */
	queue?:number;
}

/** One question's runs: its last answer, when it was last asked, and the run under way or waiting. */
interface Asked {
	answer:unknown;
	askedTimestamp?:number;
	/** When the run under way started, on the wall clock (`performance.now()`). */
	startedWallMs?:number;
	/** Counts runs started: an answer from a run dropped past its timeout is not kept. */
	run:number;
	state:'idle' | 'waiting' | 'running';
	ask:()=>Promise<unknown>;
}

/**
 * Async watches: a watch that calls an async function (`seems` is the first) reads that function's last answer at once,
 * and the question is asked again in the background once it is due. A run still going is never cancelled or restarted
 * by the next interval; only past its timeout is it dropped and started again. At most one run waits per question, and
 * identical questions (the same key) share one run.
 */
export class AsyncWatchesFeature<TCtx = unknown> extends Feature<TCtx> {
	private _options:Required<AsyncWatchOptions> = { interval: 2, timeoutMs: 30_000, queue: 2 };
	private readonly _asked = new Map<string, Asked>();
	private readonly _waiting:string[] = [];
	private _running = 0;

	public configure(options:AsyncWatchOptions):this {
		this._options = { ...this._options, ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) };
		return this;
	}

	/**
	 * The last answer to the question `key` names, undefined before its first; `ask` runs it again once that is due, now or
	 * when a place in the queue frees.
	 */
	public answer<T>(key:string, ask:()=>Promise<T>):T | undefined {
		const asked = this._asked.get(key) ?? { answer: undefined, run: 0, state: 'idle', ask };
		asked.ask = ask;
		this._asked.set(key, asked);
		const now = this.director.time;
		if (asked.state === 'running' && performance.now() - (asked.startedWallMs ?? 0) > this._options.timeoutMs) {
			// Past its timeout: dropped, and its place goes to what waits.
			asked.state = 'idle';
			asked.run += 1;
			this._running -= 1;
			this.pump();
		}
		if (asked.state === 'idle' && (asked.askedTimestamp === undefined || now - asked.askedTimestamp >= this._options.interval)) {
			asked.state = 'waiting';
			this._waiting.push(key);
			this.pump();
		}
		return asked.answer as T | undefined;
	}

	/**
	 * New runners, or ones restored from a save: every answer is forgotten, being of a world that is no longer, and each
	 * question is asked afresh. A run still going ends unheard.
	 */
	public override load():void {
		for (const asked of this._asked.values()) {
			asked.run += 1;
		}
		this._asked.clear();
		this._waiting.length = 0;
		this._running = 0;
	}

	/** Start what waits, while there is room. */
	private pump():void {
		while (this._running < this._options.queue && this._waiting.length > 0) {
			const key = this._waiting.shift()!;
			const asked = this._asked.get(key);
			if (asked?.state !== 'waiting') {
				continue;
			}
			const run = ++asked.run;
			asked.state = 'running';
			asked.startedWallMs = performance.now();
			asked.askedTimestamp = this.director.time;
			this._running += 1;
			const done = (answer?:{ value:unknown }):void => {
				if (asked.run !== run) {
					return;
				}
				if (answer) {
					asked.answer = answer.value;
				}
				asked.state = 'idle';
				this._running -= 1;
				this.pump();
			};
			void asked.ask().then((value) => done({ value }), () => done());
		}
	}
}

declare module './ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/** {@link AsyncWatchesFeature}: `withAsyncWatches({ interval: 2, timeoutMs: 30_000, queue: 2 })`. */
		withAsyncWatches(options?:AsyncWatchOptions):this;
		getAsyncWatches():AsyncWatchesFeature<TCtx> | undefined;
	}
}
export function withAsyncWatches<TCtx>(this:ArcDirector<TCtx>, options:AsyncWatchOptions = {}):ArcDirector<TCtx> {
	return this.configureFeature(AsyncWatchesFeature<TCtx>, () => new AsyncWatchesFeature<TCtx>(), (feature) => feature.configure(options));
}
