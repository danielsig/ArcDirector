import * as THREE from 'three';
import { Component, mergeParts, solidMesh, type PosedPart } from '@arc-director/kindling';
import { BoxCollider, Light } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { PALETTE, toon } from '../../render/toon';
import { sharedMesh, thingAt, type Thing } from '../thing';

/** Its sizes, in meters: how tall its post, where its lantern's light burns, and how wide its foot is across. */
const LAMP = { post: 2.7, light: 2.62, across: 0.36 } as const;
/** How dark it is when the lamps are lit (`DemoWorld.darkness`). */
const LIT_FROM = 0.5;
/** Its light: warm, reaching a pool round its foot. Its shadow starts past its own lantern cage, which would shade all round it. */
const GLOW = { color: 0xffb060, intensity: 26, range: 8, decay: 1.3, shadowNear: 0.3 } as const;

/** How bright a lit lamp's glass glows. */
const GLASS_GLOW = 1.4;
/** Every lamp's glass: one material, so all of them light and go dark together. */
const glass = toon(0xffd27a, { emissive: 0xffa53a, emissiveIntensity: 0, outline: false });
glass.userData.shared = true;

/** A street lamp, lit while it is dark (`DemoWorld.darkness`): its lantern glows and its light shows. */
export class StreetLamp extends Component {
	public static override restsUnseen = true;

	public override update():void {
		const light = this.gameObject.getComponent(Light);
		const world = this.gameObject.world;
		if (!world) {
			return;
		}
		const isLit = world.darkness >= LIT_FROM;
		glass.emissiveIntensity = isLit ? GLASS_GLOW : 0;
		if (light) {
			light.enabled = isLit;
		}
	}
}

/** A lamp post: a stone foot, an iron post, and a lantern in an iron cage on top under a peaked cap. */
function createLampMesh():THREE.Group {
	const g = new THREE.Group();
	const iron = toon(PALETTE.iron, { rim: 0.35 });
	const add = (parts:PosedPart[], mat:THREE.Material):void => {
		g.add(solidMesh(mergeParts(parts), mat));
	};
	add([
		{ geo: new THREE.CylinderGeometry(0.16, 0.2, 0.35, 8), y: 0.175 },
	], toon(0x8a8276, { pattern: 'stone', patternScale: 0.18, patternInk: 0.5 }));
	const top = LAMP.post;
	add([
		{ geo: new THREE.CylinderGeometry(0.045, 0.06, top - 0.35, 7), y: 0.35 + (top - 0.35) / 2 },
		{ geo: new THREE.BoxGeometry(0.24, 0.03, 0.24), y: top },
		...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([s, t]) => ({ geo: new THREE.BoxGeometry(0.025, 0.3, 0.025), x: s! * 0.1, y: top + 0.165, z: t! * 0.1 })),
		{ geo: new THREE.ConeGeometry(0.19, 0.16, 4), y: top + 0.39, ry: Math.PI / 4 },
		{ geo: new THREE.TorusGeometry(0.04, 0.01, 4, 10), y: top + 0.5 },
	], iron);
	const pane = solidMesh(new THREE.BoxGeometry(0.17, 0.26, 0.17), glass, false);
	pane.position.y = top + 0.16;
	g.add(pane);
	return g;
}

/** Street lamps along a town's streets, lit from dusk to dawn. */
export const lampPost:Thing = {
	defs: ['lamp_post'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = thingAt(chunk, ent, `lamp_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Lamp');
		go.addComponent(DemoMeshRenderer, { meshID: 'lamp_post' });
		go.addComponent(BoxCollider, { size: { x: LAMP.across, y: 1, z: LAMP.across }, shape: 'cylinder' });
		go.addComponent(Light, { ...GLOW, castShadow: true, offsetY: LAMP.light, enabled: false });
		go.addComponent(StreetLamp);
		world.add(go);
	}),
	meshes: { lamp_post: sharedMesh(createLampMesh) },
};
