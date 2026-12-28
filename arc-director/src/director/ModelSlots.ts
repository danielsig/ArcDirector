import { reasoningTokens, type ChatRequest, type ChatResponse, type InferenceProvider } from '../inference/provider.js';
import { TokenRatio } from '../inference/TokenRatio.js';

/** A chat with the model a lease holds: it names the model, and the lease's signal ends it too. */
export type ModelChat = (req:Omit<ChatRequest, 'model'>)=>Promise<ChatResponse>;

/**
 * Runs `work` once a slot of the model is free, highest `claim.precedence` first, then highest `priority`, and hands it a
 * chat with the model for every request it makes; `signal` drops it while it waits, and ends its requests.
 */
export type ModelRun = <T>(priority:number, work:(chat:ModelChat)=>Promise<T>, signal?:AbortSignal, claim?:LeaseClaim)=>Promise<T>;

/** What a lease claims of its model's slots beyond its priority. */
export interface LeaseClaim {
	/** A lease of higher precedence starts before every one of lower, whatever their priority. Default 0. */
	precedence?:number;
	/**
	 * Ends its work, so its slot frees: called when one of higher precedence waits and every slot is busy. Of the running
	 * leases that have one, the lowest precedence is cut off first, then the lowest priority. Without it, it runs to its end.
	 */
	cancel?:()=>void;
}

/** Leases on a model's slots ({@link ModelSlots.on}). */
export interface ModelLeases {
	run:ModelRun;
	/** One request, as a lease of its own. */
	chat:ModelChat;
	/** Whether a lease runs or waits for a slot now, short of one whose work is {@link idleWhile}. */
	isBusy:()=>boolean;
	/**
	 * `work`, awaited inside a lease, waits on the world and asks nothing of the model (a thought seeing how its steps go):
	 * meanwhile that lease is not busy, so a host that holds still while a model is asked moves on, and the steps run.
	 */
	idleWhile:<T>(work:Promise<T>)=>Promise<T>;
}

/**
 * The priority of a System One's pick, `thinkNow` and `warmUp`: above every thought of its precedence, whose scores run
 * up to 1. Such a lease starts at once while a slot is free, and is never held for a wave.
 */
export const URGENT = 2;

/** The priority of a lone request through {@link ModelSlots.on}'s `chat`: among the thoughts. */
const CHAT_PRIORITY = 0.5;

type Lease = { priority:number; precedence:number; cancel?:()=>void; isCut?:boolean; start:()=>void };

/** Whether `a` goes after `b`: lower precedence, or as high and lower priority. */
function ranksBelow(a:Lease, b:Lease):boolean {
	return a.precedence < b.precedence || (a.precedence === b.precedence && a.priority < b.priority);
}

/**
 * One model's slots on one server: `maxParallel` leases at a time, highest precedence first, then highest priority, first
 * come first within one. A lease holds its slot for all its work: a whole thought, its tool rounds and repairs. One that
 * waits while every slot is busy cuts off a running one of lower precedence ({@link LeaseClaim.cancel}). With `batchWait`
 * (wall-clock seconds; 0 for off), once a slot frees while others still generate, new leases wait until every slot is idle
 * or that long has passed, then start as one wave: a new prompt's prefill stalls every slot already decoding. A lease of
 * higher precedence than one running never waits for a wave. Single-threaded.
 */
export class ModelSlots {
	private readonly _running = new Set<Lease>();
	private readonly _waiting:Lease[] = [];
	/** When leases began waiting for the slots to go idle, while some still run. */
	private _heldSince:number | undefined;
	private _timer:ReturnType<typeof setTimeout> | undefined;
	/** How many characters a token holds for this model, learned from every reply that counts its prompt. */
	public readonly tokens = new TokenRatio();

	constructor(private _size:number | (()=>number) = 1, private _batchWait = 0) {}

	public get maxParallel():number {
		return typeof this._size === 'number' ? this._size : this._size();
	}

	/** From now on: a function is asked each time a lease may start. */
	public resize(size:number | (()=>number), batchWait:number):void {
		this._size = size;
		this._batchWait = batchWait;
		this.drain();
	}

	/** Runs `work` once a slot is free, and frees the slot when it ends; `signal` drops it while it waits. */
	public run<T>(priority:number, work:()=>Promise<T>, signal?:AbortSignal, claim:LeaseClaim = {}):Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const lease:Lease = {
				priority,
				precedence: claim.precedence ?? 0,
				cancel: claim.cancel,
				start: () => {
					signal?.removeEventListener('abort', drop);
					this._running.add(lease);
					// Work that throws before it returns frees its slot too.
					new Promise<T>((done) => done(work())).then(resolve, reject).finally(() => {
						this._running.delete(lease);
						this.drain();
					});
				},
			};
			const drop = ():void => {
				this._waiting.splice(this._waiting.indexOf(lease), 1);
				reject(signal!.reason ?? new Error('aborted'));
			};
			if (signal?.aborted) {
				reject(signal.reason ?? new Error('aborted'));
				return;
			}
			signal?.addEventListener('abort', drop, { once: true });
			const after = this._waiting.findIndex((other) => ranksBelow(other, lease));
			this._waiting.splice(after < 0 ? this._waiting.length : after, 0, lease);
			// An urgent one starts at once if a slot is free. Others asked for together start together: their drain waits for
			// the caller's own synchronous work.
			if (this.isUrgent(lease)) {
				this.drain();
			}
			else {
				queueMicrotask(() => this.drain());
			}
		});
	}

	/** Leases on these slots for model `id` on `provider`. */
	public on(provider:InferenceProvider, id:string):ModelLeases {
		let leases = 0;
		let idle = 0;
		const idleWhile = <T>(work:Promise<T>):Promise<T> => {
			idle += 1;
			return work.finally(() => {
				idle -= 1;
			});
		};
		const run:ModelRun = (priority, work, signal, claim) => {
			leases += 1;
			return this.run(priority, () => {
				// Its requests share one reasoning budget: each is told how much the ones before it thought, and what the last
				// that thought was allowed.
				let reasoningSpent = 0;
				let lastReasoningAllowance:number | undefined;
				return work(async (req) => {
					const res = await provider.chat({
						model: id,
						...req,
						tokens: this.tokens,
						reasoningSpent: reasoningSpent || undefined,
						lastReasoningAllowance,
						signal: req.signal && signal ? AbortSignal.any([req.signal, signal]) : req.signal ?? signal,
					});
					this.tokens.learn({ messages: req.messages, tools: req.tools }, res.promptTokens);
					// A reply the budget cut short spent all it was allowed, whatever the count says: 1.3 a word falls short of the
					// tokens a stream counts.
					const cut = !!res.truncated && !res.content;
					reasoningSpent += Math.max(reasoningTokens(res.reasoning), cut ? res.reasoningAllowance ?? 0 : 0);
					lastReasoningAllowance = res.reasoningAllowance ?? lastReasoningAllowance;
					return res;
				});
			}, signal, claim).finally(() => {
				leases -= 1;
			});
		};
		return { run, chat: (req) => run(CHAT_PRIORITY, (chat) => chat(req)), isBusy: () => leases > idle, idleWhile };
	}

	/** Whether `lease` starts at once while a slot is free, never held for a wave: an urgent one, or one above one running. */
	private isUrgent(lease:Lease):boolean {
		return lease.priority >= URGENT || [...this._running].some((running) => running.precedence < lease.precedence);
	}

	private drain():void {
		clearTimeout(this._timer);
		const held = this._batchWait > 0 && this._running.size > 0 && this._waiting.some((lease) => !this.isUrgent(lease));
		this._heldSince = held ? this._heldSince ?? performance.now() : undefined;
		const left = held ? this._batchWait * 1000 - (performance.now() - this._heldSince!) : 0;
		while (this._running.size < this.maxParallel && this._waiting[0] && (left <= 0 || this.isUrgent(this._waiting[0]))) {
			this._waiting.shift()!.start();
		}
		this.cutOff();
		if (left > 0) {
			this._timer = setTimeout(() => this.drain(), left);
			(this._timer as { unref?:()=>void }).unref?.();
		}
		else {
			this._heldSince = undefined;
		}
	}

	/** For each waiting lease no slot is free or freeing for, cuts off a running one of lower precedence, if one can be. */
	private cutOff():void {
		const running = [...this._running];
		let free = this.maxParallel - running.filter((lease) => !lease.isCut).length;
		for (const waiter of this._waiting) {
			if (free > 0) {
				free -= 1;
				continue;
			}
			const lowest = running.filter((lease) => lease.cancel && !lease.isCut).reduce<Lease | undefined>((low, lease) => (!low || ranksBelow(lease, low) ? lease : low), undefined);
			if (!lowest || lowest.precedence >= waiter.precedence) {
				return;
			}
			lowest.isCut = true;
			lowest.cancel!();
		}
	}
}
