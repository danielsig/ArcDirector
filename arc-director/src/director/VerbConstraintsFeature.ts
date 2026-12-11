import type { ArcResult } from '../arc/arc-types.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from './ArcDirector.js';
import type { RunnerCall } from './director-types.js';
import { Feature } from './Feature.js';

/**
 * A rule in code on what one verb makes, whoever runs it, as an `ArgCheck` is on one arg: handed what `call` would make
 * (the verb's `makes`, else its args), it gives why that may not be, or nothing.
 * `(sword:Sword) => (sword.level > 99 ? 'Sword max level cannot exceed 99' : undefined)`.
 */
export type VerbConstraint<TCtx = unknown> = (made:never, call:RunnerCall<TCtx>)=>NamingText | undefined;

/** Constraints by the verb whose makings each one rules on. */
export interface VerbConstraints<TCtx = unknown> {
	readonly [verb:string]:VerbConstraint<TCtx>;
}

/**
 * Verb constraints (`withVerbConstraints`): each rules on what its verb would make before the step starts, at the gate
 * every host verb passes, so it holds for any runner, bodiless ones too. A reason refuses the step, and nothing is made.
 */
export class VerbConstraintsFeature<TCtx = unknown> extends Feature<TCtx> {
	private _constraints:VerbConstraints<TCtx> = {};

	/** Adds `constraints`, each in place of the one its verb had. One for a verb there is none of throws. */
	public add(constraints:VerbConstraints<TCtx>):void {
		const unknown = Object.keys(constraints).find((verb) => !this.director.verbs.get(verb));
		if (unknown !== undefined) {
			throw new Error(`a constraint on ${unknown}: no such verb`);
		}
		this._constraints = { ...this._constraints, ...constraints };
	}

	/** Why what `call` would make may not be, by its verb's constraint. */
	public override refuses(call:RunnerCall<TCtx>):ArcResult | undefined {
		const constraint = this._constraints[call.verb];
		const reason = constraint?.(this.director.verbs.madeBy(call) as never, call);
		return reason === undefined ? undefined : { status: 'failed', verb: call.verb, reason };
	}
}

declare module './ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/**
		 * {@link VerbConstraintsFeature}, after `withVerbs`: constraints by verb, each ruling on what a step of it would make
		 * before it starts, `withVerbConstraints({ forge: (sword:Sword) => (sword.level > 99 ? 'Sword max level cannot exceed 99' : undefined) })`.
		 * A second call adds to them, each verb's own in place of the one it had.
		 */
		withVerbConstraints(constraints:VerbConstraints<TCtx>):this;
		getVerbConstraints():VerbConstraintsFeature<TCtx> | undefined;
	}
}
export function withVerbConstraints<TCtx>(this:ArcDirector<TCtx>, constraints:VerbConstraints<TCtx>):ArcDirector<TCtx> {
	this.configureFeature(VerbConstraintsFeature<TCtx>, () => new VerbConstraintsFeature<TCtx>());
	this.getFeature(VerbConstraintsFeature<TCtx>)!.add(constraints);
	return this;
}
