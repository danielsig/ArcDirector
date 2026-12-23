import { BoxCollider, GameObject, inBounds } from '@arc-director/kindling';
import { Light } from '../../engine/components';
import { Flies } from '../../engine/Flies';
import type { DemoWorld } from '../../engine/demo-world';
import { Tabletop } from '../furniture/furniture';
import { Candlelight } from './Candlelight';
import { sceneBuildings, type Building } from '../houses/buildings';
import { PROP_FOOTPRINT, PROP_HEIGHT, PROP_TOP, type DressingProp } from './dressing-plan';
import { PROP_LIGHT, type PropLight } from './prop-meshes';

/** Name of the invisible obstacle objects, so paths can tell them apart. */
export const DRESSING_NAME = 'Dressing';

/** Props resting this far above the ground under them (jars on a shelf, a lantern on a table) block nothing. */
const ON_THE_GROUND = 0.3;

/**
 * Solid footprints for the big dressing props: a cylinder for round ones, a box (widened to stay
 * axis-aligned when turned) for the rest. Rebuilt from the
 * whole plan, so call it whenever chunks load. Unnamed for sight: NPCs never see them, they only
 * walk around them. A prop with a top others rest on (a table) is a {@link Tabletop} too.
 */
export function syncDressingColliders(world:DemoWorld):void {
	for (const go of world.objects.filter((o) => o.name === DRESSING_NAME)) {
		world.remove(go);
	}
	world.terrain.plan.props.forEach((spot, i) => {
		const foot = PROP_FOOTPRINT[spot.prop];
		if (!foot || spot.y - (world.terrain.sample(spot.x, spot.z)?.worldY ?? 0) > ON_THE_GROUND) {
			return;
		}
		const go = new GameObject(`dressing_${spot.prop}_${i}`, DRESSING_NAME);
		go.transform.position.x = spot.x;
		go.transform.position.y = spot.y;
		go.transform.position.z = spot.z;
		const cos = Math.abs(Math.cos(spot.yaw));
		const sin = Math.abs(Math.sin(spot.yaw));
		go.addComponent(BoxCollider, foot.round
			? { size: { x: foot.w, y: 1, z: foot.w }, shape: 'cylinder' }
			: { size: { x: foot.w * cos + foot.d * sin, y: 1, z: foot.w * sin + foot.d * cos } });
		const top = PROP_TOP[spot.prop];
		if (top !== undefined) {
			go.transform.yaw = spot.yaw;
			go.addComponent(Tabletop, { top: spot.y + top, w: foot.w, d: foot.d, isRound: !!foot.round });
		}
		world.add(go);
	});
}

/** Props flies hover over. */
const FLY_BAIT = new Set(['rottenBasket']);

/**
 * Flies over each rotten thing in the plan, once each: they are looks only, so a spot that already has them keeps
 * them. Call it with `syncDressingColliders`.
 */
export function syncDressingFlies(world:DemoWorld):void {
	for (const spot of world.terrain.plan.props) {
		if (!FLY_BAIT.has(spot.prop)) {
			continue;
		}
		const name = `flies_${spot.x.toFixed(2)}_${spot.z.toFixed(2)}`;
		if (world.objects.some((o) => o.id === name)) {
			continue;
		}
		const go = new GameObject(name, 'Flies');
		go.transform.position.x = spot.x;
		go.transform.position.y = spot.y + (PROP_HEIGHT[spot.prop] ?? 0);
		go.transform.position.z = spot.z;
		go.addComponent(Flies);
		world.add(go);
	}
}

/** A candle's or lantern's light: warm, falling off gently and flickering a little. */
const CANDLELIGHT = { color: 0xffa850, decay: 1, intensityFlicker: 0.35, intensityFlickerSpeed: 0.5 } as const;

/** How bright a flame that lights its whole house is (`EntityLegend.flamesLightRoom`): a faint glow out to the walls. */
const ROOM_FLAME_INTENSITY = 6;

/** A flame's light and whether it casts shadows: in a house whose flames light it, out to its farthest corner, else its own. */
function flameLight(spot:DressingProp, light:PropLight, houses:readonly Building[]):PropLight & { castShadow:boolean } {
	const house = houses.find((b) => b.door.flamesLightRoom && inBounds(b.inside, spot.x, spot.z));
	if (!house) {
		return { ...light, castShadow: false };
	}
	const { minX, maxX, minZ, maxZ } = house.inside;
	return { y: light.y, range: Math.hypot(maxX - minX, maxZ - minZ, house.wallHeight), intensity: ROOM_FLAME_INTENSITY, castShadow: true };
}

/**
 * A {@link Candlelight} at the flame of each lit candle and lantern in the plan (`PROP_LIGHT`), once each; one whose
 * prop is gone goes too. Call it with `syncDressingColliders`.
 */
export function syncCandlelight(world:DemoWorld):void {
	const wanted = new Map<string, { x:number; y:number; z:number; light:PropLight & { castShadow:boolean } }>();
	const houses = sceneBuildings(world.terrain);
	for (const spot of world.terrain.plan.props) {
		const own = PROP_LIGHT[spot.prop];
		if (own) {
			const light = flameLight(spot, own, houses);
			wanted.set(`candlelight_${spot.prop}_${spot.x.toFixed(2)}_${spot.y.toFixed(2)}_${spot.z.toFixed(2)}`, { x: spot.x, y: spot.y + light.y, z: spot.z, light });
		}
	}
	for (const go of world.objects.filter((o) => o.getComponent(Candlelight))) {
		if (!wanted.delete(go.id)) {
			world.remove(go);
		}
	}
	for (const [id, { x, y, z, light }] of wanted) {
		const go = new GameObject(id, 'Candlelight');
		go.transform.position.x = x;
		go.transform.position.y = y;
		go.transform.position.z = z;
		go.addComponent(Light, { ...CANDLELIGHT, intensity: light.intensity, range: light.range, castShadow: light.castShadow, enabled: false });
		go.addComponent(Candlelight, { baseIntensity: light.intensity });
		world.add(go);
	}
}
