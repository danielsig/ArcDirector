import { ShoulderCamera, type Vec3 } from '@arc-director/kindling';
import { PlayerInput } from '../characters/PlayerInput';
import { enclosureAt, Interior } from '../kit/houses/interior';
import { Appearance, EYE_LINE } from './components';
import { Order } from './order';

/** How far under a house's ceiling a camera indoors stays (m): below its beams, with room for the lens. */
const UNDER_CEILING = 0.45;

/** Kindling's view over the shoulder, turning about the body it follows where `FollowCamera` looks. */
export class DemoShoulderCamera extends ShoulderCamera {
	public static override order = Order.camera;
	// Close over the right shoulder, the body filling the left of the view.
	public override distance = 2.3;
	public override shoulder = 0.75;

	public override lateUpdate(dt:number):void {
		const body = this.gameObject.world?.findByID(this.targetID)?.getComponent(Appearance);
		if (body) {
			this.pivotHeight = body.height * EYE_LINE;
		}
		super.lateUpdate(dt);
	}

	/**
	 * Indoors, it stays in the house it looks into, under its ceiling's beams: never up among the floors over it. Following
	 * a free camera, which has no body to hide, it keeps its distance whatever stands between.
	 */
	protected override getClearPart(pivot:Vec3, want:Vec3):number {
		const world = this.gameObject.world;
		if (world?.findByID(this.targetID)?.getComponent(PlayerInput)?.embodied === false) {
			return 1;
		}
		const clear = super.getClearPart(pivot, want);
		const house = world && enclosureAt(world, pivot.x, pivot.z)?.getComponent(Interior);
		return house && !house.room ? Math.min(clear, house.getPartInside(pivot, want, UNDER_CEILING)) : clear;
	}
}
