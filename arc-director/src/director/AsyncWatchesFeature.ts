import type { ArcDirector } from './ArcDirector.js';
import { Feature } from './Feature.js';
import { defined } from '../utils/collections.js';

/** How async watches run (`withAsyncWatches`): how often, for how long at most, and how many at once. */
export interface AsyncWatchesOptions {
	/** Game seconds between runs of one question, as `withIntervals` counts. Default 2. */
	interval?:number;
	/** Wall-clock milliseconds a run may take before it is dropped and may start again. Default 30,000. */
	timeoutMs?:number;
	/** Runs at once across the director; the rest wait, one per question. Default 2. */
	queue?:number;
}

/** A question no watch has read for this many of its intervals is forgotten, its answer with it. */
const FORGOTTEN_AFTER_INTERVALS = 10;

/** One question's runs: its last answer, when it was last asked and read, and the run under way or waiting. */
interface Asked {
	answer:unknown;
	askedTimestamp?:number;
	/** Game time a watch last read its answer. */
	readTimestamp:number;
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
 * by the next interval; only past its timeout is it dropped and started again, which any question asked notices. At most
 * one run waits per question, identical questions (the same key) share one run, and a question no watch reads any more
 * is forgotten.
 */
export class AsyncWatchesFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:Required<AsyncWatchesOptions> = { interval: 2, timeoutMs: 30_000, queue: 2 };
	private readonly _asked = new Map<string, Asked>();
	private readonly _waiting:string[] = [];
	private _running = 0;
	/** Game time questions unread were last forgotten. */
	private _sweptTimestamp = 0;

	public configure(options:AsyncWatchesOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	/**
	 * The last answer to the question `key` names, undefined before its first; `ask` runs it again once that is due, now or
	 * when a place in the queue frees.
	 */
	public answer<T>(key:string, ask:()=>Promise<T>):T | undefined {
		const now = this.director.time;
		this.dropTimedOut();
		this.forgetUnread(now);
		const asked = this._asked.get(key) ?? { answer: undefined, readTimestamp: now, run: 0, state: 'idle', ask };
		asked.ask = ask;
		asked.readTimestamp = now;
		this._asked.set(key, asked);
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
		this._sweptTimestamp = this.director.time;
	}

	/** Drop every run past its timeout, so it may start again, and give its place to what waits. */
	private dropTimedOut():void {
		if (this._running === 0) {
			return;
		}
		const wallMs = performance.now();
		for (const asked of this._asked.values()) {
			if (asked.state === 'running' && wallMs - (asked.startedWallMs ?? 0) > this._options.timeoutMs) {
				asked.state = 'idle';
				asked.run += 1;
				this._running -= 1;
			}
		}
		this.pump();
	}

	/** Forget the questions no watch has read for {@link FORGOTTEN_AFTER_INTERVALS} intervals, but for runs under way; at most once an interval. */
	private forgetUnread(now:number):void {
		const after = FORGOTTEN_AFTER_INTERVALS * this._options.interval;
		if (now - this._sweptTimestamp < this._options.interval) {
			return;
		}
		this._sweptTimestamp = now;
		for (const [key, asked] of this._asked) {
			if (asked.state !== 'running' && now - asked.readTimestamp > after) {
				this._asked.delete(key);
			}
		}
		const waiting = this._waiting.filter((key) => this._asked.has(key));
		this._waiting.splice(0, this._waiting.length, ...waiting);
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
	interface ArcDirector<TEntity> {
		/** {@link AsyncWatchesFeature}: `withAsyncWatches({ interval: 2, timeoutMs: 30_000, queue: 2 })`. */
		withAsyncWatches(options?:AsyncWatchesOptions):this;
		getAsyncWatches():AsyncWatchesFeature<TEntity> | undefined;
	}
}
export function withAsyncWatches<TEntity>(this:ArcDirector<TEntity>, options:AsyncWatchesOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(AsyncWatchesFeature<TEntity>, () => new AsyncWatchesFeature<TEntity>(), (feature) => feature.configure(options));
}
