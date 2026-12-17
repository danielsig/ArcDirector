import * as THREE from 'three';
import { Component, hash, MeshRenderer, mergeParts, solidMesh, tube } from '@arc-director/kindling';
import { BoxCollider } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { PALETTE, toon } from '../../render/toon';
import { sharedMesh, thingAt, type Sense, type Thing } from '../thing';

/** Its sizes, in meters: the pole, the crossbar the cloth hangs from, and the cloth, its tails cut `notch` up its middle. */
const BANNER = { pole: 4.2, bar: 1.0, width: 0.8, length: 2.0, notch: 0.35 } as const;

const BLUE = new THREE.Color(0x2c3f8a);
const GOLD = new THREE.Color(0xd8a83a);

/** How wide the cloth's gold border is, as a share of its width. */
const BORDER = 0.09;

/**
 * Each banner's device in gold on its blue, by its def: whether the cloth is gold at `u` across (0 to 1, left to right)
 * and `v` down (0 at the crossbar).
 */
const DEVICES:{ readonly [def:string]:(u:number, v:number)=>boolean } = {
	// Two waves, one over the other.
	banner_river: (u, v) => [0.35, 0.5].some((at) => Math.abs(v - at - 0.035 * Math.sin(u * Math.PI * 4)) < 0.028),
	// A stag's head: a face, and an antler rising either side with a tine off it.
	banner_stag: (u, v) => {
		const [x, y] = [u - 0.5, v - 0.42];
		const face = Math.abs(x) < 0.07 - y * 0.25 && y > -0.02 && y < 0.14;
		const antler = Math.abs(Math.abs(x) - (0.1 - y * 0.9)) < 0.035 && y > -0.2 && y < 0;
		const tine = Math.abs(Math.abs(x) - 0.16) < 0.03 && y > -0.16 && y < -0.08;
		return face || antler || tine;
	},
};

/** A pole with a cloth that sways a little in the wind; a landmark to meet by. */
export class Banner extends Component {
	public static override restsUnseen = true;

	public sense():Sense {
		return {
			kind: 'Banner',
			tags: ['banner'],
			movable: false,
			examine: (name) => `${name} is a blue banner with gold on it, high on its pole.`,
		};
	}

	/** The cloth sways on its crossbar, each banner in its own time. */
	public override update():void {
		const cloth = this.gameObject.getComponent(MeshRenderer)?.mesh?.getObjectByName('cloth');
		const p = this.gameObject.transform.position;
		const t = (this.gameObject.world?.time ?? 0) + hash(p.x, p.z) * 10;
		if (cloth) {
			cloth.rotation.x = 0.06 * Math.sin(t * 1.3) + 0.03 * Math.sin(t * 2.9);
			cloth.rotation.z = 0.03 * Math.sin(t * 0.8);
		}
	}
}

/** The cloth: a grid hung from its top edge (at the origin) down -Y, swallow-tailed, its colors by `device`. */
function cloth(device:(u:number, v:number)=>boolean):THREE.BufferGeometry {
	const [cols, rows] = [16, 40];
	const pos:number[] = [];
	const col:number[] = [];
	const idx:number[] = [];
	for (let j = 0; j <= rows; j++) {
		const v = j / rows;
		for (let i = 0; i <= cols; i++) {
			const u = i / cols;
			// The tails: the bottom edge rises to the notch in the middle.
			const bottom = BANNER.length - BANNER.notch * (1 - Math.abs(u - 0.5) * 2);
			pos.push((u - 0.5) * BANNER.width, -v * bottom, 0.01 * Math.sin(u * Math.PI * 3));
			const isBorder = u < BORDER || u > 1 - BORDER || v < BORDER * 0.4 || v > 1 - BORDER * 0.45;
			const c = isBorder || device(u, v * (bottom / BANNER.length)) ? GOLD : BLUE;
			col.push(c.r, c.g, c.b);
		}
	}
	for (let j = 0; j < rows; j++) {
		for (let i = 0; i < cols; i++) {
			const a = j * (cols + 1) + i;
			idx.push(a, a + cols + 1, a + 1, a + 1, a + cols + 1, a + cols + 2);
		}
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
	geo.setIndex(idx);
	geo.computeVertexNormals();
	return geo;
}

/** A banner pole: a post with a cap, a crossbar out at its top with an end knob each side, and its cloth (`cloth`) hung from the bar. */
function createBannerMesh(def:string):THREE.Group {
	const g = new THREE.Group();
	const wood = toon(PALETTE.woodDark);
	const brass = toon(0xd8a83a, { rim: 0.4 });
	const top = BANNER.pole - 0.25;
	g.add(solidMesh(mergeParts([
		{ geo: new THREE.CylinderGeometry(0.06, 0.08, BANNER.pole, 8), y: BANNER.pole / 2 },
		{ geo: tube([{ x: -BANNER.bar / 2, y: top, z: 0.08 }, { x: BANNER.bar / 2, y: top, z: 0.08 }], 0.03, 6) },
	]), wood));
	g.add(solidMesh(mergeParts([
		{ geo: new THREE.SphereGeometry(0.1, 10, 8), y: BANNER.pole + 0.05 },
		...[-1, 1].map((side) => ({ geo: new THREE.SphereGeometry(0.045, 8, 6), x: (side * BANNER.bar) / 2, y: top, z: 0.08 })),
	]), brass));
	const hung = solidMesh(cloth(DEVICES[def]!), toon(0xffffff, { vertexColors: true, side: THREE.DoubleSide, rim: 0.15 }));
	hung.name = 'cloth';
	hung.position.set(0, top - 0.04, 0.12);
	g.add(hung);
	return g;
}

/** Banners on poles, their cloth facing the way their legend's `yaw` turns them (+Z unturned); a thin pole bodies walk round. */
export const banner:Thing = {
	defs: Object.keys(DEVICES),
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = thingAt(chunk, ent, `${ent.def}_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Banner');
		go.transform.yaw = ent.yaw ?? 0;
		go.addComponent(DemoMeshRenderer, { meshID: ent.def });
		go.addComponent(BoxCollider, { shape: 'cylinder', size: { x: 0.25, y: BANNER.pole, z: 0.25 } });
		go.addComponent(Banner);
		world.add(go);
	}),
	meshes: Object.fromEntries(Object.keys(DEVICES).map((def) => [def, sharedMesh(() => createBannerMesh(def))])),
};
