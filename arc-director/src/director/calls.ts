import type { ArcResult } from '../arc/arc-types.js';
import { Character } from '../character/Character.js';
import type { MoveOpts } from '../world/mover.js';
import type { Vec } from '../world/world-types.js';
import type { RunnerCall } from './director-types.js';

/**
 * Moves the character running `call` until in reach of `target` (`within`, default `withWorld` `getReach` with the step's
 * `with`, else its verb), following it as it moves, or sooner once `check` gives a reason. Ends, stopped, with the step.
 * Fails only when there is no way there.
 */
export async function goTo<TCtx, TArgs>(call:RunnerCall<TCtx, Character<TCtx>, TArgs>, target:string, opts?:MoveOpts):Promise<ArcResult> {
	// It reaches with what the step uses: its `with` (`strike(Wolf, with=Sword)`), else the verb (`steal`).
	const { with: tool } = call.args as { with?:unknown };
	return call.stopped() ?? call.runner.move({ target }, call.verb, { ...typeof tool === 'string' && tool ? { using: tool } : {}, ...opts });
}

/** Moves the character running `call` to `point`, as {@link goTo} does to a target. */
export async function goToPoint<TCtx, TArgs>(call:RunnerCall<TCtx, Character<TCtx>, TArgs>, point:Vec, opts?:MoveOpts):Promise<ArcResult> {
	return call.stopped() ?? call.runner.move({ point }, call.verb, opts);
}

/** Whether a character in this scene runs `call`, with its body, not a gamemaster or a collective. */
export function isByCharacter<TCtx>(call:RunnerCall<TCtx>):call is RunnerCall<TCtx, Character<TCtx>> {
	return call.runner instanceof Character && call.ctx !== undefined;
}
