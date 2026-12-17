import * as THREE from 'three';
import { blob, hash, mergeParts, solidMesh, type PosedPart } from '@arc-director/kindling';
import { range } from 'arc-director/utils';
import { PALETTE, toon } from '../../render/toon';

/**
 * What a house shows above the floor that is walked in: a half-timbered band for each floor over it, each stepping out
 * over the one below (the jetty), with windows that glow at dusk and flower boxes on the first, and dormers in its roof.
 * They are looks: no one stands in them.
 */

/** How tall a floor over the ground floor stands, and how far each steps out over the one below, in meters. */
export const UPPER_FLOOR = { height: 2.3, jetty: 0.25 } as const;

/** A window of an upper floor: its glass's width and height, and its sill over its floor. */
const PANE = { width: 0.9, height: 1.1, sill: 0.65 } as const;
/** A dormer's window, and how high over the eaves its face starts and its gable's peak stands. */
const DORMER = { width: 1.2, pane: 0.6, sill: 1.0, top: 2.2, peak: 2.95 } as const;

/** How many windows in three glow at dusk. */
const LIT = 2 / 3;

/** The materials a house's upper floors are drawn in: each house its own, as its roof vanishes on its own. */
export interface FacadeMats {
	plaster:THREE.Material;
	timber:THREE.Material;
	lit:THREE.Material;
	dark:THREE.Material;
	planter:THREE.Material;
	blooms:THREE.Material[];
}

export function facadeMats():FacadeMats {
	return {
		plaster: toon(PALETTE.plaster),
		timber: toon(PALETTE.timber),
		lit: toon(0xffcf6b, { emissive: 0xffa53a, emissiveIntensity: 1.1, outline: false }),
		dark: toon(0x39424f),
		planter: toon(PALETTE.wood),
		blooms: [toon(PALETTE.flower), toon(PALETTE.flowerGold), toon(0xe58bb0)],
	};
}

const box = (w:number, h:number, d:number):THREE.BufferGeometry => new THREE.BoxGeometry(w, h, d);

/** A face of a band: its length, how far out from the middle it stands, and its yaw (its outside is local +Z). */
interface Face {
	len:number;
	out:number;
	ry:number;
}

/**
 * The floors over the ground floor of a wing whose wall line is `halfW` × `halfD` from its middle, from `wallY` up:
 * `floors - 1` bands, each `jetty` wider all round than the one below. Its windows are lit by `seed`; flower boxes hang
 * under every other window of the first band on its front, the side of local Z that `front` names.
 */
export function createUpperFloors(halfW:number, halfD:number, wallY:number, floors:number, front:number, seed:number, mats:FacadeMats):THREE.Group {
	const g = new THREE.Group();
	for (let k = 1; k < floors; k++) {
		const [bw, bd] = [halfW + k * UPPER_FLOOR.jetty, halfD + k * UPPER_FLOOR.jetty];
		const y0 = wallY + (k - 1) * UPPER_FLOOR.height;
		const body = solidMesh(box(bw * 2, UPPER_FLOOR.height, bd * 2), mats.plaster);
		body.position.y = y0 + UPPER_FLOOR.height / 2;
		g.add(body);
		const faces:Face[] = [{ len: bw * 2, out: bd, ry: 0 }, { len: bw * 2, out: bd, ry: Math.PI }, { len: bd * 2, out: bw, ry: Math.PI / 2 }, { len: bd * 2, out: bw, ry: -Math.PI / 2 }];
		const timber:PosedPart[] = [];
		const panes:{ [lit:string]:PosedPart[] } = { lit: [], dark: [] };
		const planters:PosedPart[] = [];
		const blooms:PosedPart[][] = mats.blooms.map(() => []);
		faces.forEach((face, f) => {
			// A part `u` along the face, `y` up its band and `off` out from it, turned with the face.
			const on = (geo:THREE.BufferGeometry, u:number, y:number, off:number, rz = 0):PosedPart => ({
				geo,
				x: u * Math.cos(face.ry) + (face.out + off) * Math.sin(face.ry),
				y: y0 + y,
				z: -u * Math.sin(face.ry) + (face.out + off) * Math.cos(face.ry),
				ry: face.ry,
				rz,
			});
			const count = Math.max(1, Math.floor(face.len / 2.4));
			const windows = range(count).map((i) => -face.len / 2 + ((i + 0.5) * face.len) / count);
			// Posts a meter or so apart, where no window is; rails at the floor, the sills and the top; a brace at each end.
			const posts = Math.max(2, Math.round(face.len));
			for (let j = 0; j <= posts; j++) {
				const u = -face.len / 2 + (j * face.len) / posts;
				if (windows.every((w) => Math.abs(u - w) > PANE.width / 2 + 0.1)) {
					timber.push(on(box(0.12, UPPER_FLOOR.height, 0.06), u, UPPER_FLOOR.height / 2, 0.02));
				}
			}
			for (const y of [0.06, PANE.sill - 0.08, UPPER_FLOOR.height - 0.06]) {
				timber.push(on(box(face.len, 0.12, 0.06), 0, y, 0.02));
			}
			const step = face.len / posts;
			const brace = Math.hypot(step, PANE.sill);
			const tilt = Math.atan2(step, PANE.sill);
			timber.push(on(box(0.1, brace, 0.05), -face.len / 2 + step / 2, PANE.sill / 2, 0.025, tilt), on(box(0.1, brace, 0.05), face.len / 2 - step / 2, PANE.sill / 2, 0.025, -tilt));
			windows.forEach((u, i) => {
				const mid = PANE.sill + PANE.height / 2;
				timber.push(on(box(PANE.width + 0.16, PANE.height + 0.16, 0.05), u, mid, 0.02));
				panes[hash(seed + k, f, i) < LIT ? 'lit' : 'dark']!.push(on(box(PANE.width, PANE.height, 0.04), u, mid, 0.04));
				timber.push(on(box(0.05, PANE.height, 0.03), u, mid, 0.07), on(box(PANE.width, 0.05, 0.03), u, mid, 0.07));
				// Under every other window of the first floor up, on the front.
				if (k === 1 && Math.cos(face.ry) === front && i % 2 === 0) {
					planters.push(on(box(PANE.width, 0.18, 0.24), u, PANE.sill - 0.18, 0.14));
					range(5).forEach((b) => blooms[b % blooms.length]!.push(on(blob(0.1, 0.08, 0.1), u - 0.36 + b * 0.18, PANE.sill - 0.05, 0.14)));
				}
			});
		});
		g.add(solidMesh(mergeParts(timber), mats.timber));
		Object.entries(panes).filter(([, parts]) => parts.length > 0).forEach(([lit, parts]) => g.add(solidMesh(mergeParts(parts), lit === 'lit' ? mats.lit : mats.dark, false)));
		if (planters.length > 0) {
			g.add(solidMesh(mergeParts(planters), mats.planter));
			blooms.forEach((parts, i) => g.add(solidMesh(mergeParts(parts), mats.blooms[i]!, false)));
		}
	}
	return g;
}

/** A gable's roof over a dormer: two slopes from `eave` up to `peak` across `half` either side of X = 0, from Z `z0` back to `z1`. */
function prism(half:number, eave:number, peak:number, z0:number, z1:number):THREE.BufferGeometry {
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute([
		-half, eave, z0, 0, peak, z0, half, eave, z0,
		-half, eave, z1, 0, peak, z1, half, eave, z1,
	], 3));
	geo.setIndex([0, 2, 1, 0, 1, 4, 0, 4, 3, 2, 5, 4, 2, 4, 1]);
	geo.computeVertexNormals();
	return geo;
}

/**
 * `count` dormers in the slope on the +Z side of a roof whose eaves stand `hd` out from its ridge, `rise` below it,
 * from `eaveY` up, spaced along `hw` either side of its middle: each a plastered face with a window, under a gable
 * of the roof's own `roof` material. None where the roof is too low to hold one.
 */
export function createDormers(count:number, hw:number, hd:number, eaveY:number, rise:number, seed:number, roof:THREE.Material, mats:FacadeMats):THREE.Group {
	const g = new THREE.Group();
	if (count === 0 || rise < DORMER.peak + 0.4) {
		return g;
	}
	// Where the roof stands `y` over the eaves, out from the ridge.
	const zAt = (y:number):number => hd * (1 - y / rise);
	const [face, back, tip] = [zAt(DORMER.sill - 0.1), zAt(DORMER.top), zAt(DORMER.peak)];
	const half = DORMER.width / 2;
	const fronts:PosedPart[] = [];
	const caps:PosedPart[] = [];
	range(count).forEach((i) => {
		const x = -hw + ((i + 0.5) * hw * 2) / count;
		const tall = DORMER.top - 0.5;
		fronts.push({ geo: box(DORMER.width, tall, face - back), x, y: eaveY + 0.5 + tall / 2, z: (face + back) / 2 });
		caps.push({ geo: prism(half + 0.15, DORMER.top - 0.05, DORMER.peak, face + 0.15, tip), x, y: eaveY });
		const pane = solidMesh(box(DORMER.pane, DORMER.top - DORMER.sill - 0.3, 0.04), hash(seed, i, 7) < LIT ? mats.lit : mats.dark, false);
		pane.position.set(x, eaveY + (DORMER.sill + DORMER.top - 0.3) / 2, face + 0.02);
		g.add(pane);
	});
	g.add(solidMesh(mergeParts(fronts), mats.plaster), solidMesh(mergeParts(caps), roof));
	return g;
}
