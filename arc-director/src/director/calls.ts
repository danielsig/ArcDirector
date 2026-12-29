import type { ArcResult } from '../arc/arc-types.js';
import { Character } from '../character/Character.js';
import type { MoveOpts } from '../world/mover.js';
import type { Vec } from '../world/world-types.js';
import type { RunnerCall } from './director-types.js';
import type { Verbs } from './Verbs.js';

/**
 * Moves the character running `call` until in reach of `target` (`within`, default `withWorld` `getReach` with the step's
 * `with`, else its verb), following it as it moves, or sooner once `check` gives a reason. Ends, stopped, with the step.
 * Fails only when there is no way there.
 */
export async function goTo<TEntity, TArgs>(call:RunnerCall<TEntity, Character<TEntity>, TArgs>, target:string, opts?:MoveOpts):Promise<ArcResult> {
	// It reaches with what the step uses: its `with` (`strike(Wolf, with=Sword)`), else the verb (`steal`).
	const { with: tool } = call.args as { with?:unknown };
	return call.stopped() ?? call.runner.move({ target }, call.verb, { ...typeof tool === 'string' && tool ? { using: tool } : {}, ...opts });
}

/** Moves the character running `call` to `point`, as {@link goTo} does to a target. */
export async function goToPoint<TEntity, TArgs>(call:RunnerCall<TEntity, Character<TEntity>, TArgs>, point:Vec, opts?:MoveOpts):Promise<ArcResult> {
	return call.stopped() ?? call.runner.move({ point }, call.verb, opts);
}

/**
 * The time `call`'s step takes once in reach, before its effect: its runner's kit's `durations`, else its verb's
 * ({@link Verbs.withDuration}). None once that time has passed, and the effect may land; else how the step ended: stopped,
 * or failed with the reason the game gave.
 */
export async function timed<TEntity>(call:RunnerCall<TEntity>, verbs:Verbs<TEntity>):Promise<ArcResult | undefined> {
	const duration = call.runner.currentKit.durations?.[call.verb] ?? verbs.getDuration(call.verb);
	const given = typeof duration === 'function' ? duration(call) : duration;
	if (given === undefined || typeof given === 'number') {
		const waited = given ? await call.wait(given) : undefined;
		return waited?.status === 'ok' ? undefined : waited;
	}
	const aborted = new Promise<'stopped'>((done) => (call.signal.aborted ? done('stopped') : call.signal.addEventListener('abort', () => done('stopped'), { once: true })));
	const outcome = await Promise.race([given, aborted]);
	if (outcome === 'stopped') {
		return call.stopped() ?? { status: 'stopped', verb: call.verb };
	}
	return outcome && !outcome.ok ? { status: 'failed', verb: call.verb, reason: outcome.reason ?? 'it did not happen' } : call.stopped();
}

/** Whether `call` is a character's own step, not one granted it (a block's, an item's effect): what it does to a thing it does by going to the thing. */
export function worksByHand<TEntity>(call:RunnerCall<TEntity>):call is RunnerCall<TEntity, Character<TEntity>> {
	return isByCharacter(call) && !call.isGranted;
}

/** Whether a character in this scene runs `call`, with its body, not a gamemaster or a collective. */
export function isByCharacter<TEntity>(call:RunnerCall<TEntity>):call is RunnerCall<TEntity, Character<TEntity>> {
	return call.runner instanceof Character && call.body !== undefined;
}
