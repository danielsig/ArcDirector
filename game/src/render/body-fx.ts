import { afterimage, shockwave } from '@arc-director/kindling';
import * as THREE from 'three';
import { healLight, middleOf, runeCircle, sparkle, type Stance } from './spell-fx';

/**
 * A player taking on a body, and leaving it: a magic circle, a shaft of light and a body that cools from light to flesh;
 * and, leaving, a violet ghost where it stood, dissolving in sparkles.
 */

const LIGHT = 0xfff3c4;
const SPIRIT = 0xb58cff;
/** How long the circle and the shaft stand before the light lands on the body (s). */
const GATHER = 0.5;
/** The body, lit: how it cools. */
const BODY_LIGHT = { color: LIGHT, opacity: 0.95, life: 0.9 };
const GHOST = { color: SPIRIT, opacity: 0.8, life: 1.1 };
const ARRIVE_RING = { radius: 3.2, width: 0.3, life: 0.8, color: LIGHT };
const LEAVE_RING = { radius: 1.8, width: 0.2, life: 0.7, color: SPIRIT };
const LEAVE_SPARKLES = 22;

/** A body coming to be at `stance`, shown as `model`. */
export function bodyArrives(scene:THREE.Object3D, stance:Stance, model:THREE.Object3D | null):void {
	const here = ():Stance => stance;
	runeCircle(scene, here, (age) => (age >= GATHER * 1.6 ? { at: GATHER * 1.6, outcome: 'hit', landed: true } : null), SPIRIT);
	healLight(scene, { from: () => middleOf(stance), caster: here, target: here, seconds: GATHER, outcome: lands(GATHER) });
	shockwave(scene, stance.feet, ARRIVE_RING);
	if (model) {
		afterimage(scene, model, BODY_LIGHT);
	}
}

/** The body at `stance`, shown as `model` until now, let go of. */
export function bodyLeaves(scene:THREE.Object3D, stance:Stance, model:THREE.Object3D | null):void {
	if (model) {
		afterimage(scene, model, GHOST);
	}
	shockwave(scene, stance.feet, LEAVE_RING);
	for (let i = 0; i < LEAVE_SPARKLES; i += 1) {
		sparkle(scene, middleOf(stance).setY(stance.feet.y + stance.height * (i / LEAVE_SPARKLES) + 0.4), 0.035 * i);
	}
}

/** A spell's outcome that is a hit `seconds` from its first being asked. */
function lands(seconds:number):()=>'hit' | undefined {
	const at = performance.now() + seconds * 1000;
	return () => (performance.now() >= at ? 'hit' : undefined);
}
