import { MeshRenderer, humanBone, yawToForward, type GameObject, type Renderer } from '@arc-director/kindling';
import * as THREE from 'three';

/** How far in front of the face the camera stands (m), how far over the eyes it looks from (m), and how wide it sees (degrees). */
const DISTANCE = 0.85;
const RISE = 0.04;
const FOV = 26;
/** How far under the head bone it looks (m), so the face and a little of the shoulders fill the picture. */
const DROP = 0.02;
/** Pixels across the picture. */
const WIDTH = 256;

const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 40);
const head = new THREE.Vector3();

/**
 * A head shot of `go` as it stands in the world now, from the front, as a data URL: none while it is out of sight or its
 * model has not loaded.
 */
export function shootPortrait(view:Renderer, go:GameObject):string | undefined {
	const mesh = go.getComponent(MeshRenderer)?.mesh;
	const bone = mesh && humanBone(mesh, 'head');
	if (!bone || !go.isInSight) {
		return undefined;
	}
	bone.getWorldPosition(head);
	const ahead = yawToForward(go.transform.yaw);
	camera.position.set(head.x + ahead.x * DISTANCE, head.y + RISE, head.z + ahead.z * DISTANCE);
	camera.lookAt(head.x, head.y - DROP, head.z);
	return view.snapshot(camera, WIDTH);
}
