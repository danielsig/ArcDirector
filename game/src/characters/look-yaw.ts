import type { GameObject } from '@arc-director/kindling';
import { FollowCamera } from '../engine/components';
import { PlayerInput } from './PlayerInput';

/** The way `go` looks, as a yaw (0 faces −Z): its body's facing, or, the player as a bodiless camera, the camera's. */
export function lookYaw(go:GameObject):number {
	let yaw = go.transform.yaw;
	if (go.getComponent(PlayerInput)?.embodied === false) {
		go.world?.forEachComponent(FollowCamera, (cam) => {
			yaw = cam.yaw;
		});
	}
	return yaw;
}
