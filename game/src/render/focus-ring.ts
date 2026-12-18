import { addMeshEffect, type Vec3 } from '@arc-director/kindling';
import * as THREE from 'three';

/** How a {@link focusRing} looks: its color, how wide it is (m), and whether it is drawn in dashes. */
export interface FocusRingLook {
	color:string;
	radius:number;
	dashed:boolean;
}

/** Pixels across the ring's picture. */
const SIZE = 128;
/** The ring's stroke, as a share of its picture. */
const STROKE = 0.09;
/** Dashes round a dashed ring. */
const DASHES = 14;
/** How fast a ring turns (radians/s), so it reads as a marker and not as the ground. */
const SPIN = 0.6;

const pictures = new Map<string, THREE.CanvasTexture>();

/** The ring as a picture, drawn once per look and shared. */
function ringPicture({ color, dashed }:FocusRingLook):THREE.CanvasTexture {
	const key = `${color}|${dashed}`;
	let picture = pictures.get(key);
	if (picture) {
		return picture;
	}
	const canvas = document.createElement('canvas');
	canvas.width = SIZE;
	canvas.height = SIZE;
	const draw = canvas.getContext('2d')!;
	const r = SIZE * (0.5 - STROKE);
	draw.lineWidth = SIZE * STROKE;
	if (dashed) {
		const step = (2 * Math.PI * r) / DASHES;
		draw.setLineDash([step * 0.55, step * 0.45]);
	}
	draw.strokeStyle = 'rgba(20, 12, 4, 0.55)';
	draw.lineWidth = SIZE * STROKE * 1.6;
	draw.beginPath();
	draw.arc(SIZE / 2, SIZE / 2, r, 0, Math.PI * 2);
	draw.stroke();
	draw.strokeStyle = color;
	draw.lineWidth = SIZE * STROKE;
	draw.beginPath();
	draw.arc(SIZE / 2, SIZE / 2, r, 0, Math.PI * 2);
	draw.stroke();
	picture = new THREE.CanvasTexture(canvas);
	picture.colorSpace = THREE.SRGBColorSpace;
	pictures.set(key, picture);
	return picture;
}

/**
 * A ring flat on the ground round the feet of whoever `follow` gives, slowly turning, for as long as it gives one; it is
 * gone the first frame it gives none.
 */
export function focusRing(scene:THREE.Object3D, look:FocusRingLook, follow:()=>Vec3 | undefined):void {
	const material = new THREE.MeshBasicMaterial({ map: ringPicture(look), transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 });
	const ring = new THREE.Mesh(new THREE.PlaneGeometry(look.radius * 2, look.radius * 2).rotateX(-Math.PI / 2), material);
	addMeshEffect(scene, ring, (age) => {
		const feet = follow();
		if (!feet) {
			return false;
		}
		ring.position.set(feet.x, feet.y + 0.04, feet.z);
		ring.rotation.y = age * SPIN;
		return true;
	});
}
