import * as THREE from 'three';
import { bevelBox, blob, create, keepPatternFrame, lathe, meshReady, tube, type ProfilePoint } from '@arc-director/kindling';
import { getOrAdd, range } from 'arc-director/utils';
import { PALETTE, thatchMat, toon, woodCut, woodOf } from '../../render/toon';
import { BAR_STOOL_FOOTREST, BROOM_LEAN, CART_FLOOR, DRAPES, HAND_CART_FLOOR, HANGS_OVER, PROP_TOP, TABLE_TOP, type PropID } from './dressing-plan';
import { WINDOW } from '../walls/thin-wall';
import { HOUSE_WALL_HEIGHT } from '../../world/constants';

/** One instanced piece of a prop, posed in the prop's frame (meters, Y up, +Z its front). */
export type PropPart = {
	key:string;
	geom:THREE.BufferGeometry;
	mat:THREE.Material;
	castShadow:boolean;
	x:number;
	y:number;
	z:number;
	rx:number;
	ry:number;
	rz:number;
};

function keep(geo:THREE.BufferGeometry):THREE.BufferGeometry {
	geo.userData.shared = true;
	return geo;
}

function paint(color:number, extras:Parameters<typeof toon>[1] = {}):THREE.Material {
	const mat = toon(color, extras);
	mat.userData.shared = true;
	return mat;
}

const wood = woodOf(PALETTE.wood);
const woodLight = woodOf(PALETTE.woodLight);
const woodDark = woodOf(PALETTE.woodDark);
const endGrain = paint(0xd9b382);
const iron = paint(PALETTE.iron, { rim: 0.35 });
const brass = paint(0xd8a83a, { rim: 0.4 });
const stone = paint(PALETTE.wall, { pattern: 'stone', patternScale: 0.16, patternInk: 0.5 });
const straw = paint(0xd9b25a);
const linen = paint(PALETTE.linen);
const burlap = paint(0xa77b4f);
const quilt = paint(0x9a3b3b);
const soil = paint(0x5a3a22, { outline: false });
const leaf = paint(PALETTE.leaf, { rim: 0.2 });
const water = paint(0x1d4a6e, { outline: false });
const glow = paint(0xffd27a, { emissive: 0xffa53a, emissiveIntensity: 1.1, outline: false });
const petals = [paint(PALETTE.flower), paint(PALETTE.flowerGold), paint(0xf4efe6), paint(0xe58bb0)];
const glazes = [paint(0xb8643c), paint(PALETTE.linen), paint(0x4f7aa6)];

function box(w:number, h:number, d:number):THREE.BufferGeometry {
	const geo = new THREE.BoxGeometry(w, h, d);
	geo.translate(0, h * 0.5, 0);
	return keep(geo);
}

/** Closed solid of revolution: the profile is capped at both ends on the axis. */
function solid(profile:ProfilePoint[], segments = 12):THREE.BufferGeometry {
	const first = profile[0]!;
	const last = profile[profile.length - 1]!;
	return keep(lathe([{ r: 0, y: first.y }, ...profile, { r: 0, y: last.y }], segments));
}

/** Thin band around Y, from `y` up `h`, at radius `r`. */
function band(r:number, y:number, h:number, segments = 14):THREE.BufferGeometry {
	return keep(lathe([{ r, y }, { r: r + 0.008, y: y + h * 0.5 }, { r, y: y + h }], segments));
}

/** Cylinder lying along X, centered on the origin. */
function rod(length:number, radius:number, segments = 8):THREE.BufferGeometry {
	const geo = new THREE.CylinderGeometry(radius, radius, length, segments);
	geo.rotateZ(Math.PI / 2);
	return keep(geo);
}

function at(
	key:string,
	geom:THREE.BufferGeometry,
	mat:THREE.Material,
	x = 0,
	y = 0,
	z = 0,
	rx = 0,
	ry = 0,
	rz = 0,
	castShadow = true,
):PropPart {
	return { key, geom, mat: woodCut(mat, geom), castShadow, x, y, z, rx, ry, rz };
}

// Broom: straw head bound to a long handle; the whole prop leans on whatever is behind it.

const broomHandle = keep(tube([{ x: 0, y: 0.26, z: 0 }, { x: 0, y: 1.3, z: 0 }], 0.017, 6));
const broomHead = (():THREE.BufferGeometry => {
	const geo = lathe([
		{ r: 0, y: 0 },
		{ r: 0.13, y: 0 },
		{ r: 0.12, y: 0.07 },
		{ r: 0.06, y: 0.24 },
		{ r: 0.024, y: 0.3 },
		{ r: 0, y: 0.3 },
	], 10);
	geo.scale(1, 1, 0.4);
	return keep(geo);
})();
const broomTie = band(0.03, 0.24, 0.035);

// Leans back (-Z), so placed facing away from a wall its handle rests against it.
function broom():PropPart[] {
	return [
		at('broom-handle', broomHandle, woodDark, 0, 0, 0, -BROOM_LEAN),
		at('broom-head', broomHead, straw, 0, 0, 0, -BROOM_LEAN),
		at('broom-tie', broomTie, iron, 0, 0, 0, -BROOM_LEAN),
	];
}

// Bucket: staved, hooped, with a bail handle.

const bucketBody = keep(lathe([
	{ r: 0, y: 0 },
	{ r: 0.12, y: 0 },
	{ r: 0.15, y: 0.27 },
	{ r: 0.14, y: 0.27 },
	{ r: 0.115, y: 0.04 },
	{ r: 0, y: 0.04 },
], 12));
const bucketBail = (():THREE.BufferGeometry => {
	const geo = new THREE.TorusGeometry(0.15, 0.008, 4, 14, Math.PI);
	geo.translate(0, 0.27, 0);
	return keep(geo);
})();

function bucket(y = 0):PropPart[] {
	return [
		at('bucket', bucketBody, wood, 0, y),
		at('bucket-hoop', band(0.125, 0.04, 0.03), iron, 0, y),
		at('bucket-hoop-top', band(0.143, 0.21, 0.03), iron, 0, y),
		at('bucket-bail', bucketBail, iron, 0, y),
	];
}

// Barrel: bulging staves under three iron hoops.

const barrelBody = solid([
	{ r: 0.17, y: 0 },
	{ r: 0.2, y: 0.1 },
	{ r: 0.215, y: 0.27 },
	{ r: 0.2, y: 0.44 },
	{ r: 0.17, y: 0.54 },
], 14);

// Crate: light boards in a dark frame.

const CRATE = 0.42;
const crateBody = keep(bevelBox(CRATE - 0.02, CRATE - 0.02, CRATE - 0.02, 0.01));
const crateBarX = box(CRATE, 0.05, 0.05);
const crateBarY = box(0.05, CRATE, 0.05);
const crateBarZ = box(0.05, 0.05, CRATE);

function crate():PropPart[] {
	const h = CRATE / 2 - 0.025;
	const parts = [at('crate', crateBody, woodLight, 0, 0.01, 0)];
	for (const s of [-1, 1]) {
		for (const t of [-1, 1]) {
			parts.push(at('crate-bar-y', crateBarY, woodDark, s * h, 0, t * h));
			parts.push(at('crate-bar-x', crateBarX, woodDark, 0, (s + 1) * h, t * h));
			parts.push(at('crate-bar-z', crateBarZ, woodDark, s * h, (t + 1) * h, 0));
		}
	}
	return parts;
}

// Flowerbed: a planter of soil, leafy mounds and bright blooms.

const planter = keep(bevelBox(0.72, 0.2, 0.36, 0.03));
const leafMound = keep(new THREE.IcosahedronGeometry(0.09, 1));
const bloom = keep(new THREE.IcosahedronGeometry(0.045, 0));

function flowerbed():PropPart[] {
	const parts = [
		at('planter', planter, wood),
		at('planter-soil', box(0.64, 0.02, 0.28), soil, 0, 0.2, 0, 0, 0, 0, false),
	];
	const mounds = [[-0.22, 0.02], [-0.06, -0.06], [0.1, 0.05], [0.24, -0.03]] as const;
	mounds.forEach(([x, z], i) => parts.push(at(`flower-leaf${i}`, leafMound, leaf, x, 0.22, z, 0, i, 0)));
	const blooms = [[-0.25, -0.04], [-0.14, 0.07], [-0.02, 0.0], [0.07, -0.08], [0.16, 0.08], [0.27, 0.03], [0.02, 0.1]] as const;
	blooms.forEach(([x, z], i) => parts.push(at(`flower-bloom${i}`, bloom, petals[i % petals.length]!, x, 0.3 + (i % 3) * 0.02, z, i, i * 0.7, 0, false)));
	return parts;
}

// Table, chair, bench.

const TABLE_UNDER = TABLE_TOP - 0.06;
const TABLE_APRON = 0.05;
const tableTop = keep(bevelBox(0.92, TABLE_TOP - TABLE_UNDER, 0.62, 0.03));
const tableLeg = box(0.07, TABLE_UNDER, 0.07);
const tableApronX = box(0.76, TABLE_APRON, 0.04);
const tableApronZ = box(0.04, TABLE_APRON, 0.46);

function table():PropPart[] {
	const apron = TABLE_UNDER - TABLE_APRON;
	return [
		at('table-top', tableTop, wood, 0, TABLE_UNDER, 0),
		...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([s, t]) => at('table-leg', tableLeg, woodDark, s! * 0.38, 0, t! * 0.24)),
		at('table-apron-x', tableApronX, woodDark, 0, apron, -0.24),
		at('table-apron-x', tableApronX, woodDark, 0, apron, 0.24),
		at('table-apron-z', tableApronZ, woodDark, -0.38, apron, 0),
		at('table-apron-z', tableApronZ, woodDark, 0.38, apron, 0),
	];
}

const chairLeg = box(0.05, 0.42, 0.05);
const chairPost = box(0.05, 0.48, 0.05);
const chairSlat = box(0.32, 0.06, 0.03);

function chair():PropPart[] {
	return [
		at('chair-seat', keep(bevelBox(0.4, 0.05, 0.38, 0.02)), wood, 0, 0.42, 0),
		...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([s, t]) => at('chair-leg', chairLeg, woodDark, s! * 0.16, 0, t! * 0.15)),
		at('chair-post', chairPost, woodDark, -0.16, 0.47, -0.16),
		at('chair-post', chairPost, woodDark, 0.16, 0.47, -0.16),
		at('chair-slat', chairSlat, wood, 0, 0.66, -0.16),
		at('chair-slat', chairSlat, wood, 0, 0.84, -0.16),
	];
}

const benchBoard = keep(bevelBox(1.1, 0.045, 0.16, 0.015));
const benchLeg = box(0.07, 0.4, 0.3);
const benchStretcher = box(0.86, 0.05, 0.05);

function bench():PropPart[] {
	return [
		at('bench-board', benchBoard, wood, 0, 0.4, -0.085),
		at('bench-board', benchBoard, wood, 0, 0.4, 0.085),
		at('bench-leg', benchLeg, woodDark, -0.42, 0, 0),
		at('bench-leg', benchLeg, woodDark, 0.42, 0, 0),
		at('bench-stretcher', benchStretcher, woodDark, 0, 0.14, 0),
	];
}

// Well: a stone ring with a thatched gable roof, a windlass and a hanging bucket.

// Outside up, over the lip, inside down: lathe faces point left of travel, so out then in.
const wellRing = keep(lathe([
	{ r: 0.57, y: 0 },
	{ r: 0.56, y: 0.7 },
	{ r: 0.62, y: 0.74 },
	{ r: 0.62, y: 0.82 },
	{ r: 0.44, y: 0.82 },
	{ r: 0.42, y: 0.76 },
	{ r: 0.42, y: 0.42 },
], 18));
const wellWater = (():THREE.BufferGeometry => {
	const geo = new THREE.CircleGeometry(0.42, 18);
	geo.rotateX(-Math.PI / 2);
	geo.translate(0, 0.42, 0);
	return keep(geo);
})();
const wellPost = box(0.09, 1.25, 0.09);
const WELL_ROOF_W = 0.62;
const wellRoof = box(1.08, 0.05, WELL_ROOF_W);
const wellRidge = box(1.14, 0.06, 0.06);
const windlass = rod(1.0, 0.055);
const crankArm = box(0.04, 0.22, 0.04);
const crankGrip = rod(0.12, 0.016, 6);
const wellRope = keep(tube([{ x: 0, y: 1.42, z: 0.06 }, { x: 0, y: 1.0, z: 0.06 }], 0.012, 4));

function well():PropPart[] {
	const tilt = 0.62;
	const eave = 1.89;
	const half = (WELL_ROOF_W / 2) * Math.cos(tilt);
	return [
		at('well-ring', wellRing, stone),
		at('well-water', wellWater, water, 0, 0, 0, 0, 0, 0, false),
		at('well-post', wellPost, woodDark, -0.5, 0.78, 0),
		at('well-post', wellPost, woodDark, 0.5, 0.78, 0),
		// Three.js +X rotation lowers +Z, so the north half tilts negative to rise toward the ridge.
		at('well-roof', wellRoof, thatchMat(), 0, eave - 0.02, -half, -tilt),
		at('well-roof', wellRoof, thatchMat(), 0, eave - 0.02, half, tilt),
		at('well-ridge', wellRidge, woodDark, 0, eave + (WELL_ROOF_W / 2) * Math.sin(tilt) - 0.04, 0),
		at('well-windlass', windlass, wood, 0, 1.45, 0),
		at('well-crank', crankArm, iron, 0.53, 1.34, 0),
		at('well-crank-grip', crankGrip, wood, 0.6, 1.34, 0),
		at('well-rope', wellRope, straw),
		...bucket(0.73).map((p) => ({ ...p, z: 0.06 })),
	];
}

// Woodpile: split logs stacked three, two, one, end grain out.

const log = rod(0.62, 0.075, 9);
const logEnd = (():THREE.BufferGeometry => {
	const geo = new THREE.CircleGeometry(0.074, 9);
	geo.rotateY(Math.PI / 2);
	return keep(geo);
})();

function woodpile():PropPart[] {
	const parts:PropPart[] = [];
	const rows = [[-0.15, 0, 0.15], [-0.075, 0.075], [0]];
	rows.forEach((row, level) => {
		for (const z of row) {
			const y = 0.075 + level * 0.13;
			const shift = (z * 7) % 0.06;
			parts.push(at('log', log, wood, shift, y, z));
			parts.push(at('log-end', logEnd, endGrain, shift + 0.311, y, z));
			parts.push(at('log-end', logEnd, endGrain, shift - 0.311, y, z, 0, Math.PI, 0));
		}
	});
	return parts;
}

// Wheelbarrow: a splayed wooden tub on one spoked wheel, handles and legs behind.

const barrowTub = (():THREE.BufferGeometry => {
	// Bottom and rim corners: x half-widths, z from back to front, y heights.
	const b = { x: 0.22, z0: -0.3, z1: 0.28, y: 0.32 };
	const t = { x: 0.34, z0: -0.42, z1: 0.52, y: 0.6 };
	const v = (x:number, y:number, z:number):number[] => [x, y, z];
	const quads = [
		[v(-b.x, b.y, b.z0), v(b.x, b.y, b.z0), v(b.x, b.y, b.z1), v(-b.x, b.y, b.z1)],
		[v(-b.x, b.y, b.z0), v(-t.x, t.y, t.z0), v(t.x, t.y, t.z0), v(b.x, b.y, b.z0)],
		[v(b.x, b.y, b.z1), v(t.x, t.y, t.z1), v(-t.x, t.y, t.z1), v(-b.x, b.y, b.z1)],
		[v(-b.x, b.y, b.z1), v(-t.x, t.y, t.z1), v(-t.x, t.y, t.z0), v(-b.x, b.y, b.z0)],
		[v(b.x, b.y, b.z0), v(t.x, t.y, t.z0), v(t.x, t.y, t.z1), v(b.x, b.y, b.z1)],
	];
	const pos:number[] = [];
	for (const [p0, p1, p2, p3] of quads) {
		pos.push(...p0!, ...p1!, ...p2!, ...p0!, ...p2!, ...p3!);
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.computeVertexNormals();
	return keep(keepPatternFrame(geo));
})();
const barrowTubMat = paint(PALETTE.wood, { pattern: 'plank', patternFrame: 'part', patternScale: 0.25, patternInk: 0.4, side: THREE.DoubleSide });
const WHEEL_R = 0.19;
const wheelRim = (():THREE.BufferGeometry => {
	const geo = new THREE.TorusGeometry(WHEEL_R, 0.028, 6, 18);
	geo.rotateY(Math.PI / 2);
	return keep(geo);
})();
const wheelHub = rod(0.1, 0.035, 8);
const wheelSpoke = box(0.022, WHEEL_R, 0.022);
// Each rail holds the axle just beside the hub, runs under the tub floor (bottom at y 0.32),
// then rises behind the tub to a grip at hand height, widening toward the back.
const RAIL_R = 0.022;
const UNDER_TUB = 0.32 - RAIL_R;
const barrowRail = (side:number):THREE.BufferGeometry => keep(tube([
	{ x: side * 0.08, y: WHEEL_R, z: 0.62 },
	{ x: side * 0.17, y: UNDER_TUB, z: 0.3 },
	{ x: side * 0.23, y: UNDER_TUB, z: -0.36 },
	{ x: side * 0.28, y: 0.5, z: -0.86 },
], RAIL_R, 6));
const barrowGrip = (side:number):THREE.BufferGeometry => keep(tube([
	{ x: side * 0.28, y: 0.5, z: -0.86 },
	{ x: side * 0.29, y: 0.53, z: -1.0 },
], RAIL_R * 1.4, 6));
/** Where the legs meet the rails, under the back of the tub. */
const LEG_Z = -0.3;
const barrowLeg = box(0.045, UNDER_TUB, 0.045);

function wheelbarrow():PropPart[] {
	const spokes = range(6).map((i) => at('barrow-spoke', wheelSpoke, woodDark, 0, WHEEL_R, 0.62, (i / 6) * Math.PI * 2));
	return [
		at('barrow-tub', barrowTub, barrowTubMat),
		at('barrow-rim', wheelRim, iron, 0, WHEEL_R, 0.62),
		at('barrow-hub', wheelHub, woodDark, 0, WHEEL_R, 0.62),
		...spokes,
		at('barrow-rail-l', barrowRail(-1), woodDark),
		at('barrow-rail-r', barrowRail(1), woodDark),
		at('barrow-grip-l', barrowGrip(-1), woodDark),
		at('barrow-grip-r', barrowGrip(1), woodDark),
		at('barrow-leg', barrowLeg, woodDark, -0.225, 0, LEG_Z),
		at('barrow-leg', barrowLeg, woodDark, 0.225, 0, LEG_Z),
	];
}

// Cart: a plank bed with low sides on two spoked wheels, a bench across it for two at a chair's height over the bed, and
// shafts out the way they face.

const CART_WHEEL_R = 0.36;
const CART_BENCH = PROP_TOP.chair! - 0.05;
const cartWheelRim = (():THREE.BufferGeometry => {
	const geo = new THREE.TorusGeometry(CART_WHEEL_R, 0.035, 6, 20);
	geo.rotateY(Math.PI / 2);
	return keep(geo);
})();
const cartSpoke = box(0.03, CART_WHEEL_R, 0.03);
const cartFloor = keep(bevelBox(1.0, 0.05, 1.3, 0.015));
const cartSide = box(0.05, 0.25, 1.3);
const cartEnd = box(1.0, 0.25, 0.05);
const cartBench = keep(bevelBox(0.9, 0.05, 0.3, 0.015));
const cartBenchLeg = box(0.05, CART_BENCH, 0.26);
const cartAxle = rod(1.2, 0.03);
const cartShaft = rod(1.1, 0.03);

function cart():PropPart[] {
	const wheels = [-1, 1].flatMap((side) => [
		at('cart-rim', cartWheelRim, iron, side * 0.56, CART_WHEEL_R, 0),
		...range(6).map((i) => at('cart-spoke', cartSpoke, woodDark, side * 0.56, CART_WHEEL_R, 0, (i / 6) * Math.PI * 2)),
	]);
	return [
		at('cart-floor', cartFloor, wood, 0, CART_FLOOR - 0.05, 0),
		at('cart-side', cartSide, wood, -0.5, CART_FLOOR, 0),
		at('cart-side', cartSide, wood, 0.5, CART_FLOOR, 0),
		at('cart-end', cartEnd, wood, 0, CART_FLOOR, -0.65),
		// Its riders' hips just ahead of its middle, as on a chair, and their feet on the bed ahead.
		at('cart-bench', cartBench, wood, 0, CART_FLOOR + CART_BENCH, 0),
		...[-1, 1].map((side) => at('cart-bench-leg', cartBenchLeg, woodDark, side * 0.4, CART_FLOOR, 0)),
		at('cart-axle', cartAxle, woodDark, 0, CART_WHEEL_R, 0),
		...wheels,
		...[-1, 1].map((side) => at('cart-shaft', cartShaft, woodDark, side * 0.3, 0.32, 1.15, 0, Math.PI / 2, -0.25)),
	];
}

// Hand cart: a slatted bed on four tall spoked wheels, a drawbar out the way it faces, a seat across for two over the
// front of the bed, and a load behind it: two crates and a sack. Centered on its outline, drawbar and all.

const HAND_WHEEL_R = 0.38;
const handRim = (():THREE.BufferGeometry => {
	const geo = new THREE.TorusGeometry(HAND_WHEEL_R, 0.035, 6, 22);
	geo.rotateY(Math.PI / 2);
	return keep(geo);
})();
const handSpoke = box(0.03, HAND_WHEEL_R, 0.03);
const handBed = keep(bevelBox(1.0, 0.05, 1.9, 0.015));
const handSlat = box(0.04, 0.06, 1.9);
const handEnd = box(1.0, 0.06, 0.04);
const handStake = box(0.05, 0.46, 0.05);
const handAxle = rod(1.24, 0.035);
const handBar = keep(tube([{ x: 0, y: HAND_WHEEL_R, z: 0.35 }, { x: 0, y: 0.5, z: 1.25 }], 0.04, 6));
const handGrip = rod(0.6, 0.03);
/** The bed's back and front, and its wheels' axles, along Z. */
const HAND_BED = { back: -1.25, front: 0.65, axles: [-0.95, 0.35] };

function handCart():PropPart[] {
	const mid = (HAND_BED.back + HAND_BED.front) / 2;
	const wheels = HAND_BED.axles.flatMap((z) => [-1, 1].flatMap((side) => [
		at('hand-rim', handRim, iron, side * 0.6, HAND_WHEEL_R, z),
		...range(8).map((i) => at('hand-spoke', handSpoke, woodDark, side * 0.6, HAND_WHEEL_R, z, (i / 8) * Math.PI * 2)),
	]));
	const load = (parts:PropPart[], x:number, z:number):PropPart[] => parts.map((p) => ({ ...p, x: p.x + x, y: p.y + HAND_CART_FLOOR, z: p.z + z }));
	return [
		at('hand-bed', handBed, wood, 0, HAND_CART_FLOOR - 0.05, mid),
		...[-0.5, 0.5].flatMap((x) => [0.06, 0.2, 0.34].map((y) => at('hand-slat', handSlat, wood, x, HAND_CART_FLOOR + y, mid))),
		...[0.06, 0.2, 0.34].map((y) => at('hand-end', handEnd, wood, 0, HAND_CART_FLOOR + y, HAND_BED.back)),
		...[-0.5, 0.5].flatMap((x) => [HAND_BED.back + 0.03, -0.6, 0.05, HAND_BED.front - 0.03].map((z) => at('hand-stake', handStake, woodDark, x, HAND_CART_FLOOR - 0.05, z))),
		...HAND_BED.axles.map((z) => at('hand-axle', handAxle, woodDark, 0, HAND_WHEEL_R, z)),
		...wheels,
		at('hand-bar', handBar, woodDark),
		at('hand-grip', handGrip, woodDark, 0, 0.5, 1.25),
		// Its riders' hips over its middle, as on the old cart's bench, their feet on the bed ahead.
		at('hand-seat', cartBench, wood, 0, HAND_CART_FLOOR + CART_BENCH, 0),
		...load(crate(), -0.22, -0.75),
		...load(crate(), 0.2, -1.0),
		...load(sacks(), 0.22, -0.4),
	];
}

// Sacks: plump, tied at the neck, one slumped against the others.

const sack = solid([
	{ r: 0.15, y: 0 },
	{ r: 0.18, y: 0.08 },
	{ r: 0.17, y: 0.2 },
	{ r: 0.11, y: 0.3 },
	{ r: 0.05, y: 0.35 },
	{ r: 0.045, y: 0.37 },
	{ r: 0.075, y: 0.42 },
], 10);
const sackTie = band(0.048, 0.34, 0.03, 8);

function sacks():PropPart[] {
	return [
		at('sack', sack, burlap, -0.12, 0, 0),
		at('sack-tie', sackTie, straw, -0.12, 0, 0),
		at('sack', sack, linen, 0.16, 0, 0.05, 0, 0.6, 0),
		at('sack-tie', sackTie, straw, 0.16, 0, 0.05, 0, 0.6, 0),
		at('sack', sack, burlap, 0.02, 0.02, 0.24, 1.1, 0.3, 0),
	];
}

// Lantern: an iron cage around a warm glow, under a peaked cap.

const lanternBase = box(0.15, 0.025, 0.15);
const lanternBar = box(0.018, 0.17, 0.018);
const lanternGlass = box(0.1, 0.15, 0.1);
const lanternCap = keep(lathe([{ r: 0.11, y: 0 }, { r: 0.002, y: 0.09 }], 4));
const lanternRing = (():THREE.BufferGeometry => {
	const geo = new THREE.TorusGeometry(0.035, 0.007, 4, 10);
	geo.translate(0, 0.3, 0);
	return keep(geo);
})();

function lantern():PropPart[] {
	return [
		at('lantern-base', lanternBase, iron),
		at('lantern-glass', lanternGlass, glow, 0, 0.025, 0, 0, 0, 0, false),
		...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([s, t]) => at('lantern-bar', lanternBar, iron, s! * 0.06, 0.025, t! * 0.06)),
		at('lantern-cap', lanternCap, iron, 0, 0.195, 0, 0, Math.PI / 4),
		at('lantern-ring', lanternRing, iron),
	];
}

// Shelf and jars.

function shelf():PropPart[] {
	return [
		at('shelf-board', keep(bevelBox(0.74, 0.04, 0.2, 0.015)), wood, 0, 1.28, 0),
		at('shelf-bracket', box(0.04, 0.16, 0.16), woodDark, -0.28, 1.12, 0),
		at('shelf-bracket', box(0.04, 0.16, 0.16), woodDark, 0.28, 1.12, 0),
	];
}

const bookBoard = keep(bevelBox(0.74, 0.03, 0.2, 0.01));
const bookSpine = box(0.05, 0.2, 0.14);
const BOOK_COVERS = [0x6b4423, 0x2f6f8f, 0x7a2f2f, 0xb5651d, 0x4f7a3a].map((color) => paint(color));

/** Two boards on brackets, and a row of five books on the lower one. */
function bookshelf():PropPart[] {
	return [
		at('bookshelf-board', bookBoard, wood, 0, 0.98, 0),
		at('bookshelf-board', bookBoard, wood, 0, 1.3, 0),
		at('shelf-bracket', box(0.04, 0.16, 0.16), woodDark, -0.28, 0.82, 0),
		at('shelf-bracket', box(0.04, 0.16, 0.16), woodDark, 0.28, 0.82, 0),
		...BOOK_COVERS.map((cover, i) => at('bookshelf-book', bookSpine, cover, -0.16 + i * 0.075, 1.01, 0)),
	];
}

const boardSheet = box(1.1, 0.75, 0.04);
const boardBeam = box(1.2, 0.07, 0.07);
const boardPost = box(0.07, 0.89, 0.07);
const note = box(0.2, 0.26, 0.012);
/** Where notes hang on a quest board, from its middle, and how far each is turned. */
const NOTES = [[-0.36, 0.12, 0.06], [-0.08, 0.16, -0.05], [0.24, 0.1, 0.04], [-0.22, -0.2, -0.08], [0.1, -0.17, 0.07], [0.38, -0.2, -0.04]] as const;

/** A framed board of planks with parchment notes pinned over it. */
function questBoard():PropPart[] {
	return [
		at('board-sheet', boardSheet, wood, 0, 1.0, 0),
		...[0.96, 1.72].map((y) => at('board-beam', boardBeam, woodDark, 0, y, 0.01)),
		...[-0.57, 0.57].map((x) => at('board-post', boardPost, woodDark, x, 0.93, 0.01)),
		...NOTES.map(([x, y, turn]) => at('board-note', note, linen, x, 1.25 + y, 0.028, 0, 0, turn)),
	];
}

const jarTall = solid([{ r: 0.055, y: 0 }, { r: 0.08, y: 0.06 }, { r: 0.075, y: 0.15 }, { r: 0.04, y: 0.19 }, { r: 0.05, y: 0.22 }], 10);
const jarSquat = solid([{ r: 0.07, y: 0 }, { r: 0.09, y: 0.05 }, { r: 0.07, y: 0.11 }, { r: 0.05, y: 0.12 }], 10);
const jarLid = solid([{ r: 0.052, y: 0 }, { r: 0.05, y: 0.02 }, { r: 0.012, y: 0.04 }], 8);

function jars():PropPart[] {
	return [
		at('jar-tall', jarTall, glazes[0]!, -0.2, 0, 0),
		at('jar-squat', jarSquat, glazes[1]!, 0, 0, 0.02),
		at('jar-lid', jarLid, woodDark, 0, 0.12, 0.02),
		at('jar-tall', jarTall, glazes[2]!, 0.19, 0, -0.01, 0, 0, 0),
	];
}

// Weapon rack: footed posts, two bars, swords and a spear leaning in.

const rackPost = box(0.07, 1.1, 0.07);
const rackFoot = box(0.08, 0.06, 0.34);
const rackBar = box(0.78, 0.05, 0.05);
/** A flat blade whose lower end narrows to an edge. */
function swordBladeGeom():THREE.BufferGeometry {
	const height = 0.68;
	const tip = 0.16;
	const geo = new THREE.BoxGeometry(0.04, height, 0.012, 1, 6, 1);
	geo.translate(0, height * 0.5, 0);
	const pos = geo.getAttribute('position');
	for (let i = 0; i < pos.count; i++) {
		const y = pos.getY(i);
		if (y < tip) {
			const u = y / tip;
			pos.setX(i, pos.getX(i) * (0.2 + 0.8 * u));
			pos.setZ(i, pos.getZ(i) * u);
		}
	}
	geo.computeVertexNormals();
	return keep(geo);
}

const swordBlade = swordBladeGeom();
const swordGuard = box(0.16, 0.025, 0.03);
const swordGrip = box(0.025, 0.12, 0.025);
const spear = keep(tube([{ x: 0, y: 0, z: 0 }, { x: 0, y: 1.25, z: 0 }], 0.016, 5));
const spearHead = keep(lathe([{ r: 0.035, y: 0 }, { r: 0.001, y: 0.16 }], 4));

function sword(x:number):PropPart[] {
	return [
		at('sword-blade', swordBlade, iron, x, 0.06, 0.09, -0.08),
		at('sword-guard', swordGuard, brass, x, 0.74, 0.04),
		at('sword-grip', swordGrip, woodDark, x, 0.765, 0.035),
	];
}

/** The left sword, once `Sword.glb` is loaded: hung from the top bar, flat toward the rack's front. */
let rackSword:PropPart[] | null | undefined;

function rackSwordParts():PropPart[] | null {
	if (rackSword !== undefined) {
		return rackSword;
	}
	if (!meshReady('Sword')) {
		return null;
	}
	const prop = create('Sword');
	if (!prop) {
		rackSword = null;
		return null;
	}
	prop.updateMatrixWorld(true);
	const box = new THREE.Box3().setFromObject(prop);
	const gripY = THREE.MathUtils.lerp(box.min.y, box.max.y, 0.87);
	const midX = (box.min.x + box.max.x) / 2;
	const midZ = (box.min.z + box.max.z) / 2;
	// Hand at the origin, then shortened so the tip meets the rack the way the plain swords do.
	const hand = gripY - box.min.y;
	const s = 0.78 / Math.max(hand, 1e-4);
	const fit = new THREE.Matrix4().makeScale(s, s, s);
	const shift = new THREE.Matrix4().makeTranslation(-midX, -gripY, -midZ);
	const parts:PropPart[] = [];
	prop.traverse((node) => {
		const mesh = node as THREE.Mesh;
		if (!mesh.isMesh) {
			return;
		}
		const geom = mesh.geometry.clone();
		geom.applyMatrix4(mesh.matrixWorld);
		geom.applyMatrix4(shift);
		geom.applyMatrix4(fit);
		geom.userData.shared = true;
		const mat = mesh.material as THREE.Material;
		mat.userData.shared = true;
		// Guard against the top bar's front, blade against the lower bar's front.
		parts.push(at('sword-model', geom, mat, -0.18, 0.92, 0.045, -0.04));
	});
	rackSword = parts.length > 0 ? parts : null;
	return rackSword;
}

function weaponRack():PropPart[] {
	return [
		at('rack-post', rackPost, woodDark, -0.38, 0, 0),
		at('rack-post', rackPost, woodDark, 0.38, 0, 0),
		at('rack-foot', rackFoot, woodDark, -0.38, 0, 0),
		at('rack-foot', rackFoot, woodDark, 0.38, 0, 0),
		at('rack-bar', rackBar, wood, 0, 0.78, 0),
		at('rack-bar', rackBar, wood, 0, 0.3, 0.04),
		...sword(-0.18),
		...sword(0.02),
		at('spear', spear, woodDark, 0.22, 0, 0.1, -0.06),
		at('spear-head', spearHead, iron, 0.22, 1.25, 0.025, -0.06),
	];
}

// Bed and trunk. A trunk, not a chest: `chest` is a map entity, and a glyph whose def is a prop id is dressed as that prop.

const bedPost = box(0.07, 0.62, 0.07);
const bedBoard = box(0.72, 0.3, 0.04);

function bed():PropPart[] {
	return [
		at('bed-frame', keep(bevelBox(0.8, 0.2, 1.4, 0.03)), wood, 0, 0.06, 0),
		at('bed-post', bedPost, woodDark, -0.38, 0, -0.68),
		at('bed-post', bedPost, woodDark, 0.38, 0, -0.68),
		at('bed-post', box(0.07, 0.42, 0.07), woodDark, -0.38, 0, 0.68),
		at('bed-post', box(0.07, 0.42, 0.07), woodDark, 0.38, 0, 0.68),
		at('bed-head', bedBoard, wood, 0, 0.28, -0.68),
		at('bed-tick', keep(bevelBox(0.7, 0.1, 1.28, 0.04)), linen, 0, 0.26, 0),
		at('bed-quilt', keep(bevelBox(0.74, 0.07, 0.86, 0.03)), quilt, 0, 0.32, 0.2),
		at('bed-pillow', keep(bevelBox(0.44, 0.09, 0.24, 0.05)), linen, 0, 0.34, -0.48),
	];
}

const chestLid = (():THREE.BufferGeometry => {
	const geo = new THREE.CylinderGeometry(0.17, 0.17, 0.52, 12, 1, false, 0, Math.PI);
	geo.rotateZ(Math.PI / 2);
	geo.scale(1, 0.55, 1);
	return keep(geo);
})();
const chestStrap = box(0.04, 0.3, 0.355);

function trunk():PropPart[] {
	return [
		at('chest-body', keep(bevelBox(0.52, 0.28, 0.34, 0.02)), wood, 0, 0, 0),
		at('chest-lid', chestLid, woodDark, 0, 0.28, 0),
		at('chest-strap', chestStrap, iron, -0.16, 0, 0),
		at('chest-strap', chestStrap, iron, 0.16, 0, 0),
		at('chest-lock', box(0.07, 0.08, 0.02), brass, 0, 0.2, 0.175),
	];
}

// Pottery: a big pot, a jug, a stack of bowls and one small pot on its side.

const terracotta = glazes[0]!;
const cream = glazes[1]!;
const blueGlaze = glazes[2]!;
const bigPot = solid([{ r: 0.12, y: 0 }, { r: 0.2, y: 0.1 }, { r: 0.22, y: 0.2 }, { r: 0.16, y: 0.33 }, { r: 0.11, y: 0.36 }, { r: 0.13, y: 0.4 }], 12);
const jug = solid([{ r: 0.08, y: 0 }, { r: 0.12, y: 0.08 }, { r: 0.11, y: 0.18 }, { r: 0.05, y: 0.26 }, { r: 0.045, y: 0.33 }, { r: 0.06, y: 0.36 }], 10);
const bowl = solid([{ r: 0.06, y: 0 }, { r: 0.14, y: 0.05 }, { r: 0.15, y: 0.07 }], 12);
const smallPot = solid([{ r: 0.06, y: -0.1 }, { r: 0.1, y: -0.04 }, { r: 0.09, y: 0.04 }, { r: 0.06, y: 0.07 }, { r: 0.07, y: 0.09 }], 10);

function pots():PropPart[] {
	return [
		at('pot-big', bigPot, terracotta, -0.18, 0, 0),
		at('pot-band', band(0.215, 0.17, 0.04), woodDark, -0.18, 0, 0),
		at('pot-jug', jug, cream, 0.18, 0, 0.08),
		...[0, 1, 2].map((i) => at('pot-bowl', bowl, blueGlaze, 0.14, i * 0.05, -0.17, 0, i * 0.7)),
		at('pot-small', smallPot, terracotta, -0.02, 0.1, 0.24, Math.PI / 2, 0.5),
	];
}

// Urn: a tall two-handled amphora with a dark band round its belly.

const urnBody = solid([{ r: 0.07, y: 0 }, { r: 0.12, y: 0.05 }, { r: 0.19, y: 0.3 }, { r: 0.16, y: 0.5 }, { r: 0.07, y: 0.6 }, { r: 0.06, y: 0.68 }, { r: 0.09, y: 0.72 }], 12);
const urnHandle = keep(new THREE.TorusGeometry(0.075, 0.016, 5, 10, Math.PI));

function urn():PropPart[] {
	return [
		at('urn', urnBody, terracotta),
		at('urn-band', band(0.19, 0.27, 0.05), woodDark),
		at('urn-handle', urnHandle, terracotta, -0.1, 0.53, 0, 0, 0, Math.PI / 2 + 0.3),
		at('urn-handle', urnHandle, terracotta, 0.1, 0.53, 0, 0, 0, -Math.PI / 2 - 0.3),
	];
}

// Basket: woven, heaped with fruit, a bail handle over the top.

const wicker = paint(0xb5874a, { pattern: 'thatch', patternScale: 0.05, patternInk: 0.4 });
const basketBody = solid([{ r: 0.15, y: 0 }, { r: 0.2, y: 0.18 }, { r: 0.21, y: 0.2 }], 12);
const basketBail = (():THREE.BufferGeometry => {
	const geo = new THREE.TorusGeometry(0.19, 0.012, 4, 14, Math.PI);
	geo.translate(0, 0.2, 0);
	return keep(geo);
})();
const fruit = keep(new THREE.IcosahedronGeometry(0.065, 1));
const fruits = [paint(0xc23b3a), paint(0xe08a2e), paint(0x9cb84a)];
/** Fruit left to rot: bruised brown, mouldy olive, gone black. */
const rotten = [paint(0x5c3d22), paint(0x6b6230), paint(0x2e2a1c)];

function basket(colors = fruits):PropPart[] {
	const heap = [[-0.08, -0.05], [0.07, -0.06], [0, 0.07], [-0.1, 0.08], [0.1, 0.06], [0, -0.01]] as const;
	return [
		at('basket', basketBody, wicker),
		at('basket-bail', basketBail, wicker, 0, 0, 0, 0, 0.4),
		...heap.map(([x, z], i) => at(`basket-fruit${i}`, fruit, colors[i % colors.length]!, x, 0.21 + (i === 5 ? 0.06 : 0), z, i, i)),
	];
}

// A ruined temple: columns standing, broken, fallen and in drums, and rubble. Pale weathered stone with moss.

const marble = paint(0xc9c0ae, { pattern: 'stone', patternScale: 0.3, patternInk: 0.3, rim: 0.15 });
const moss = paint(0x4f7a32);
const COLUMN_R = 0.23;
const plinth = keep(bevelBox(0.66, 0.18, 0.66, 0.03));
const capital = keep(bevelBox(0.62, 0.16, 0.62, 0.03));
const shaft = (h:number):THREE.BufferGeometry => keep(lathe([
	{ r: 0, y: 0 },
	{ r: COLUMN_R, y: 0 },
	{ r: COLUMN_R * 0.88, y: h },
	{ r: 0, y: h },
], 10));
const mossClump = keep(new THREE.IcosahedronGeometry(0.12, 1));
const shard = (():THREE.BufferGeometry => {
	const geo = new THREE.CylinderGeometry(COLUMN_R * 0.86, COLUMN_R * 0.88, 0.32, 10);
	geo.translate(0, 0.16, 0);
	return keep(geo);
})();

/** A standing column, whole or snapped off: not dressing but a pillar, which stands in the world as cover. */
export function columnParts(broken:boolean):PropPart[] {
	return broken ? brokenColumn() : column();
}

function column():PropPart[] {
	return [
		at('column-plinth', plinth, marble),
		at('column-shaft', shaft(2.3), marble, 0, 0.18, 0),
		at('column-capital', capital, marble, 0, 2.46, 0),
		at('column-moss', mossClump, moss, 0.18, 0.12, 0.2),
	];
}

function brokenColumn():PropPart[] {
	return [
		at('column-plinth', plinth, marble),
		at('column-stump', shaft(1.05), marble, 0, 0.18, 0),
		// The snapped-off top, tipped over on the stump.
		at('column-shard', shard, marble, 0.06, 1.18, 0, 0.1, 0, -0.32),
		at('column-moss', mossClump, moss, -0.14, 1.2, 0.08),
		at('column-moss', mossClump, moss, 0.2, 0.14, -0.16),
	];
}

const drumGeo = rod(0.44, COLUMN_R, 10);
const fallenShaft = (length:number):THREE.BufferGeometry => rod(length, COLUMN_R, 10);

function drums():PropPart[] {
	return [
		at('drum', drumGeo, marble, 0, COLUMN_R, 0, 0, 0.4),
		at('drum-up', shard, marble, 0.45, 0, -0.18, 0, 0.3),
		at('drum-moss', mossClump, moss, 0.05, 0.4, 0.05),
	];
}

// Along +X: two lengths of shaft cracked apart, the capital lying where it fell.
function fallenColumn():PropPart[] {
	return [
		at('fallen-shaft', fallenShaft(1.3), marble, -0.55, COLUMN_R, 0),
		at('fallen-shaft', fallenShaft(0.95), marble, 0.68, COLUMN_R, 0.06, 0, -0.14),
		at('fallen-capital', capital, marble, -1.3, 0, 0.05, 0, 0.3),
		at('fallen-moss', mossClump, moss, -0.2, 0.4, 0.12),
	];
}

const rocks = [0.2, 0.16, 0.13, 0.1].map((r) => keep(new THREE.IcosahedronGeometry(r, 0)));
const slab = keep(bevelBox(0.5, 0.12, 0.34, 0.02));

function rubble():PropPart[] {
	return [
		at('rubble-slab', slab, marble, 0.05, 0, 0.05, 0.12, 0.6, 0.1),
		at('rubble-rock', rocks[0]!, stone, -0.2, 0.12, -0.12, 0.3, 0.2),
		at('rubble-rock', rocks[1]!, marble, 0.24, 0.1, -0.16, 0.8, 1.1),
		at('rubble-rock', rocks[2]!, stone, -0.06, 0.08, 0.28, 1.3, 0.5),
		at('rubble-rock', rocks[3]!, marble, 0.3, 0.06, 0.24, 0.5, 2.1),
		at('rubble-rock', rocks[3]!, stone, -0.32, 0.06, 0.16, 2.2, 0.9),
	];
}

// Dungeon: a heap of bones, and a brazier of live coals.

const boneMat = paint(0xe6dcc2);
const skull = (():THREE.BufferGeometry => {
	const geo = new THREE.IcosahedronGeometry(0.09, 1);
	geo.scale(1, 0.9, 1.15);
	return keep(geo);
})();
const longBone = rod(0.42, 0.022, 6);
const rib = keep(new THREE.TorusGeometry(0.11, 0.012, 4, 10, Math.PI));

function bones():PropPart[] {
	return [
		at('skull', skull, boneMat, 0.12, 0.08, 0.05, 0.2, 0.7),
		at('bone', longBone, boneMat, -0.08, 0.025, -0.06, 0, 0.5),
		at('bone', longBone, boneMat, -0.02, 0.05, 0.08, 0, -0.4, 0.1),
		at('rib', rib, boneMat, -0.2, 0.01, 0.12, -Math.PI / 2, 0.3),
		at('rib', rib, boneMat, -0.16, 0.01, 0.2, -Math.PI / 2, 0.5),
	];
}

const brazierBowl = keep(lathe([
	{ r: 0, y: 0.62 },
	{ r: 0.12, y: 0.62 },
	{ r: 0.28, y: 0.78 },
	{ r: 0.26, y: 0.8 },
	{ r: 0.1, y: 0.66 },
	{ r: 0, y: 0.66 },
], 12));
const brazierLeg = keep(tube([{ x: 0, y: 0, z: 0.24 }, { x: 0, y: 0.7, z: 0.1 }], 0.018, 5));
const coal = keep(new THREE.IcosahedronGeometry(0.07, 0));
const ember = paint(0xff7a2a, { emissive: 0xff5a1a, emissiveIntensity: 1.4, outline: false });

function brazier():PropPart[] {
	const legs = [0, 1, 2].map((i) => at('brazier-leg', brazierLeg, iron, 0, 0, 0, 0, (i / 3) * Math.PI * 2));
	const coals = [[-0.08, 0.02], [0.07, -0.05], [0.02, 0.08], [0.1, 0.06], [-0.05, -0.09]] as const;
	return [
		at('brazier-bowl', brazierBowl, iron),
		...legs,
		...coals.map(([x, z], i) => at('brazier-coal', coal, ember, x, 0.72 + (i % 2) * 0.03, z, i, i, 0, false)),
	];
}

// Curtains: two folded panels on a rod over a window, drawn back to either side so the middle of the glass shows.

const cloth = paint(0xa8473a, { side: THREE.DoubleSide, shadowSide: THREE.DoubleSide });
const CURTAIN_ROD = DRAPES.curtains ?? 0;
const CURTAIN_PANEL = 0.33;
const CURTAIN_DROP = WINDOW.top - WINDOW.sill + 0.2;

/** A hanging cloth `w` wide and `h` long from its top edge down, in soft vertical folds, centered on X. */
function drape(w:number, h:number, folds:number):THREE.BufferGeometry {
	const geo = new THREE.PlaneGeometry(w, h, folds * 4, 1);
	geo.translate(0, -h / 2, 0);
	const pos = geo.getAttribute('position');
	for (let i = 0; i < pos.count; i++) {
		pos.setZ(i, 0.025 * Math.sin((pos.getX(i) / w + 0.5) * Math.PI * 2 * folds));
	}
	geo.computeVertexNormals();
	return keep(geo);
}

const curtainPanel = drape(CURTAIN_PANEL, CURTAIN_DROP, 4);

function curtains():PropPart[] {
	const top = WINDOW.top + 0.12;
	const edge = CURTAIN_ROD / 2 - CURTAIN_PANEL / 2;
	return [
		at('curtain-rod', rod(CURTAIN_ROD, 0.012), woodDark, 0, top + 0.02, 0.05),
		at('curtain-rod-end', box(0.035, 0.035, 0.07), woodDark, -CURTAIN_ROD / 2, top, 0.02),
		at('curtain-rod-end', box(0.035, 0.035, 0.07), woodDark, CURTAIN_ROD / 2, top, 0.02),
		at('curtain', curtainPanel, cloth, -edge, top, 0.05),
		at('curtain', curtainPanel, cloth, edge, top, 0.05),
	];
}

// A big shelf, fixed to the wall behind it (-Z) on two brackets: somewhere to eat by the bed.

const bigShelfBoard = keep(bevelBox(0.8, 0.045, 0.38, 0.015));
const bigShelfBracket = (():THREE.BufferGeometry => {
	// A right-angled knee: up the wall and out under the board, braced across the corner.
	const geo = new THREE.BufferGeometry();
	const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(0.3, 0), new THREE.Vector2(0.3, -0.05), new THREE.Vector2(0.05, -0.3), new THREE.Vector2(0, -0.3)]);
	geo.copy(new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: false }));
	geo.rotateY(-Math.PI / 2);
	geo.translate(0.02, 0, -0.19);
	return keep(geo);
})();

function wallShelf():PropPart[] {
	return [
		at('big-shelf-board', bigShelfBoard, wood, 0, 0.6, 0),
		at('big-shelf-bracket', bigShelfBracket, woodDark, -0.3, 0.6, 0),
		at('big-shelf-bracket', bigShelfBracket, woodDark, 0.3, 0.6, 0),
	];
}

// A dinner plate eaten off and left: smears of gravy, a picked fish spine, crumbs.

const plateDish = solid([{ r: 0.09, y: 0 }, { r: 0.125, y: 0.015 }, { r: 0.13, y: 0.022 }], 16);
const plateSmear = keep(new THREE.CylinderGeometry(0.045, 0.05, 0.004, 10).translate(0, 0.002, 0));
const fishSpine = rod(0.13, 0.005, 5);
const fishRib = rod(0.035, 0.003, 4);
const crumb = box(0.012, 0.008, 0.01);
const gravy = paint(0x6b3e1c, { outline: false });
const bone = paint(0xeee4cc);

function plate():PropPart[] {
	return [
		at('plate-dish', plateDish, paint(0xe6e0d2), 0, 0, 0),
		at('plate-smear', plateSmear, gravy, 0.03, 0.012, 0.02, 0, 0.4),
		at('plate-smear', plateSmear, gravy, -0.045, 0.012, -0.025, 0, 1.3),
		at('plate-spine', fishSpine, bone, -0.005, 0.02, 0.005, 0, 0.35),
		...[-0.04, -0.015, 0.01, 0.035].map((t, i) => at('plate-rib', fishRib, bone, t * Math.cos(0.35), 0.02, -t * Math.sin(0.35), 0, 0.35 + Math.PI / 2 + (i % 2 ? 0.2 : -0.2))),
		...[[0.06, -0.05], [0.07, 0.03], [-0.07, 0.05]].map(([x, z]) => at('plate-crumb', crumb, gravy, x!, 0.016, z!, 0, x! * 20)),
	];
}

// Fish hung to dry from a pole between two posts.

const dryingPost = box(0.07, 1.35, 0.07);
const rackPole = rod(1.36, 0.025);
const fishBody = (():THREE.BufferGeometry => {
	const geo = lathe([{ r: 0, y: 0 }, { r: 0.028, y: 0.04 }, { r: 0.045, y: 0.12 }, { r: 0.03, y: 0.2 }, { r: 0.006, y: 0.24 }, { r: 0, y: 0.245 }], 8);
	geo.scale(1, 1, 0.45);
	return keep(geo);
})();
const fishTail = box(0.07, 0.06, 0.01);
const twine = box(0.006, 0.07, 0.006);
const silver = paint(0x9fb3bd, { rim: 0.35 });

function fishRack():PropPart[] {
	const fish = [-0.42, -0.18, 0.08, 0.34].flatMap((x, i) => {
		const hang = 1.25 - 0.07 - (i % 2) * 0.04;
		return [
			at('rack-twine', twine, burlap, x, hang, 0),
			at('rack-fish', fishBody, silver, x, hang - 0.245, 0, 0, i * 0.4),
			at('rack-tail', fishTail, silver, x, hang - 0.3, 0, 0, i * 0.4),
		];
	});
	return [
		at('drying-post', dryingPost, woodDark, -0.62, 0, 0),
		at('drying-post', dryingPost, woodDark, 0.62, 0, 0),
		at('rack-pole', rackPole, wood, 0, 1.27, 0),
		...fish,
	];
}

// A creel: a wicker fish basket with a lid and a shoulder strap.

const creelBody = solid([{ r: 0.15, y: 0 }, { r: 0.18, y: 0.12 }, { r: 0.17, y: 0.28 }], 12);
const creelLid = solid([{ r: 0.175, y: 0 }, { r: 0.17, y: 0.03 }, { r: 0.1, y: 0.05 }], 12);
const creelStrap = keep(tube([{ x: -0.16, y: 0.25, z: 0 }, { x: -0.12, y: 0.45, z: 0.02 }, { x: 0.12, y: 0.45, z: 0.02 }, { x: 0.16, y: 0.25, z: 0 }], 0.012, 5));

function creel():PropPart[] {
	return [
		at('creel', creelBody, wicker),
		at('creel-band', band(0.181, 0.1, 0.03), burlap),
		at('creel-lid', creelLid, wicker, 0, 0.28, 0),
		at('creel-strap', creelStrap, burlap),
	];
}

// A pair of oars leaning back (-Z) on a wall behind them.

const OAR_LEAN = 0.22;
const oarShaft = keep(tube([{ x: 0, y: 0.32, z: 0 }, { x: 0, y: 2.1, z: 0 }], 0.022, 6));
const oarBlade = keep(bevelBox(0.15, 0.42, 0.025, 0.01));

function oars():PropPart[] {
	return [-0.14, 0.14].flatMap((x, i) => [
		at('oar-shaft', oarShaft, wood, x, 0, i * 0.04, -OAR_LEAN, 0, (i ? 1 : -1) * 0.05),
		at('oar-blade', oarBlade, woodLight, x, 0, i * 0.04, -OAR_LEAN, 0, (i ? 1 : -1) * 0.05),
	]);
}

// A net hung over a sawhorse to dry, corks along its hem.

const horseLeg = box(0.05, 0.86, 0.05);
const horseBar = rod(1.1, 0.03);
const netHalf = (():THREE.BufferGeometry => {
	const geo = new THREE.PlaneGeometry(1.0, 0.7, 12, 4);
	const pos = geo.getAttribute('position');
	for (let i = 0; i < pos.count; i++) {
		const x = pos.getX(i);
		const y = pos.getY(i);
		// Hangs from the bar, sagging between the legs and folding as it falls.
		const t = (0.35 - y) / 0.7;
		pos.setXYZ(i, x, -t * 0.66 - 0.06 * Math.cos(x * Math.PI), t * 0.18 + 0.03 * Math.sin(x * 9 + y * 4));
	}
	geo.computeVertexNormals();
	return keep(geo);
})();
const cork = keep(new THREE.CylinderGeometry(0.025, 0.025, 0.05, 6).rotateZ(Math.PI / 2));
const netting = paint(0x5c6b4c, { side: THREE.DoubleSide, shadowSide: THREE.DoubleSide, pattern: 'brick', patternScale: 0.04, brickLength: 0.04, patternInk: 0.7 });
const corkMat = paint(0xd2a868);

/** A sawhorse: a pair of splayed legs at each end, a bar across their tops. */
function sawhorseFrame():PropPart[] {
	return [
		...[-0.5, 0.5].flatMap((x) => [-1, 1].map((s) => at('horse-leg', horseLeg, woodDark, x, 0, s * 0.12, s * 0.15))),
		at('horse-bar', horseBar, wood, 0, 0.86, 0),
	];
}

const horseLog = rod(1.4, 0.12, 10);

/** A sawhorse with a log laid on it for sawing. */
function sawhorse():PropPart[] {
	return [...sawhorseFrame(), at('horse-log', horseLog, wood, 0.05, 1.01, 0)];
}

function net():PropPart[] {
	return [
		...sawhorseFrame(),
		at('net', netHalf, netting, 0, 0.88, 0),
		at('net', netHalf, netting, 0, 0.88, 0, 0, Math.PI),
		...[-0.4, -0.13, 0.13, 0.4].flatMap((x) => [-1, 1].map((s) => at('net-cork', cork, corkMat, x, 0.88 - 0.66 + 0.02, s * 0.2))),
	];
}

// A lean-to: an oilcloth slung from a ridge pole on two forked posts down to the ground behind, open to the front (+Z).
// Centered on its origin, so its footprint is its outline.

const LEAN_RIDGE = 1.15;
const LEAN_FRONT = 0.6;
const LEAN_BACK = -0.6;
const leanPost = keep(tube([{ x: 0, y: 0, z: 0 }, { x: 0, y: LEAN_RIDGE + 0.08, z: 0 }], 0.03, 6));
const ridgePole = rod(2.1, 0.03);
const tarp = keep(new THREE.PlaneGeometry(1.95, Math.hypot(LEAN_RIDGE, LEAN_FRONT - LEAN_BACK), 1, 1));
const oilcloth = paint(0x8a7a5a, { side: THREE.DoubleSide, shadowSide: THREE.DoubleSide });

function leanTo():PropPart[] {
	return [
		...[-0.88, 0.88].map((x) => at('lean-post', leanPost, woodDark, x, 0, LEAN_FRONT)),
		at('lean-ridge', ridgePole, wood, 0, LEAN_RIDGE, LEAN_FRONT),
		at('lean-tarp', tarp, oilcloth, 0, LEAN_RIDGE / 2, (LEAN_FRONT + LEAN_BACK) / 2, Math.atan2(LEAN_FRONT - LEAN_BACK, LEAN_RIDGE)),
	];
}

// A bedroll laid out on the ground, a blanket rolled up for a pillow at its head (-Z, as a bed's).

const bedrollPad = keep(bevelBox(0.72, 0.05, 1.7, 0.02));
const bedrollRoll = rod(0.66, 0.065, 9);
const wool = paint(0x5a6a3a);

function bedroll():PropPart[] {
	return [
		at('bedroll', bedrollPad, wool, 0, 0.025, 0),
		at('bedroll-roll', bedrollRoll, burlap, 0, 0.07, -0.72),
	];
}

// Goods of many colors (glass, cloth, pennants, gems, herbs) are all of one material, painted per vertex, so a chunk
// draws every one of them at once.

const colored = paint(0xffffff, { vertexColors: true });
const tints = new Map<string, THREE.BufferGeometry>();

/** `geo` painted all over in `color`: one copy per pair. */
function tinted(geo:THREE.BufferGeometry, color:number):THREE.BufferGeometry {
	return getOrAdd(tints, `${geo.uuid}|${color}`, () => {
		const out = geo.clone();
		const c = new THREE.Color(color);
		out.setAttribute('color', new THREE.Float32BufferAttribute(range(out.getAttribute('position').count).flatMap(() => [c.r, c.g, c.b]), 3));
		return keep(out);
	});
}

/** A colored part: `geo` in `color`. */
function dyed(key:string, geo:THREE.BufferGeometry, color:number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0):PropPart {
	return at(key, tinted(geo, color), colored, x, y, z, rx, ry, rz, false);
}

const steel = paint(0xaab2bc, { rim: 0.5 });
const fur = paint(0x7a5a3e, { pattern: 'thatch', patternScale: 0.05, patternInk: 0.35 });
const sootMat = paint(0x2a2420, { outline: false });

/** Bottle glass, a color a bottle. */
const GLASS = [0x2f7d4a, 0xb5651d, 0x3a5fa8, 0x9a2f3a, 0x6a3f8f, 0x3f9a8f] as const;
/** Bottles of five shapes: a wine bottle, a round flask, a potion's bulb, a square case bottle and a tall thin one. */
const BOTTLES = [
	solid([{ r: 0.035, y: 0 }, { r: 0.038, y: 0.16 }, { r: 0.015, y: 0.2 }, { r: 0.012, y: 0.27 }, { r: 0.015, y: 0.28 }], 8),
	solid([{ r: 0.02, y: 0 }, { r: 0.06, y: 0.03 }, { r: 0.065, y: 0.07 }, { r: 0.04, y: 0.11 }, { r: 0.014, y: 0.13 }, { r: 0.014, y: 0.19 }, { r: 0.018, y: 0.2 }], 8),
	solid([{ r: 0.03, y: 0 }, { r: 0.045, y: 0.04 }, { r: 0.03, y: 0.08 }, { r: 0.012, y: 0.1 }, { r: 0.012, y: 0.14 }], 8),
	solid([{ r: 0.045, y: 0 }, { r: 0.045, y: 0.15 }, { r: 0.012, y: 0.18 }, { r: 0.012, y: 0.22 }], 4),
	solid([{ r: 0.025, y: 0 }, { r: 0.028, y: 0.22 }, { r: 0.01, y: 0.26 }, { r: 0.01, y: 0.32 }], 8),
];
const BOTTLE_TALL = [0.28, 0.2, 0.14, 0.22, 0.32];
const bottleCork = keep(new THREE.CylinderGeometry(0.013, 0.011, 0.03, 5));

/** Bottle `n` of the shapes and colors, by number: no two neighbors alike. */
/** How far a cork stands over its bottle's neck. */
const CORK_OVER = 0.025;

/** Bottle `n` of the shapes no taller, cork and all, than `room`, and of the colors, by number: no two neighbors alike. */
function bottle(n:number, x:number, y:number, z:number, room = Infinity):PropPart[] {
	const fits = range(BOTTLES.length).filter((i) => BOTTLE_TALL[i]! + CORK_OVER <= room);
	const shape = fits[n % fits.length]!;
	return [
		dyed('bottle', BOTTLES[shape]!, GLASS[(n * 7 + 3) % GLASS.length]!, x, y, z, 0, n),
		at('bottle-cork', bottleCork, endGrain, x, y + BOTTLE_TALL[shape]! + 0.01, z, 0, 0, 0, false),
	];
}

/** Five bottles of every shape, huddled. */
function bottles():PropPart[] {
	return [[-0.1, -0.03], [-0.02, 0.05], [0.06, -0.04], [0.13, 0.04], [0.02, -0.1]].flatMap(([x, z], i) => bottle(i * 3 + 1, x!, 0, z!));
}

// Shelves of bottles and jars, standing on the floor against a wall.

/** A bottle shelf's boards, how thick, and its top: what stands on a board stands below the next board up, or the top. */
const SHELF_BOARDS = [0.35, 0.8, 1.25, 1.7];
const SHELF_BOARD = 0.03;
const SHELF_TOP = 1.9;
const tallShelfSide = box(0.04, SHELF_TOP, 0.3);
const tallShelfBoard = keep(bevelBox(1.0, SHELF_BOARD, 0.3, 0.01));

function bottleShelf():PropPart[] {
	return [
		at('shelf-side', tallShelfSide, woodDark, -0.5, 0, 0),
		at('shelf-side', tallShelfSide, woodDark, 0.5, 0, 0),
		at('shelf-top', box(1.06, 0.05, 0.32), woodDark, 0, SHELF_TOP, 0),
		...SHELF_BOARDS.map((y) => at('shelf-board', tallShelfBoard, wood, 0, y, 0)),
		...SHELF_BOARDS.flatMap((y, k) => {
			const room = (SHELF_BOARDS[k + 1] ?? SHELF_TOP) - y - SHELF_BOARD;
			return range(7).flatMap((i) => bottle(k * 7 + i, -0.39 + i * 0.13, y + SHELF_BOARD, (i % 2) * 0.05 - 0.03, room));
		}),
		at('jar-tall', jarTall, glazes[0]!, -0.3, 0.03, 0),
		at('jar-squat', jarSquat, glazes[2]!, 0.1, 0.03, 0),
		at('jar-tall', jarTall, glazes[1]!, 0.32, 0.03, 0),
	];
}

// Tavern: kegs, tankards, candles and tables of three kinds.

const lyingBarrel = (():THREE.BufferGeometry => keep(barrelBody.clone().translate(0, -0.27, 0).rotateX(Math.PI / 2)))();

function kegs():PropPart[] {
	return [
		...[-0.18, 0.18].map((z) => at('keg-rail', box(1.4, 0.08, 0.06), woodDark, 0, 0.14, z)),
		...[-0.66, 0.66].map((x) => at('keg-leg', box(0.06, 0.22, 0.5), woodDark, x, 0, 0)),
		...[-0.45, 0, 0.45].flatMap((x) => [
			at('keg', lyingBarrel, wood, x, 0.42, 0),
			at('keg-tap', box(0.04, 0.06, 0.08), brass, x, 0.36, 0.3),
		]),
	];
}

const tankardBody = solid([{ r: 0.045, y: 0 }, { r: 0.048, y: 0.13 }], 10);
const tankardHandle = keep(new THREE.TorusGeometry(0.035, 0.008, 4, 8, Math.PI).rotateZ(-Math.PI / 2));
const foam = keep(new THREE.CylinderGeometry(0.045, 0.045, 0.015, 10).translate(0, 0.137, 0));
const cup = solid([{ r: 0.03, y: 0 }, { r: 0.022, y: 0.02 }, { r: 0.022, y: 0.05 }, { r: 0.042, y: 0.1 }], 10);

/** A wooden tankard, hooped, a head of ale on it. */
function tankard(x:number, z:number, ry:number):PropPart[] {
	return [
		at('tankard', tankardBody, wood, x, 0, z, 0, ry),
		at('tankard-hoop', band(0.048, 0.02, 0.02, 10), iron, x, 0, z, 0, ry),
		at('tankard-handle', tankardHandle, iron, x + Math.cos(ry) * 0.048, 0.07, z - Math.sin(ry) * 0.048, 0, ry),
		at('tankard-foam', foam, linen, x, 0, z, 0, ry, 0, false),
	];
}

/** One tankard on its foot, its handle to its +X: the one a drinker holds. */
export function tankardMesh():THREE.Group {
	const g = new THREE.Group();
	for (const part of tankard(0, 0, 0)) {
		const mesh = new THREE.Mesh(part.geom, part.mat);
		mesh.position.set(part.x, part.y, part.z);
		mesh.rotation.set(part.rx, part.ry, part.rz);
		mesh.castShadow = part.castShadow;
		g.add(mesh);
	}
	return g;
}

/** Three tankards and a pewter cup. */
function tankards():PropPart[] {
	return [...tankard(-0.12, 0.02, 0.4), ...tankard(0.08, -0.06, 2.2), ...tankard(0.14, 0.1, -0.9), at('cup', cup, steel, -0.02, 0, 0.12)];
}

const candleHolder = solid([{ r: 0.09, y: 0 }, { r: 0.085, y: 0.015 }], 10);
const candleFlame = keep(new THREE.IcosahedronGeometry(0.014, 0).scale(1, 1.8, 1));
const drip = keep(new THREE.IcosahedronGeometry(0.012, 0));

/** Three candles of three heights on an iron dish, lit. */
function candles():PropPart[] {
	return [
		at('candle-dish', candleHolder, iron),
		...[[-0.04, -0.02, 0.15], [0.04, 0.03, 0.1], [0.0, 0.05, 0.07]].flatMap(([x, z, tall]) => [
			at('candle', keep(new THREE.CylinderGeometry(0.016, 0.018, tall!, 8).translate(0, tall! / 2, 0)), cream, x!, 0.015, z!),
			at('candle-drip', drip, cream, x! + 0.015, 0.015 + tall! * 0.6, z!),
			at('candle-flame', candleFlame, glow, x!, 0.04 + tall!, z!, 0, 0, 0, false),
		]),
	];
}

/** A lantern hung over a table on a chain from the ceiling: its lantern hangs `LANTERN_HANG` over the table top, which it stands on. */
const LANTERN_HANG = HANGS_OVER.hangingLantern ?? 0;
const lanternChain = keep(tube([{ x: 0, y: LANTERN_HANG + 0.3, z: 0 }, { x: 0, y: HOUSE_WALL_HEIGHT - TABLE_TOP, z: 0 }], 0.008, 4));

function hangingLantern():PropPart[] {
	return [...lantern().map((part) => ({ ...part, y: part.y + LANTERN_HANG })), at('lantern-chain', lanternChain, iron)];
}

/** The tiny light a lit prop's flame gives (`Candlelight`): how high it burns over the prop's foot, how far it reaches and how bright it is. */
export interface PropLight {
	y:number;
	range:number;
	intensity:number;
}

/** What gives a tiny light of its own: each lit candle and lantern, about a pace round it, a lantern a little more than candles. */
export const PROP_LIGHT:{ [propID in PropID]?:PropLight } = {
	candles: { y: 0.17, range: 0.85, intensity: 2.5 },
	lantern: { y: 0.1, range: 1.1, intensity: 3.5 },
	hangingLantern: { y: LANTERN_HANG + 0.1, range: 1.4, intensity: 4 },
};

const ROUND_TABLE = 0.55;

function roundTable():PropPart[] {
	return [
		at('round-top', solid([{ r: ROUND_TABLE, y: 0 }, { r: ROUND_TABLE, y: 0.06 }], 16), wood, 0, TABLE_TOP - 0.06, 0),
		at('round-pedestal', solid([{ r: 0.08, y: 0 }, { r: 0.06, y: TABLE_TOP - 0.06 }], 8), woodDark),
		at('round-foot', box(0.8, 0.06, 0.1), woodDark, 0, 0, 0, 0, Math.PI / 4),
		at('round-foot', box(0.8, 0.06, 0.1), woodDark, 0, 0, 0, 0, -Math.PI / 4),
	];
}

function longTable():PropPart[] {
	return [
		at('long-top', keep(bevelBox(2.0, 0.07, 0.8, 0.02)), wood, 0, TABLE_TOP - 0.07, 0),
		...[-0.75, 0.75].flatMap((x) => [
			at('long-trestle', box(0.08, TABLE_TOP - 0.07, 0.5), woodDark, x, 0, 0),
			at('long-foot', box(0.1, 0.06, 0.72), woodDark, x, 0, 0),
		]),
		at('long-stretcher', rod(1.5, 0.03), woodDark, 0, 0.3, 0),
	];
}

const stoolLeg = keep(tube([{ x: 0, y: 0.42, z: 0 }, { x: 0, y: 0, z: 0.16 }], 0.018, 5));

function stool():PropPart[] {
	return [
		at('stool-seat', solid([{ r: 0.17, y: 0 }, { r: 0.17, y: 0.05 }], 12), wood, 0, 0.41, 0),
		...[0, 1, 2].map((i) => at('stool-leg', stoolLeg, woodDark, 0, 0, 0, 0, (i * Math.PI * 2) / 3)),
	];
}

/** A bar stool: its seat a stool's height over its footrest, its legs splayed from under the seat (`top`) to the floor (`foot`), radii in meters. */
const BAR_STOOL_SEAT = BAR_STOOL_FOOTREST + 0.41;
const BAR_STOOL_LEGS = { top: 0.1, foot: 0.19 };
const barStoolLeg = keep(tube([{ x: 0, y: BAR_STOOL_SEAT, z: BAR_STOOL_LEGS.top }, { x: 0, y: 0, z: BAR_STOOL_LEGS.foot }], 0.02, 5));
// The ring runs through the legs where they pass the footrest's height, its top level with it.
const barStoolRing = keep(new THREE.TorusGeometry(BAR_STOOL_LEGS.foot + (BAR_STOOL_LEGS.top - BAR_STOOL_LEGS.foot) * (BAR_STOOL_FOOTREST / BAR_STOOL_SEAT), 0.016, 5, 16).rotateX(Math.PI / 2));

function barStool():PropPart[] {
	return [
		at('bar-stool-seat', solid([{ r: 0.18, y: 0 }, { r: 0.18, y: 0.05 }], 12), wood, 0, BAR_STOOL_SEAT, 0),
		...range(4).map((i) => at('bar-stool-leg', barStoolLeg, woodDark, 0, 0, 0, 0, (i * Math.PI) / 2 + Math.PI / 4)),
		at('bar-stool-ring', barStoolRing, iron, 0, BAR_STOOL_FOOTREST - 0.016, 0),
	];
}

function armchair():PropPart[] {
	return [
		at('armchair-seat', keep(bevelBox(0.56, 0.08, 0.52, 0.02)), woodDark, 0, 0.36, 0),
		at('armchair-cushion', keep(bevelBox(0.48, 0.06, 0.44, 0.03)), quilt, 0, 0.43, 0.02),
		...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([s, t]) => at('armchair-leg', box(0.06, 0.36, 0.06), woodDark, s! * 0.25, 0, t! * 0.23)),
		at('armchair-back', box(0.56, 0.78, 0.07), woodDark, 0, 0.44, -0.25),
		at('armchair-pad', box(0.46, 0.55, 0.03), quilt, 0, 0.55, -0.205),
		...[-0.28, 0.28].map((x) => at('armchair-arm', box(0.07, 0.24, 0.5), wood, x, 0.44, 0)),
	];
}

// Bedchamber: a great bed for two, under a quilt and a fur.

function bigBed():PropPart[] {
	return [
		at('bed-frame', keep(bevelBox(1.6, 0.2, 2.0, 0.03)), wood, 0, 0.06, 0),
		...[-0.76, 0.76].flatMap((x) => [at('bed-post', box(0.09, 1.3, 0.09), woodDark, x, 0, -0.96), at('bed-post', box(0.09, 0.62, 0.09), woodDark, x, 0, 0.96)]),
		at('bed-head', box(1.5, 0.7, 0.05), wood, 0, 0.45, -0.96),
		at('bed-foot', box(1.5, 0.35, 0.05), wood, 0, 0.22, 0.96),
		at('bed-tick', keep(bevelBox(1.5, 0.12, 1.85, 0.05)), linen, 0, 0.26, 0),
		at('bed-quilt', keep(bevelBox(1.54, 0.07, 1.2, 0.03)), quilt, 0, 0.33, 0.3),
		at('bed-fur', keep(bevelBox(1.58, 0.05, 0.45, 0.03)), fur, 0, 0.39, 0.62),
		...[-0.36, 0.36].map((x) => at('bed-pillow', keep(bevelBox(0.6, 0.1, 0.3, 0.05)), linen, x, 0.36, -0.7)),
	];
}

// The hall: plate armor on its stand, a shield, a stag's head, a banner, rugs and a fur.

const cuirass = keep(lathe([{ r: 0, y: 0 }, { r: 0.15, y: 0 }, { r: 0.17, y: 0.1 }, { r: 0.19, y: 0.3 }, { r: 0.17, y: 0.45 }, { r: 0.09, y: 0.53 }, { r: 0, y: 0.53 }], 10).scale(1, 1, 0.7));
const fauld = keep(lathe([{ r: 0.16, y: 0 }, { r: 0.2, y: -0.22 }, { r: 0.19, y: -0.22 }, { r: 0.15, y: 0 }], 10).scale(1, 1, 0.75));
const helm = solid([{ r: 0.11, y: 0 }, { r: 0.12, y: 0.14 }, { r: 0.1, y: 0.22 }, { r: 0.04, y: 0.26 }], 10);
const pauldron = keep(blob(0.11, 0.07, 0.11));

function armorStand():PropPart[] {
	return [
		at('stand-base', box(0.45, 0.05, 0.4), woodDark),
		at('stand-post', box(0.06, 1.45, 0.06), woodDark, 0, 0.05, 0),
		at('cuirass', cuirass, steel, 0, 0.85, 0),
		at('fauld', fauld, steel, 0, 0.88, 0),
		...[-0.2, 0.2].map((x) => at('pauldron', pauldron, steel, x, 1.33, 0, 0, 0, x)),
		at('helm', helm, steel, 0, 1.42, 0),
		at('helm-slit', box(0.16, 0.025, 0.02), sootMat, 0, 1.55, 0.1, 0, 0, 0, false),
		dyed('helm-plume', keep(blob(0.03, 0.1, 0.09)), 0xa8302a, 0, 1.72, -0.02),
	];
}

const heater = (():THREE.BufferGeometry => {
	const shape = new THREE.Shape();
	shape.moveTo(-0.25, 0.22);
	shape.lineTo(0.25, 0.22);
	shape.quadraticCurveTo(0.27, -0.12, 0, -0.32);
	shape.quadraticCurveTo(-0.27, -0.12, -0.25, 0.22);
	return keep(new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: false, curveSegments: 6 }).translate(0, 0, -0.02));
})();

/** A heater shield on the wall, blue with a gold cross and an iron boss. */
function shield():PropPart[] {
	return [
		dyed('shield', heater, 0x2f4f8f, 0, 1.55, 0),
		dyed('shield-cross', box(0.06, 0.5, 0.01), 0xd8a83a, 0, 1.3, 0.025),
		dyed('shield-cross', box(0.46, 0.06, 0.01), 0xd8a83a, 0, 1.6, 0.025),
		at('shield-boss', keep(blob(0.05, 0.05, 0.03)), steel, 0, 1.6, 0.03),
	];
}

/** A stag's head: a skull tapering to its muzzle, along +Z and tipped a little down. */
const stagHead = (():THREE.BufferGeometry => {
	const geo = lathe([
		{ r: 0, y: -0.05 },
		{ r: 0.05, y: -0.03 },
		{ r: 0.066, y: 0.02 },
		{ r: 0.06, y: 0.07 },
		{ r: 0.044, y: 0.12 },
		{ r: 0.032, y: 0.16 },
		{ r: 0.025, y: 0.185 },
		{ r: 0, y: 0.192 },
	], 8);
	return keep(geo.rotateX(Math.PI / 2 + 0.35).scale(0.82, 1, 1));
})();
const stagEar = keep(new THREE.ConeGeometry(0.028, 0.09, 6).scale(1, 1, 0.4));
const stagRound = (r:number):THREE.BufferGeometry => keep(blob(r, r, r, 6, 4));

/** One antler, on the head's `side`: a beam curving out and up in three lengths, thinner each, and three tines rising off it. */
function stagAntler(side:number):THREE.BufferGeometry[] {
	const p = (x:number, y:number, z:number):{ x:number; y:number; z:number } => ({ x: side * x, y, z });
	const beam = [p(0.035, 0.06, 0.03), p(0.08, 0.12, 0.02), p(0.14, 0.19, 0), p(0.165, 0.29, 0.01), p(0.145, 0.39, 0.03)];
	return [
		tube(beam.slice(0, 3), 0.014, 6),
		tube(beam.slice(2, 4), 0.011, 6),
		tube(beam.slice(3, 5), 0.008, 6),
		tube([beam[1]!, p(0.075, 0.18, 0.07), p(0.07, 0.21, 0.1)], 0.007, 5),
		tube([beam[2]!, p(0.125, 0.27, 0.04), p(0.115, 0.32, 0.05)], 0.007, 5),
		tube([beam[3]!, p(0.2, 0.36, 0), p(0.215, 0.41, 0)], 0.007, 5),
	].map(keep);
}

const STAG = { coat: 0x7a5232, back: 0x4e3220, throat: 0xd2b48a, nose: 0x231611, eye: 0x120c0a, glint: 0xfff6e0, antler: [0x7a6048, 0xbfa47c, 0xeadcc0] };

/** A stag's head on a shield-shaped plaque: a dark back and a pale throat, ears, glinting eyes, a dark nose and branching antlers. */
function trophy():PropPart[] {
	const y = 1.7;
	return [
		at('trophy-plaque', keep(heater.clone().scale(0.62, 0.72, 1)), woodDark, 0, y - 0.06, -0.13),
		dyed('trophy-neck', keep(blob(0.075, 0.1, 0.09, 7, 5)), STAG.coat, 0, y - 0.03, -0.06),
		dyed('trophy-mane', keep(blob(0.06, 0.05, 0.08, 7, 4)), STAG.back, 0, y + 0.04, -0.06),
		dyed('trophy-throat', keep(blob(0.045, 0.07, 0.05, 6, 4)), STAG.throat, 0, y - 0.07, -0.01),
		dyed('trophy-head', stagHead, STAG.coat, 0, y + 0.02, 0),
		dyed('trophy-brow', keep(blob(0.055, 0.03, 0.05, 6, 4)), STAG.back, 0, y + 0.065, 0.02),
		dyed('trophy-chin', keep(blob(0.026, 0.018, 0.05, 6, 4)), STAG.throat, 0, y - 0.05, 0.12),
		dyed('trophy-nose', keep(blob(0.026, 0.02, 0.016, 6, 4)), STAG.nose, 0, y - 0.04, 0.18),
		...[-1, 1].flatMap((side) => [
			dyed('trophy-ear', stagEar, STAG.coat, side * 0.075, y + 0.07, -0.01, -0.2, 0, -side * 1.0),
			dyed('trophy-eye', stagRound(0.012), STAG.eye, side * 0.047, y + 0.025, 0.05),
			dyed('trophy-glint', stagRound(0.004), STAG.glint, side * 0.054, y + 0.031, 0.058),
			...stagAntler(side).map((geo, i) => dyed('trophy-antler', geo, STAG.antler[Math.min(i, 2)]!, 0, y + 0.02, 0)),
		]),
	];
}

/** A long banner hung from a rod on the wall: red, two gold bands and a device. */
function wallBanner():PropPart[] {
	return [
		at('banner-rod', rod(0.84, 0.015), iron, 0, 2.25, 0),
		dyed('banner-cloth', box(0.7, 1.2, 0.02), 0x8f2a2a, 0, 1.03, 0),
		...[1.18, 2.08].map((y) => dyed('banner-band', box(0.7, 0.06, 0.01), 0xd8a83a, 0, y, 0.012)),
		dyed('banner-device', keep(new THREE.CylinderGeometry(0.13, 0.13, 0.01, 12).rotateX(Math.PI / 2)), 0xd8a83a, 0, 1.65, 0.015),
	];
}

const pelt = (():THREE.BufferGeometry => {
	const shape = new THREE.Shape();
	// Half the outline, nose to tail, then the other half mirrored: forelegs, a narrow waist, hind legs.
	const half = [[0, 0.85], [0.12, 0.7], [0.18, 0.55], [0.48, 0.5], [0.3, 0.35], [0.32, 0], [0.28, -0.3], [0.52, -0.45], [0.3, -0.55], [0.12, -0.75], [0, -0.82]];
	shape.moveTo(0, 0.85);
	[...half.slice(1), ...half.slice(0, -1).reverse().map(([x, z]) => [-x!, z!])].forEach(([x, z]) => shape.lineTo(x!, z!));
	return keep(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, 0.012, 0));
})();

function furRug():PropPart[] {
	return [at('fur-rug', pelt, fur, 0, 0, 0, 0, 0, 0, false)];
}

/** A woven rug: deep red, a gold and blue border, a diamond in its middle. */
function rug():PropPart[] {
	return [
		dyed('rug', box(2.0, 0.012, 1.3), 0x8a2a2a),
		...[-0.55, 0.55].map((z) => dyed('rug-border', box(1.9, 0.014, 0.08), 0xd8a83a, 0, 0, z)),
		...[-0.9, 0.9].map((x) => dyed('rug-border', box(0.08, 0.014, 1.2), 0x2f4f8f, x, 0, 0)),
		dyed('rug-diamond', box(0.5, 0.015, 0.5), 0xd8a83a, 0, 0, 0, 0, Math.PI / 4),
	];
}

// The hearth's and the street's leavings: a heap of trash.

function trash():PropPart[] {
	return [
		at('trash-board', box(0.5, 0.03, 0.09), woodLight, -0.1, 0.02, 0.05, 0.1, 0.5, 0.2),
		at('trash-board', box(0.34, 0.03, 0.09), wood, 0.12, 0.01, -0.08, 0, -0.7),
		dyed('trash-rag', keep(blob(0.14, 0.03, 0.1)), 0x6a6458, 0.05, 0.02, 0.12),
		dyed('trash-rag', keep(blob(0.1, 0.025, 0.08)), 0x8a5a3a, -0.18, 0.02, -0.1),
		at('trash-bone', longBone, boneMat, 0.15, 0.025, 0.12, 0, 1.2),
		at('trash-crumple', keep(new THREE.IcosahedronGeometry(0.05, 0)), linen, -0.05, 0.04, -0.15),
		at('trash-core', fruit, rotten[1]!, 0.22, 0.04, -0.02),
		at('trash-shard', smallPot, terracotta, -0.25, 0.05, 0.15, 1.2, 0.4),
	];
}

// The market: trinkets, herbs, lavender, bread, a mortar and a chalk board.

const pendantChain = box(0.006, 0.1, 0.006);
const gem = keep(new THREE.IcosahedronGeometry(0.022, 0));
const GEMS = [0xc23b3a, 0x3a7fc2, 0x3fae6a, 0xd8a83a, 0x9a4fc2] as const;

/** A stand of pendants on a counter, a ring or two before it. */
function trinkets():PropPart[] {
	return [
		at('trinket-base', box(0.32, 0.03, 0.12), woodDark),
		...[-0.13, 0.13].map((x) => at('trinket-post', box(0.025, 0.36, 0.025), woodDark, x, 0.03, 0)),
		at('trinket-bar', rod(0.32, 0.01), brass, 0, 0.37, 0),
		...GEMS.flatMap((color, i) => [
			at('trinket-chain', pendantChain, brass, -0.1 + i * 0.05, 0.27, 0),
			dyed('trinket-gem', gem, color, -0.1 + i * 0.05, 0.255, 0),
		]),
		at('trinket-ring', keep(new THREE.TorusGeometry(0.025, 0.007, 4, 10)), brass, 0.06, 0.035, 0.09, Math.PI / 2),
	];
}

const bundle = keep(new THREE.CylinderGeometry(0.015, 0.07, 0.32, 6).translate(0, -0.16, 0));
const HERBS = [0x5f7f3a, 0x7a8a4a, 0x8a6fc8, 0x4f6a2f, 0xa89a4a] as const;

/** Five bundles of herbs hung head down to dry from a rail. */
function herbs():PropPart[] {
	return [
		at('herb-rail', rod(1.0, 0.015), woodDark, 0, 1.95, 0),
		...HERBS.flatMap((color, i) => [
			at('herb-twine', box(0.01, 0.06, 0.01), straw, -0.4 + i * 0.2, 1.89, 0),
			dyed('herb-bundle', bundle, color, -0.4 + i * 0.2, 1.9, 0, 0, i),
		]),
	];
}

const lavenderSpike = keep(new THREE.CylinderGeometry(0.006, 0.012, 0.16, 4).translate(0, 0.08, 0));

/** A clay pot of lavender. */
function lavender():PropPart[] {
	return [
		at('lavender-pot', solid([{ r: 0.07, y: 0 }, { r: 0.09, y: 0.14 }, { r: 0.1, y: 0.15 }], 10), terracotta),
		at('lavender-leaves', keep(blob(0.09, 0.05, 0.09)), leaf, 0, 0.15, 0),
		...range(9).map((i) => dyed('lavender-spike', lavenderSpike, i % 3 === 0 ? 0x6f55b0 : 0x8a6fc8, Math.cos(i * 2.4) * 0.06 * (i % 2 + 0.5), 0.17, Math.sin(i * 2.4) * 0.06 * (i % 2 + 0.5), Math.sin(i) * 0.3, 0, Math.cos(i) * 0.3)),
	];
}

const loaf = keep(blob(0.09, 0.045, 0.05));
const roll = keep(blob(0.045, 0.035, 0.045));
const crust = 0xc8873a;

/** A basket heaped with loaves and rolls. */
function breadBasket():PropPart[] {
	return [
		at('basket', basketBody, wicker),
		dyed('loaf', loaf, crust, -0.05, 0.22, 0, 0, 0.4),
		dyed('loaf', loaf, 0xb87532, 0.06, 0.23, 0.05, 0, -0.6),
		...[[0.08, -0.08], [-0.1, 0.09], [0, -0.1]].map(([x, z]) => dyed('roll', roll, crust, x!, 0.22, z!)),
	];
}

/** A stone mortar, its pestle in it. */
function mortar():PropPart[] {
	return [
		at('mortar', solid([{ r: 0.06, y: 0 }, { r: 0.08, y: 0.03 }, { r: 0.075, y: 0.09 }], 10), stone),
		at('pestle', keep(tube([{ x: 0, y: 0.04, z: 0 }, { x: 0.04, y: 0.2, z: 0.02 }], 0.016, 5)), stone),
	];
}

/** A chalk board on legs, its prices chalked on. */
function chalkboard():PropPart[] {
	return [
		...[-0.3, 0.3].map((x) => at('chalk-leg', box(0.05, 1.15, 0.05), woodDark, x, 0, 0)),
		at('chalk-frame', box(0.62, 0.7, 0.04), woodDark, 0, 0.42, 0),
		dyed('chalk-slate', box(0.54, 0.62, 0.01), 0x2a302c, 0, 0.46, 0.022),
		...[0.95, 0.85, 0.75, 0.65, 0.55].map((y, i) => dyed('chalk-line', box(0.2 + (i * 37 % 20) / 100, 0.018, 0.005), 0xe8e4d8, -0.05 + (i % 2) * 0.04, y, 0.03)),
	];
}

// Stairs up to the floors over the ground floor: a flight of heavy timber along the wall, on a stone step.

/** How high its top step stands: the ceiling's height, where it goes on up out of sight. */
const STAIR_RISE = HOUSE_WALL_HEIGHT - 0.03;
const STAIR_STEPS = 13;
/** How far its flight runs along the wall, how wide it is, and how far its stone foot step reaches out before it. */
const STAIR_RUN = 2.6;
const STAIR_WIDTH = 0.9;
const STAIR_FOOT = 0.5;
/** Where its flight starts along the wall, the stone step before it, so the whole stands about its middle. */
const STAIR_START = -(STAIR_RUN + STAIR_FOOT) / 2 + STAIR_FOOT;
/** How high its handrail stands over the line of the treads, and its stout posts' and rail's thickness. */
const RAIL_OVER = 0.85;
const NEWEL = 0.15;
const RAIL = { thick: 0.09, wide: 0.11 };
const BALUSTER = 0.08;

/**
 * Closed steps, each a block of timber under a thick plank tread, along the wall (−Z) and rising toward +X; a stout
 * stringer pegged along the open side, a newel post with a knob at the foot and one up to the ceiling at the top, a
 * thick handrail on chunky balusters, and a stone step at the foot.
 */
function stairs():PropPart[] {
	const run = STAIR_RUN / STAIR_STEPS;
	const rise = STAIR_RISE / STAIR_STEPS;
	const edge = STAIR_WIDTH / 2;
	const tread = keep(bevelBox(run + 0.05, 0.06, STAIR_WIDTH + 0.04, 0.015));
	const slope = Math.atan2(STAIR_RISE, STAIR_RUN);
	const length = Math.hypot(STAIR_RISE, STAIR_RUN);
	// A point `t` (0 to 1) up the flight, `over` above the line of its treads' noses.
	const upAt = (t:number, over:number):[number, number] => [STAIR_START + t * STAIR_RUN, t * STAIR_RISE + over];
	const [midX, midY] = upAt(0.5, 0);
	// The handrail's underside at `x` along the flight.
	const railUnder = (x:number):number => midY + RAIL_OVER + (x - midX) * Math.tan(slope);
	return [
		at('stair-foot', keep(bevelBox(STAIR_FOOT + 0.05, 0.14, STAIR_WIDTH + 0.1, 0.03)), stone, STAIR_START - STAIR_FOOT / 2, 0, 0),
		...range(STAIR_STEPS).flatMap((i) => {
			const x = STAIR_START + (i + 0.5) * run;
			const top = (i + 1) * rise;
			return [
				at('stair-block', box(run, top - 0.06, STAIR_WIDTH - 0.04), woodDark, x, 0, 0),
				at('stair-tread', tread, wood, x - 0.02, top - 0.06, 0),
			];
		}),
		at('stair-stringer', box(length + 0.3, 0.26, 0.1), woodDark, midX, midY - 0.2, edge + 0.04, 0, 0, slope),
		...range(6).map((i) => {
			const [x, y] = upAt((i + 0.5) / 6, -0.13);
			return at('stair-peg', keep(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 6).rotateX(Math.PI / 2)), endGrain, x, y, edge + 0.1);
		}),
		at('stair-newel', box(NEWEL, 1.15, NEWEL), woodDark, STAIR_START, 0, edge + 0.04),
		at('stair-knob', keep(new THREE.IcosahedronGeometry(0.1, 1)), wood, STAIR_START, 1.22, edge + 0.04),
		at('stair-post', box(NEWEL, HOUSE_WALL_HEIGHT, NEWEL), woodDark, STAIR_START + STAIR_RUN - NEWEL / 2, 0, edge + 0.04),
		...range(5).map((i) => {
			const [x, y] = upAt((i + 1) / 6, 0);
			// Up into the rail: past its underside at the baluster's uphill face, to the middle of its thickness.
			const top = railUnder(x + BALUSTER / 2) + RAIL.thick / 2 / Math.cos(slope);
			return at('stair-baluster', box(BALUSTER, top - y, BALUSTER), wood, x, y, edge + 0.04);
		}),
		at('stair-rail', box(length - 0.1, RAIL.thick, RAIL.wide), woodDark, midX, midY + RAIL_OVER, edge + 0.04, 0, 0, slope),
	];
}

// Places of work: beds of vegetables and of herbs, bee skeps, a loom, a potter's wheel, a wash tub, a chopping block
// and a beam to scrape hides on.

const raisedBoard = box(2.0, 0.22, 0.05);
const raisedEnd = box(0.05, 0.22, 0.9);
const cabbage = keep(new THREE.IcosahedronGeometry(0.11, 1).scale(1, 0.7, 1));
const sprout = keep(new THREE.ConeGeometry(0.04, 0.16, 4).translate(0, 0.08, 0));

/** A raised bed of boards and soil, 2 m by 1, planted with `plants` in rows. */
function raisedBed(plants:PropPart[]):PropPart[] {
	return [
		at('bed-board', raisedBoard, woodDark, 0, 0, -0.45),
		at('bed-board', raisedBoard, woodDark, 0, 0, 0.45),
		at('bed-end', raisedEnd, woodDark, -0.98, 0, 0),
		at('bed-end', raisedEnd, woodDark, 0.98, 0, 0),
		at('bed-soil', box(1.92, 0.04, 0.86), soil, 0, 0.16, 0, 0, 0, 0, false),
		...plants,
	];
}

function vegetableBed():PropPart[] {
	return raisedBed(range(5).flatMap((i) => [
		dyed('cabbage', cabbage, i % 2 ? 0x6a9a3a : 0x4f8a3a, -0.76 + i * 0.38, 0.22, -0.2, 0, i),
		at('carrot-top', sprout, leaf, -0.76 + i * 0.38, 0.2, 0.22, 0, i),
	]));
}

function herbBed():PropPart[] {
	return raisedBed(range(8).map((i) => dyed('herb-clump', keep(blob(0.11, 0.08, 0.11)), HERBS[i % HERBS.length]!, -0.8 + i * 0.23, 0.22, (i % 2) * 0.36 - 0.18)));
}

const skep = keep(lathe([{ r: 0, y: 0 }, { r: 0.24, y: 0 }, { r: 0.25, y: 0.12 }, { r: 0.2, y: 0.3 }, { r: 0.1, y: 0.42 }, { r: 0, y: 0.46 }], 12));

/** A straw skep on a stump. */
function beehive():PropPart[] {
	return [
		at('hive-stump', solid([{ r: 0.2, y: 0 }, { r: 0.18, y: 0.35 }], 10), wood),
		at('hive-skep', skep, wicker, 0, 0.35, 0),
		...[0.45, 0.55, 0.65].map((y, i) => at('hive-ring', band(0.24 - i * 0.025, y, 0.025, 12), straw)),
		at('hive-door', box(0.08, 0.05, 0.02), sootMat, 0, 0.36, 0.24, 0, 0, 0, false),
	];
}

/** An upright loom, leaning back a little: warp hanging from its beam, cloth woven at the top, weights below. */
function loom():PropPart[] {
	const lean = -0.15;
	return [
		...[-0.65, 0.65].map((x) => at('loom-post', box(0.08, 1.95, 0.08), woodDark, x, 0, -0.1, lean)),
		at('loom-beam', rod(1.5, 0.05), wood, 0, 1.85, -0.38),
		at('loom-bar', rod(1.4, 0.03), wood, 0, 0.75, -0.2),
		dyed('loom-cloth', box(1.1, 0.45, 0.015), 0x3f5f8f, 0, 1.38, -0.33, lean),
		dyed('loom-stripe', box(1.1, 0.06, 0.017), 0xc23b3a, 0, 1.5, -0.33, lean),
		dyed('loom-warp', box(1.1, 1.05, 0.006), 0xe8dcc0, 0, 0.35, -0.18, lean),
		...range(8).map((i) => at('loom-weight', keep(blob(0.04, 0.05, 0.04)), stone, -0.49 + i * 0.14, 0.3, -0.13)),
	];
}

/** A low wheel a potter kneels at, a pot half thrown on it. */
function potterWheel():PropPart[] {
	return [
		at('wheel-base', box(0.5, 0.2, 0.5), woodDark),
		at('wheel-head', solid([{ r: 0.25, y: 0 }, { r: 0.25, y: 0.05 }], 14), wood, 0, 0.2, 0),
		at('wheel-pot', jug, terracotta, 0, 0.25, 0),
		at('wheel-bucket', bucketBody, wood, 0.42, 0, 0.1),
	];
}

/** A wash tub of water, a washboard in it, linen over its rim. */
function washTub():PropPart[] {
	return [
		at('tub', solid([{ r: 0.3, y: 0 }, { r: 0.36, y: 0.35 }], 14), wood),
		at('tub-hoop', band(0.32, 0.06, 0.03), iron),
		at('tub-hoop', band(0.355, 0.28, 0.03), iron),
		at('tub-water', keep(new THREE.CircleGeometry(0.34, 14).rotateX(-Math.PI / 2)), water, 0, 0.32, 0, 0, 0, 0, false),
		at('tub-board', box(0.3, 0.55, 0.02), woodLight, 0.08, 0.1, -0.12, -0.3),
		at('tub-linen', keep(bevelBox(0.3, 0.03, 0.4, 0.01)), linen, -0.3, 0.33, 0.05, 0, 0.3, 0.5),
	];
}

/** A stump to split logs on, an axe stuck in it, split logs round it. */
function choppingBlock():PropPart[] {
	return [
		at('block', solid([{ r: 0.26, y: 0 }, { r: 0.22, y: 0.45 }], 10), wood),
		at('block-top', keep(new THREE.CircleGeometry(0.22, 10).rotateX(-Math.PI / 2)), endGrain, 0, 0.452, 0),
		at('axe-handle', keep(tube([{ x: 0, y: 0.46, z: 0 }, { x: 0.25, y: 0.75, z: 0.05 }], 0.016, 5)), woodLight),
		at('axe-head', box(0.05, 0.12, 0.14), iron, 0.02, 0.42, 0, 0, 0, 0.7),
		...[[0.45, 0.1, 0.3], [-0.4, -0.2, 1.4], [0.1, 0.45, 2.2]].map(([x, z, ry]) => at('log', log, wood, x!, 0.075, z!, 0, ry!)),
	];
}

/** A log on two legs, sloping from the ground up to the scraper's waist, a hide over it. */
function hideBeam():PropPart[] {
	const tilt = Math.atan2(0.75, 1.3);
	return [
		at('beam-log', keep(new THREE.CylinderGeometry(0.11, 0.13, 1.5, 9).rotateX(Math.PI / 2 - tilt)), wood, 0, 0.42, 0),
		...[-0.18, 0.18].map((x) => at('beam-leg', box(0.06, 0.75, 0.06), woodDark, x, 0, 0.6)),
		dyed('beam-hide', keep(bevelBox(0.5, 0.02, 1.0, 0.01)), 0xb08a62, 0, 0.55, -0.05, -tilt),
	];
}

const catalog:Record<PropID, PropPart[]> = {
	broom: broom(),
	bucket: bucket(),
	barrel: [
		at('barrel', barrelBody, wood),
		at('barrel-hoop', band(0.19, 0.05, 0.035), iron),
		at('barrel-hoop', band(0.214, 0.25, 0.035), iron),
		at('barrel-hoop', band(0.19, 0.46, 0.035), iron),
	],
	crate: crate(),
	flowerbed: flowerbed(),
	table: table(),
	chair: chair(),
	bench: bench(),
	well: well(),
	woodpile: woodpile(),
	wheelbarrow: wheelbarrow(),
	cart: cart(),
	handCart: handCart(),
	sawhorse: sawhorse(),
	sacks: sacks(),
	lantern: lantern(),
	shelf: shelf(),
	bookshelf: bookshelf(),
	questBoard: questBoard(),
	jars: jars(),
	weaponRack: weaponRack(),
	bed: bed(),
	trunk: trunk(),
	pots: pots(),
	urn: urn(),
	basket: basket(),
	rottenBasket: basket(rotten),
	drums: drums(),
	fallenColumn: fallenColumn(),
	rubble: rubble(),
	bones: bones(),
	brazier: brazier(),
	curtains: curtains(),
	wallShelf: wallShelf(),
	plate: plate(),
	fishRack: fishRack(),
	creel: creel(),
	oars: oars(),
	net: net(),
	leanTo: leanTo(),
	bedroll: bedroll(),
	bottles: bottles(),
	bottleShelf: bottleShelf(),
	kegs: kegs(),
	tankards: tankards(),
	candles: candles(),
	hangingLantern: hangingLantern(),
	roundTable: roundTable(),
	longTable: longTable(),
	stool: stool(),
	barStool: barStool(),
	armchair: armchair(),
	bigBed: bigBed(),
	armorStand: armorStand(),
	shield: shield(),
	trophy: trophy(),
	wallBanner: wallBanner(),
	furRug: furRug(),
	rug: rug(),
	trash: trash(),
	trinkets: trinkets(),
	herbs: herbs(),
	lavender: lavender(),
	breadBasket: breadBasket(),
	mortar: mortar(),
	chalkboard: chalkboard(),
	stairs: stairs(),
	vegetableBed: vegetableBed(),
	herbBed: herbBed(),
	beehive: beehive(),
	loom: loom(),
	potterWheel: potterWheel(),
	washTub: washTub(),
	choppingBlock: choppingBlock(),
	hideBeam: hideBeam(),
};

export function propParts(id:PropID):PropPart[] {
	const parts = catalog[id];
	if (id !== 'weaponRack') {
		return parts;
	}
	const model = rackSwordParts();
	if (!model) {
		return parts;
	}
	return [...parts.filter((part) => !(part.key.startsWith('sword-') && part.x < -0.1)), ...model];
}
