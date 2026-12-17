import * as THREE from 'three';
import { hash, yawToForward } from '@arc-director/kindling';
import { range } from 'arc-director/utils';

/**
 * Mountains on the horizon, for `Renderer.backdrop`: a far ring of pale peaks capped with snow, and a nearer ring of
 * dark wooded hills, both highest toward one bearing. They take no fog (the renderer shrinks them to within the camera's
 * `far`), shaded toward the haze at their feet so they rise out of the fogged land.
 */

/** One ring: its radius and its highest (m), how wide its crests are (0 rounded hills, 1 sharp peaks), its colors, and where snow lies on it (none when unset). */
interface Ridge {
	radius:number;
	height:number;
	sharp:number;
	color:number;
	lit:number;
	snow?:{ from:number; color:number };
}

/** The rings, farthest first. */
const RIDGES:readonly Ridge[] = [
	{ radius: 112, height: 40, sharp: 1, color: 0x9a8ca6, lit: 0xd9b8ae, snow: { from: 0.62, color: 0xf6e9e2 } },
	{ radius: 96, height: 17, sharp: 0.2, color: 0x2e4a2c, lit: 0x4f6a36 },
];

/** How far over its crests' height (a share of it) a ring's color reaches in the haze, so it fades out softly above them. */
const HAZE_SPAN = 1.5;

/** A ring's color between shade and light, and how high it reaches in the haze, as the sine of the elevation. */
function hazeOfRidge(ridge:Ridge):{ color:number; top:number } {
	const rise = ridge.height * HAZE_SPAN;
	return { color: new THREE.Color(ridge.color).lerp(new THREE.Color(ridge.lit), 0.5).getHex(), top: rise / Math.hypot(rise, ridge.radius) };
}

/**
 * What the mountains show round the horizon, behind whatever is fogged: the near hills low (`RendererLook.sky.land`)
 * and the far peaks over them (`RendererLook.sky.mountains`).
 */
export function mountainsHaze():{ land:{ color:number; top:number }; mountains:{ color:number; top:number } } {
	return { land: hazeOfRidge(RIDGES.at(-1)!), mountains: hazeOfRidge(RIDGES[0]!) };
}

/** Columns round each ring. */
const COLUMNS = 240;

/** Smooth seeded noise along a line, 0 to 1, that comes round again every `period`. */
function noise(x:number, seed:number, period:number):number {
	const i = Math.floor(x);
	const f = x - i;
	const s = f * f * (3 - 2 * f);
	return hash(i % period, seed) * (1 - s) + hash((i + 1) % period, seed) * s;
}

/** How high a ring stands at bearing `yaw` (radians, 0 north), as a share of its height: crests from three scales of noise, highest toward `toward`. */
function rise(ridge:Ridge, yaw:number, toward:number, seed:number):number {
	const x = (yaw / (Math.PI * 2)) * COLUMNS;
	// Each scale goes into the columns a whole number of times, so the ring closes on itself.
	const crest = (scale:number, salt:number):number => {
		const n = noise(x / scale, seed + salt, COLUMNS / scale);
		return ridge.sharp * (1 - Math.abs(2 * n - 1)) + (1 - ridge.sharp) * n;
	};
	const shape = 0.55 * crest(20, 1) + 0.3 * crest(8, 2) + 0.15 * crest(3, 3);
	const facing = Math.max(0, Math.cos(yaw - toward));
	return shape * (0.3 + 0.7 * facing ** 1.5);
}

/** A ring as a band of quads facing in, from the haze below the horizon up to its crest, colored by height and by which way each slope faces. */
function ring(ridge:Ridge, toward:number, seed:number, haze:THREE.Color):THREE.BufferGeometry {
	const pos:number[] = [];
	const col:number[] = [];
	const idx:number[] = [];
	const [base, lit, snow] = [new THREE.Color(ridge.color), new THREE.Color(ridge.lit), new THREE.Color(ridge.snow?.color ?? ridge.color)];
	const heights = range(COLUMNS + 1).map((i) => rise(ridge, (i / COLUMNS) * Math.PI * 2, toward, seed) * ridge.height);
	const c = new THREE.Color();
	heights.forEach((h, i) => {
		const yaw = (i / COLUMNS) * Math.PI * 2;
		const { x, z } = yawToForward(yaw);
		// Slopes rising with the bearing face one way, falling ones the other: light on one, shade on the other.
		const slope = (heights[(i + 1) % COLUMNS]! - heights[(i + COLUMNS - 1) % COLUMNS]!) / 2;
		const face = c.copy(base).lerp(lit, THREE.MathUtils.clamp(0.5 + slope * 0.6, 0, 1));
		const top = ridge.snow && h > ridge.snow.from * ridge.height ? face.clone().lerp(snow, 0.85) : face.clone();
		pos.push(x * ridge.radius, -30, z * ridge.radius, x * ridge.radius, h, z * ridge.radius);
		col.push(haze.r, haze.g, haze.b, top.r, top.g, top.b);
		if (i < COLUMNS) {
			const a = i * 2;
			idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
		}
	});
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
	geo.setIndex(idx);
	return geo;
}

/** The mountains, highest toward bearing `toward`, rising out of `haze` (the fog's color) at their feet; the same for the same `seed`. */
export function createMountains(toward:number, haze:number, seed = 7):THREE.Group {
	const g = new THREE.Group();
	const material = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide });
	const hazeColor = new THREE.Color(haze);
	// Painted farthest first (the backdrop tests no depth), as `RIDGES` lists them.
	RIDGES.forEach((ridge, i) => {
		const mesh = new THREE.Mesh(ring(ridge, toward, seed + i * 17, hazeColor), material);
		mesh.renderOrder = i;
		g.add(mesh);
	});
	return g;
}
