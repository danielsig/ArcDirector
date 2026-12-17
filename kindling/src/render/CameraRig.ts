import { Component } from '../core/Component.js';

/**
 * What carries a view behind something it follows: what a host's input turns, and what its saves and tools read. Put it
 * on the object with the `Camera`; each kind of rig places that object its own way.
 */
export abstract class CameraRig extends Component {
	/** The id of the object it follows. */
	public targetID = '';
	/** The way it looks along the ground, in radians, 0 north. It eases toward `orbitYaw`. */
	public yaw = 0;
	/** The way the host's input turns it to. */
	public orbitYaw = 0;
	/** Radians down from level. */
	public pitch = 0;
	/** Meters from what it follows, between `minDistance` and `maxDistance`. */
	public distance = 0;
	public minDistance = 0;
	public maxDistance = 0;

	/** Follows `targetID` from now on, turning to look along `yaw`. */
	public follow(targetID:string, yaw:number):void {
		this.targetID = targetID;
		this.orbitYaw = yaw;
	}

	/** Jumps to where it is easing to. */
	public abstract snap():void;
}
