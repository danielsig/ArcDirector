import type { ArcResult } from '../arc/arc-types.js';
import { writtenText, type NameOf } from '../character/text-with-ids.js';
import type { ArcDirector } from './ArcDirector.js';
import type { RunnerCall } from './director-types.js';
import { Feature } from './Feature.js';

/**
 * A rule in code on what one verb makes, whoever runs it, as an `ArgCheck` is on one arg: handed what `call` would make
 * (the verb's `makes`, else its args), it gives why that may not be, or nothing.
 * `(sword:Sword) => (sword.level > 99 ? 'Sword max level cannot exceed 99' : undefined)`. `name` is the reader's name for
 * an id: call it for each character or thing the words name, so each mind reads its own name for it
 * (`(gift:Gift, name) => \`${name(gift.to)} has no room\``).
 */
export type VerbConstraint<TEntity = unknown> = (made:never, name:NameOf, call:RunnerCall<TEntity>)=>string | undefined;

/** Constraints by the verb whose makings each one rules on. */
export interface VerbConstraints<TEntity = unknown> {
	readonly [verb:string]:VerbConstraint<TEntity>;
}

/**
 * Verb constraints (`withVerbConstraints`): each rules on what its verb would make before the step starts, at the gate
 * every host verb passes, so it holds for any runner, bodiless ones too. A reason refuses the step, and nothing is made.
 */
export class VerbConstraintsFeature<TEntity = unknown> extends Feature<TEntity> {
	private _constraints:VerbConstraints<TEntity> = {};

	/** Adds `constraints`, each in place of the one its verb had. One for a verb there is none of throws. */
	public add(constraints:VerbConstraints<TEntity>):void {
		const unknown = Object.keys(constraints).find((verb) => !this.director.verbs.get(verb));
		if (unknown !== undefined) {
			throw new Error(`a constraint on ${unknown}: no such verb`);
		}
		this._constraints = { ...this._constraints, ...constraints };
	}

	/** Why what `call` would make may not be, by its verb's constraint. */
	public override refuses(call:RunnerCall<TEntity>):ArcResult | undefined {
		const constraint = this._constraints[call.verb];
		const reason = constraint && writtenText((name) => constraint(this.director.verbs.madeBy(call) as never, name, call));
		return reason === undefined ? undefined : { status: 'failed', verb: call.verb, reason };
	}
}

declare module './ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link VerbConstraintsFeature}, after `withVerbs`: constraints by verb, each ruling on what a step of it would make
		 * before it starts, `withVerbConstraints({ forge: (sword:Sword) => (sword.level > 99 ? 'Sword max level cannot exceed 99' : undefined) })`.
		 * A second call adds to them, each verb's own in place of the one it had.
		 */
		withVerbConstraints(constraints:VerbConstraints<TEntity>):this;
		getVerbConstraints():VerbConstraintsFeature<TEntity> | undefined;
	}
}
export function withVerbConstraints<TEntity>(this:ArcDirector<TEntity>, constraints:VerbConstraints<TEntity>):ArcDirector<TEntity> {
	this.configureFeature(VerbConstraintsFeature<TEntity>, () => new VerbConstraintsFeature<TEntity>());
	this.getFeature(VerbConstraintsFeature<TEntity>)!.add(constraints);
	return this;
}
