/**
 * The context one model's slots share: a request waits until its tokens fit beside those of the requests under way, so
 * none of them overflows it. One with no other under way always goes.
 */
export class TokenRoom {
	private _taken = 0;
	private readonly _waiting = new Set<()=>void>();

	/** Runs `work`, which needs `tokens` of the `whole` context, once they fit; `signal` ends the wait. */
	public async run<T>(whole:number, tokens:number, work:()=>Promise<T>, signal?:AbortSignal):Promise<T> {
		while (this._taken > 0 && this._taken + tokens > whole) {
			await this.change(signal);
			signal?.throwIfAborted();
		}
		this._taken += tokens;
		try {
			return await work();
		}
		finally {
			this._taken -= tokens;
			const waiting = [...this._waiting];
			this._waiting.clear();
			waiting.forEach((wake) => wake());
		}
	}

	/** Until a request under way ends, or `signal` aborts. */
	private async change(signal?:AbortSignal):Promise<void> {
		let wake = ():void => {};
		await new Promise<void>((resolve) => {
			wake = resolve;
			this._waiting.add(wake);
			signal?.addEventListener('abort', wake, { once: true });
		});
		this._waiting.delete(wake);
		signal?.removeEventListener('abort', wake);
	}
}
