import { isArc, isOrder, type Arc, type ArcResult } from '../arc/arc-types.js';
import type { LawSpec, Law } from '../arc/laws.js';
import type { ArcHandler, ArcSessionOpts } from '../arc/run.js';
import { arcArg } from '../arc/wire.js';
import { ArcRunner, Meet, type ArcRunnerJSON, type SavedProgram } from '../character/arc-runner.js';
import { mapValues } from '../utils/collections.js';

/** `arc` with each step granted, however deep, but those of an order, which whoever takes it runs as its own. */
export function granted(arc:Arc):Arc {
	return arc.map((step) => ({ ...step, granted: true, args: isOrder(step) ? step.args : mapValues(step.args, (value) => (isArc(value) ? granted(value) : value)) }));
}

/** An automaton's part of a save: its runner part, and who set it at its work. */
export interface AutomatonJSON extends ArcRunnerJSON {
	user?:string;
}

/**
 * A thing that runs arcs of its own while it has any: a machine at work, a bell that tolls. It has no mind and no kit:
 * every step it runs, in its program or a law, is granted by what gave it, but the steps of an order (`command`),
 * which whoever takes it runs as its own, under its own kit. It orders those its features say it may (the one who set it
 * going, those it holds). It stands where its thing stands, so what it says is heard from there, by its thing's name. The director makes one for a thing as it is first given an arc (a control's block, a law), and drops it
 * once it is idle.
 */
export class Automaton<TEntity = unknown> extends ArcRunner<TEntity> {
	/** Who set its program going (a control's user), until the program ends: one its orders may reach. */
	public user:string | undefined;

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

	/** Runs `arc` as `ArcRunner.enact` does, each step granted ({@link granted}); a program's end ends its {@link user}'s hold. */
	public override async enact(arc:Arc, handler?:ArcHandler, sessionOpts?:ArcSessionOpts, meet = Meet.Merge, resume?:SavedProgram, open = false):Promise<ArcResult> {
		const user = this.user;
		const result = await super.enact(granted(arc), handler, sessionOpts, meet, resume, open);
		if (!handler && !this.liveArc && this.user === user) {
			this.user = undefined;
		}
		return result;
	}

	/** It acts from where its thing stands: never walked over to whom it speaks to or acts on. */
	protected override get canWalk():false {
		return false;
	}

	/** Keeps the law `spec` as `ArcRunner.addLaw` does, its steps granted ({@link granted}). */
	public override addLaw(spec:LawSpec, pinned = false):Law | undefined {
		const arc = arcArg(spec.arc, this.verbs);
		return arc && super.addLaw({ ...spec, arc: granted(arc) }, pinned);
	}

	public override toJSON():AutomatonJSON {
		return { ...super.toJSON(), ...this.user === undefined ? {} : { user: this.user } };
	}

	protected override loadJSON(json:AutomatonJSON):void {
		super.loadJSON(json);
		this.user = json.user;
	}
}
