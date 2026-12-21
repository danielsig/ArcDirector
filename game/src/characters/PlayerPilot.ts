import { Component } from '@arc-director/kindling';
import { NPCInput } from './NPCInput';

/**
 * While claimed, an arc drives this body through `NPCInput` and WASD is ignored: for an act of the player's own
 * (`claim`), or for each walk an arc sends it on, whatever runs that arc (`steer`: a button it pressed, an order).
 * A canvas click or a move calls `interrupt`, which hands the body back and stops the arc.
 */
export class PlayerPilot extends Component {
	private _claimed:(()=>void) | null = null;
	private _yielded = false;
	/** Lets go of the claim the walk under way took ({@link steer}). */
	private _walkRelease:(()=>void) | null = null;
	/** The player took the body back from the walk under way: it is the player's until that walk ends. */
	private _isWalkTakenBack = false;

	public get claimed():boolean {
		return this._claimed !== null;
	}

	/** Take the body for one arc. Returns the release for this claim; a newer claim makes it a no-op. */
	public claim(onInterrupt:()=>void):()=>void {
		this._claimed = onInterrupt;
		return () => {
			if (this._claimed === onInterrupt) {
				this.release();
			}
		};
	}

	/**
	 * An arc walks the body: taken for the walk where nothing holds it already and the player has not taken it back from
	 * this walk, `onInterrupt` stopping what sent it.
	 */
	public steer(onInterrupt:()=>void):void {
		if (this.claimed || this._isWalkTakenBack) {
			return;
		}
		this._walkRelease = this.claim(() => {
			this._isWalkTakenBack = true;
			onInterrupt();
		});
	}

	/** The walk ended: the claim {@link steer} took is let go, and the next walk may take the body. */
	public arrive():void {
		this._walkRelease?.();
		this._walkRelease = null;
		this._isWalkTakenBack = false;
	}

	public interrupt():void {
		const stop = this._claimed;
		if (!stop) {
			return;
		}
		this.release();
		this._yielded = true;
		stop();
	}

	/** True once after `interrupt`, so that click does not also use an item. */
	public consumeYield():boolean {
		const yielded = this._yielded;
		this._yielded = false;
		return yielded;
	}

	private release():void {
		this._claimed = null;
		const npc = this.gameObject.getComponent(NPCInput);
		if (npc) {
			npc.destinationPoint = null;
		}
	}
}
