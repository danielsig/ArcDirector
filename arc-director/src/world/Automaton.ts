import { ArcRunner } from '../character/arc-runner.js';

/**
 * A thing that runs arcs of its own while it has any: a machine at work, a bell that tolls. It has no mind and no kit:
 * every step it runs is granted by what gave it the arc. It stands where its thing stands, so what it says is heard
 * from there, by its thing's name. The director makes one for a thing as it is first given an arc (a control's block),
 * and drops it once it is idle.
 */
export class Automaton<TEntity = unknown> extends ArcRunner<TEntity> {
	/** No mind thinks for it: what it runs, others give it. */
	public get mind():undefined {
		return undefined;
	}

	/** It acts for itself. */
	public get voice():ArcRunner<TEntity> {
		return this;
	}

	/** No mind thinks for it, and it answers to no one. */
	public get owner():undefined {
		return undefined;
	}

	/** It stands in the world, as its thing. */
	public get embodied():true {
		return true;
	}
}
