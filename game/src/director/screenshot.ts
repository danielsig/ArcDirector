import * as THREE from 'three';
import type { JsonSchema, ScreenshotView } from 'arc-director';
import type { DemoWorld } from '../engine/demo-world';

/** How high the camera stands for each meter it stands back, looking down at what it frames. */
const RISE = 30 / 22;
/** The way it looks from unless asked: the south, as the player's camera does. */
const SOUTH = [0, 1];
/** The nearest it comes to what it frames, m: indoors, a room; else the meadow round it. */
const NEAREST = { indoors: 14, outdoors: 37 };
const FOV = 50;
/** Ground kept around what it frames, m: room for a building's walls round its middle. */
const MARGIN = 8;
/** The longest it waits for what is new in the world to be drawn (its shaders built), and how often it looks, ms. */
const MOST_WAIT = 2000;
const WAIT_STEP = 50;

/** Until nothing is held back from the picture for its shaders, or {@link MOST_WAIT} passed. */
async function untilDrawn(renderer:{ readonly heldForShaders:number }):Promise<void> {
	for (let waited = 0; renderer.heldForShaders > 0 && waited < MOST_WAIT; waited += WAIT_STEP) {
		await new Promise((done) => setTimeout(done, WAIT_STEP));
	}
}

/** The game's own args to a screenshot (`ScreenshotOptions.args`). */
export const SCREENSHOT_ARGS:{ readonly [name:string]:JsonSchema } = {
	indoors: { type: 'boolean', description: 'true to see inside, roofs left out.' },
};

/**
 * Draws `world` as a screenshot frames it (`withScreenshot`), once what is new in it is drawn: from above, on the side it
 * is asked to look from (the south unless asked), far enough back that all it frames fits, with every roof left out
 * `indoors`. None where the world is not drawn.
 */
export function shootWorld(world:DemoWorld):(view:ScreenshotView)=>Promise<string | undefined> {
	const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 200);
	return async ({ center: [x = 0, z = 0], reach, from: [backX = 0, backZ = 0] = SOUTH, args }) => {
		const indoors = args.indoors === true;
		const { renderer } = world;
		if (!renderer) {
			return undefined;
		}
		await untilDrawn(renderer);
		const nearest = indoors ? NEAREST.indoors : NEAREST.outdoors;
		const distance = Math.max(nearest, (reach + MARGIN) / Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
		const target = new THREE.Vector3(x, 0, z);
		camera.position.copy(target).addScaledVector(new THREE.Vector3(backX, RISE, backZ).normalize(), distance);
		camera.far = distance * 3;
		camera.lookAt(target);
		const roofs = indoors ? world.native.getObjectsByProperty('name', 'roof').filter((roof) => roof.visible) : [];
		roofs.forEach((roof) => (roof.visible = false));
		const picture = renderer.snapshot(camera);
		roofs.forEach((roof) => (roof.visible = true));
		return picture;
	};
}
