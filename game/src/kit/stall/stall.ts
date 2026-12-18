import * as THREE from 'three';
import { bevelBox, Component, GameObject, mergeParts, mergeStill, register, solidMesh, yawToForward, type PosedPart } from '@arc-director/kindling';
import { groupBy, maxBy, minBy, range, sumBy } from 'arc-director/utils';
import { BoxCollider, Named } from '../../engine/components';
import { Furniture, Tabletop, type Seating, type SeatPlan, type TopShape } from '../furniture/furniture';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import type { DemoWorld } from '../../engine/demo-world';
import { goodsMesh } from '../../items/goods';
import { findCarried } from '../../items/inventory';
import { PALETTE, toon } from '../../render/toon';
import { awningMaterial, bannerMaterial, buntingOf, clothMaterial, counterClothMaterial, type AwningName, type Emblem } from './stall-cloth';
import { CELL_SIZE } from '../../world/constants';
import type { ChunkEntity, DemoChunk } from '../../world/demo-chunk';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import { stallYaw } from '../props/dressing-plan';
import { wallFaceInset } from '../walls/thin-wall';
import { entityPoint, thingAt, type Thing } from '../thing';

/**
 * A stall's frame, by its roof, in its mesh's meters (before {@link STALL_SCALE}): a counter `w` across at
 * `counterZ` between posts at `back` and `front`, under canvas `awning` wide in `scallops` widths, a scallop of its valance each, reaching `eave`
 * past the posts (all of it moved `shift` along Z), `y(z)` high, sagging `sag(v)` from its back edge (v 0) to its
 * front (v 1). A `ridge` roof rests on a ridge pole on a king post at each end.
 */
interface StallRoof {
	w:number;
	back:number;
	front:number;
	counterZ:number;
	awning:number;
	scallops:number;
	eave:number;
	shift:number;
	y:(z:number)=>number;
	sag:(v:number)=>number;
	ridge?:true;
}

/** A stall's roof: a lean-to sloping down to the back, or a ridge with two slopes. */
const STALL_ROOFS = {
	leanTo: {
		w: 1.5, back: -0.3, front: 0.7, counterZ: 0.12, awning: 1.74, scallops: 7, eave: 0.7, shift: -0.1,
		// One plane rising from over the back posts to over the front posts, on past both.
		y: (z) => 1.94 + (0.42 * (z + 0.3)) / 1.08,
		sag: (v) => 0.12 * Math.sin(Math.PI * v),
	},
	ridge: {
		w: 2.35, back: -0.95, front: 1.05, counterZ: 0.62, awning: 3.1, scallops: 10, eave: 0.32, shift: 0, ridge: true,
		// 36 degrees down either side of the ridge, 3.1 m up at the scale the stall is drawn.
		y: (z) => 2.82 - 0.73 * Math.abs(z - 0.05),
		sag: (v) => 0.07 * Math.abs(Math.sin(2 * Math.PI * v)),
	},
} satisfies { [roof:string]:StallRoof };

type StallRoofName = keyof typeof STALL_ROOFS;

/**
 * A stall's look, by its def: its awning when its legend names none (a stall of the market's, which sells anything,
 * has none of its own), its roof (a lean-to when unset), and `bench` a bench before the counter that customers sit on
 * (restaurant stalls).
 */
type StallStyle = { awning?:AwningName; roof?:StallRoofName; bench?:boolean; shelf?:boolean };

const STALL_STYLES:{ [name:string]:StallStyle } = {
	stall_baker: { awning: 'bakery' },
	stall_weaver: { awning: 'weaver' },
	stall_potter: { awning: 'potter' },
	stall_cutler: { awning: 'cutler' },
	stall_sushi: { awning: 'sushi', bench: true },
	stall_market: { roof: 'ridge' },
	stall_market_bench: { roof: 'ridge', bench: true },
};

/** A stall's awning: its legend's, else its def's. */
export function stallAwning(legend:{ def:string; awning?:AwningName; name?:string }):AwningName {
	const awning = legend.awning ?? STALL_STYLES[legend.def]?.awning;
	if (!awning) {
		throw new Error(`stall ${legend.name ?? legend.def}: its legend names no awning, and ${legend.def} has none`);
	}
	return awning;
}

/** Whether a legend's `def` is a stall (not a shop counter). */
export const isStallDef = (def:string):boolean => def in STALL_STYLES;

/** A stall's frame, by its style. */
const roofOf = (style:StallStyle):StallRoof => STALL_ROOFS[style.roof ?? 'leanTo'];

/** A shop counter's look, by its def: the boards, the front panels' paint, and what lines the front. */
type CounterStyle = { wood:number; shelf?:boolean };

const COUNTER_STYLES:{ [name:string]:CounterStyle } = {
	counter_apothecary: { wood: 0x3e2a1e, shelf: true },
	counter_toys: { wood: 0xc49a5a, shelf: true },
	counter_bar: { wood: 0x4a2e1a, shelf: true },
};

/** Uniform scale on the whole stall mesh. */
const STALL_SCALE = 1.1;
const STALL_D = 0.6;
const COUNTER_H = 0.86;
/** A shop counter stands where a lean-to stall's counter does. */
const COUNTER_Z = STALL_ROOFS.leanTo.counterZ;

/** How wide a place on a bench is: one body's. */
const PLACE_WIDTH = 0.6;
/** The customers' bench: how far before the counter's middle its own is, clear of the counter top so someone sat on it leans over the top and does not sit up through it; its depth, and its board's width short of the counter's. */
const BENCH_OUT = 0.68;
const BENCH_DEPTH = 0.3;
const BENCH_SHORT = 0.1;
/** How far a sitter's serving sits from their place on the bench, toward the counter: just inside its front edge (meters). */
const SERVING_REACH = 0.45;

/** How far its canvas runs from the back edge (v 0) to the front (v 1), and where along Z. */
const roofEnds = (r:StallRoof):{ from:number; to:number } => ({ from: r.back - r.eave + r.shift, to: r.front + r.eave + r.shift });
const roofV = (r:StallRoof, z:number):number => {
	const { from, to } = roofEnds(r);
	return (z - from) / (to - from);
};

/** Center Y of a 6 cm cross beam at `z`, clear of the canvas where it sags lowest. */
function beamY(r:StallRoof, z:number):number {
	return r.y(z) - r.sag(roofV(r, z)) - 0.06;
}

/** How far a valance hangs below the awning's edge, at its tongues' tips. */
const VALANCE = 0.22;

/**
 * Canvas from past the back posts (over the merchant) to past the front posts, over the ridge if it has one, sagging
 * between its edges, with a valance of rounded tongues, one per scallop, on both edges; painted as awning `look`.
 */
function awningMesh(r:StallRoof, look:AwningName):THREE.Mesh {
	const { from, to } = roofEnds(r);
	const width = r.awning;
	const nu = 3;
	const nz = 8;
	const pos:number[] = [];
	const uv:number[] = [];
	const idx:number[] = [];
	const roofZ = (v:number):number => from + (to - from) * v;
	const roofY = (u:number, v:number):number => r.y(roofZ(v)) - r.sag(v) * Math.sin(Math.PI * u);
	// Its length down the slopes and both valances, which its picture is painted to, the valances a band at either end.
	const slope = sumBy(range(nz), (j) => Math.hypot(roofZ((j + 1) / nz) - roofZ(j / nz), r.y(roofZ((j + 1) / nz)) - r.y(roofZ(j / nz))));
	const length = slope + 2 * VALANCE;
	const band = VALANCE / length;
	const along = (v:number):number => band + (1 - 2 * band) * v;
	for (let s = 0; s < r.scallops; s++) {
		const base = pos.length / 3;
		const rows:number[][] = [];
		const vertex = (u:number, x:number, y:number, z:number, v:number):number => {
			pos.push(x, y, z);
			uv.push(u, v);
			return pos.length / 3 - 1 - base;
		};
		// `t` of the way down the valance at edge `v`, 1 its tongues' tips.
		const valanceRow = (v:number, t:number, z:number):number[] => range(nu + 1).map((i) => {
			const u = (s + i / nu) / r.scallops;
			const tongue = t < 1 ? 1 : 0.5 + 0.5 * Math.sin(Math.PI * (i / nu));
			return vertex(u, (u - 0.5) * width, roofY(u, v) - VALANCE * t * tongue, z, v === 0 ? band * (1 - t) : 1 - band * (1 - t));
		});
		rows.push(valanceRow(0, 1, from - 0.005), valanceRow(0, 0.5, from - 0.005));
		for (let j = 0; j <= nz; j++) {
			const v = j / nz;
			rows.push(range(nu + 1).map((i) => {
				const u = (s + i / nu) / r.scallops;
				return vertex(u, (u - 0.5) * width, roofY(u, v), roofZ(v), along(v));
			}));
		}
		rows.push(valanceRow(1, 0.5, to + 0.005), valanceRow(1, 1, to + 0.005));
		for (let j = 0; j < rows.length - 1; j++) {
			for (let i = 0; i < nu; i++) {
				const a = base + rows[j]![i]!;
				const b = base + rows[j]![i + 1]!;
				const d = base + rows[j + 1]![i]!;
				const e = base + rows[j + 1]![i + 1]!;
				idx.push(a, d, b, b, d, e);
			}
		}
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	geo.setIndex(idx);
	geo.computeVertexNormals();
	return solidMesh(geo, awningMaterial(look, r.scallops, length / width, band));
}

function box(w:number, h:number, d:number):THREE.BoxGeometry {
	return new THREE.BoxGeometry(w, h, d);
}

/** How high over the ground a banner's hem hangs. */
const BANNER_HEM = 0.1;

/**
 * A banner down the counter's front, its sign `emblem` in awning `look`'s colors, under a cloth of its ground laid
 * over the counter's top.
 */
function bannerMeshes(r:StallRoof, look:AwningName, emblem:Emblem):THREE.Mesh[] {
	const width = r.w + 0.14;
	const depth = STALL_D + 0.12;
	const height = COUNTER_H - BANNER_HEM;
	const cloth = new THREE.PlaneGeometry(width, height);
	// Its picture's top row is v 0.
	const uv = cloth.getAttribute('uv');
	for (let i = 0; i < uv.count; i++) {
		uv.setY(i, 1 - uv.getY(i));
	}
	cloth.translate(0, BANNER_HEM + height / 2, r.counterZ + depth / 2 + 0.006);
	const top = box(width + 0.01, 0.008, depth + 0.01).translate(0, COUNTER_H + 0.004, r.counterZ);
	return [solidMesh(cloth, bannerMaterial(look, emblem, width / height)), solidMesh(top, counterClothMaterial(look))];
}

/** How many pennants hang on a meter of bunting, and how far its string sags at its middle. */
const PENNANTS_PER_METER = 5;
const BUNTING_SAG = 0.12;
/** A pennant hanging point down from its string. */
const PENNANT = new THREE.ShapeGeometry(new THREE.Shape([new THREE.Vector2(-0.08, 0), new THREE.Vector2(0.08, 0), new THREE.Vector2(0, -0.2)]));

/** Pennants in awning `look`'s bunting colors, in turn, on a sagging string under the front eave beam. */
function buntingMeshes(r:StallRoof, look:AwningName):THREE.Mesh[] {
	const eaveZ = roofEnds(r).to - 0.08;
	const z = eaveZ + 0.04;
	const span = r.w + 0.1;
	const sagAt = (x:number):number => beamY(r, eaveZ) - 0.03 - BUNTING_SAG * (1 - (2 * x / span) ** 2);
	const string = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(range(9).map((i) => {
		const x = -span / 2 + (i * span) / 8;
		return new THREE.Vector3(x, sagAt(x), z);
	})), 16, 0.006, 3);
	const colors = buntingOf(look);
	const count = Math.round(span * PENNANTS_PER_METER);
	const xAt = (i:number):number => -span / 2 + ((i + 0.5) * span) / count;
	return [
		solidMesh(string, clothMaterial(PALETTE.linen)),
		...colors.map((color, k) => solidMesh(
			mergeParts(range(count).filter((i) => i % colors.length === k).map(xAt).map((x) => ({ geo: PENNANT, x, y: sagAt(x), z }))),
			clothMaterial(color),
		)),
	];
}

/**
 * Marketplace stall facing +Z (the customer): a plank counter, corner posts, a scalloped awning painted as `look` on
 * its roof's frame with its bunting under the front eave, a `banner` down its counter's front if it has one, and its
 * own stock on the counter.
 */
function createStallMesh(style:StallStyle, look:AwningName, wares:readonly string[], banner?:Emblem):THREE.Group {
	const r = roofOf(style);
	const g = new THREE.Group();
	const boards = toon(PALETTE.wood, { pattern: 'plank', patternScale: 0.1, patternInk: 0.4 });
	const dark = toon(PALETTE.woodDark);
	const add = (geo:THREE.BufferGeometry, mat:THREE.Material):void => {
		g.add(solidMesh(geo, mat));
	};
	const hw = r.w * 0.5;
	const cz = r.counterZ;
	const benchW = r.w - BENCH_SHORT;
	add(mergeParts([
		{ geo: box(r.w, 0.8, 0.05), y: 0.4, z: cz - STALL_D * 0.5 },
		{ geo: box(0.05, 0.8, STALL_D), x: -hw, y: 0.4, z: cz },
		{ geo: box(0.05, 0.8, STALL_D), x: hw, y: 0.4, z: cz },
		{ geo: box(r.w + 0.14, 0.06, STALL_D + 0.12), y: COUNTER_H - 0.03, z: cz },
		style.bench // A bench for customers
			? { geo: box(benchW, 0.04, BENCH_DEPTH), y: 0.4, z: cz + BENCH_OUT }
			: { geo: box(r.w, 0.8, 0.05), y: 0.4, z: cz + STALL_D * 0.5 },
		...style.shelf // A shelf behind the counter
			? [ { geo: box(r.w + 0.05, 0.04, 0.2), y: 0.6, z: cz - STALL_D * 0.5 - 0.1 } ]
			: [],
	]), boards);
	const px = hw + 0.06;
	const { from, to } = roofEnds(r);
	const post = (z:number):PosedPart[] => [-px, px].map((x) => ({ geo: box(0.08, r.y(z) - 0.04, 0.08), x, y: (r.y(z) - 0.04) * 0.5, z }));
	// Eave beam under the awning past a row of posts, held by a diagonal brace off each post.
	const eave = (postZ:number, eaveZ:number):PosedPart[] => {
		const eaveY = beamY(r, eaveZ);
		const braceY = r.y(postZ) - 0.54;
		const brace = box(0.05, Math.hypot(eaveZ - postZ, eaveY - braceY), 0.05);
		const rx = Math.atan2(eaveZ - postZ, eaveY - braceY);
		return [
			{ geo: box(r.w + 0.2, 0.06, 0.06), y: eaveY, z: eaveZ },
			...[-px, px].map((x) => ({ geo: brace, x, y: (braceY + eaveY) * 0.5, z: (postZ + eaveZ) * 0.5, rx })),
		];
	};
	// A ridge roof's pole, on a king post at each end standing on a tie beam from back post to front post.
	const mid = (r.back + r.front) / 2;
	const tieY = beamY(r, r.back);
	const ridge:PosedPart[] = r.ridge
		? [
			{ geo: box(r.w + 0.2, 0.06, 0.06), y: r.y(mid) - 0.06, z: mid },
			...[-px, px].flatMap((x) => [
				{ geo: box(0.06, 0.06, r.front - r.back), x, y: tieY, z: mid },
				{ geo: box(0.06, r.y(mid) - tieY, 0.06), x, y: (r.y(mid) + tieY) / 2, z: mid },
			]),
		]
		: [];
	add(mergeParts([
		...post(r.back),
		...post(r.front),
		{ geo: box(r.w + 0.2, 0.06, 0.06), y: beamY(r, r.back), z: r.back },
		{ geo: box(r.w + 0.2, 0.06, 0.06), y: beamY(r, r.front), z: r.front },
		...(style.bench ? [-0.5, 0.5].map((side) => ({ geo: box(0.05, 0.38, BENCH_DEPTH - 0.04), x: side * (benchW - 0.2), y: 0.19, z: cz + BENCH_OUT })) : []),
		...eave(r.back, from + 0.08),
		...eave(r.front, to - 0.08),
		...ridge,
	]), dark);
	g.add(awningMesh(r, look), ...buntingMeshes(r, look));
	if (banner) {
		g.add(...bannerMeshes(r, look, banner));
	}
	placeWares(g, wares, cz, r.w - 0.35, style.bench);
	g.scale.setScalar(STALL_SCALE);
	return g;
}

/** A shop counter's mesh `length` meters long, its own stock on the counter. */
function createCounterMesh(style:CounterStyle, length:number, wares:readonly string[]):THREE.Group {
	const g = new THREE.Group();
	const width = length / STALL_SCALE;
	const boards = toon(style.wood, { pattern: 'plank', patternScale: 0.1, patternInk: 0.4 });
	const add = (geo:THREE.BufferGeometry, mat:THREE.Material):void => {
		g.add(solidMesh(geo, mat));
	};
	const cz = COUNTER_Z;
	// The body: a closed box under a thick top that overhangs on the customer's side.
	add(mergeParts([
		{ geo: bevelBox(width + 0.16, 0.08, STALL_D + 0.16, 0.02), y: COUNTER_H - 0.04, z: cz + 0.02 },
		{ geo: box(width, COUNTER_H - 0.08, STALL_D), y: (COUNTER_H - 0.08) * 0.5, z: cz },
		...style.shelf // A shelf behind the counter
			? [ { geo: box(width, 0.04, 0.2), y: 0.6, z: cz - STALL_D * 0.5 - 0.1 } ]
			: [],
	]), boards);
	placeWares(g, wares, cz, 1.15);
	g.scale.setScalar(STALL_SCALE);
	return g;
}

/** Goods on the counter at `cz`, at most `spread` apart, in the stall's local frame (before the stall scale): back by the seller where customers sit and lean over the front. */
function placeWares(g:THREE.Group, ids:readonly string[], cz:number, spread:number, bench = false):void {
	const n = ids.length;
	if (n === 0) {
		return;
	}
	const span = Math.min(spread, 0.36 * (n - 1));
	ids.forEach((id, i) => {
		const ware = goodsMesh(id);
		if (!ware) {
			return;
		}
		const x = n === 1 ? 0 : -span / 2 + (span * i) / (n - 1);
		ware.position.set(x, COUNTER_H, cz + (bench ? -0.12 : 0.08));
		ware.rotation.y = (i - (n - 1) / 2) * 0.4;
		g.add(ware);
	});
}

/** On a counter's bench: whatever of the counter's wares each sitter carries, set on the counter before them, gone once eaten. */
class Servings extends Component {
	public static override restsUnseen = true;
	public wares:readonly string[] = [];
	private readonly _plates:(THREE.Object3D | null)[] = [];

	public override lateUpdate():void {
		const furniture = this.gameObject.getComponent(Furniture);
		const scene = this.gameObject.world?.native;
		if (!furniture || !scene) {
			return;
		}
		const yaw = this.gameObject.transform.yaw;
		const toCounter = yawToForward(yaw + Math.PI);
		for (let i = 0; i < furniture.places; i++) {
			const sitter = furniture.occupants[i];
			const meshID = sitter ? findCarried(sitter, (it) => this.wares.includes(it.meshID))?.meshID : undefined;
			let plate = this._plates[i] ?? null;
			if (plate?.name !== meshID) {
				plate?.removeFromParent();
				plate = meshID ? goodsMesh(meshID) ?? null : null;
				if (plate) {
					plate.name = meshID!;
					plate.rotation.y = yaw;
					scene.add(plate);
				}
				this._plates[i] = plate;
			}
			const at = furniture.placeAt(i);
			plate?.position.set(at.x + toCounter.x * SERVING_REACH, COUNTER_H * STALL_SCALE, at.z + toCounter.z * SERVING_REACH);
		}
	}

	public override onDestroy():void {
		this._plates.forEach((plate) => plate?.removeFromParent());
	}
}

/**
 * How a seller's post stands, in its own frame (+Z its customers' side): how wide it is, its counter's top `top` m deep
 * and `height` m up with its middle `middle` m before the post's, what is solid from `back` to `front`, and its
 * customers' bench, if it has one: `z` m before the post's middle, `width` m long, of `places` places.
 */
interface StallFrame {
	width:number;
	middle:number;
	top:number;
	height:number;
	back:number;
	front:number;
	bench?:{ z:number; width:number; places:number };
}

/** How the post of def `def` stands, `width` m wide when it is a counter along a row of cells. */
function stallFrame(def:string, width:number):StallFrame {
	const counter = COUNTER_STYLES[def];
	const style = counter ?? STALL_STYLES[def]!;
	// Only a stall seats customers; a shop counter has no bench, and stands where a lean-to's counter does.
	const benched = !counter && !!STALL_STYLES[def]!.bench;
	const frame = counter ? STALL_ROOFS.leanTo : roofOf(STALL_STYLES[def]!);
	// Solid from the shelf behind the counter, or the counter's back, out to the bench's front, or the counter's: nobody walks through any.
	const middle = frame.counterZ * STALL_SCALE;
	const depth = (STALL_D + 0.12) * STALL_SCALE;
	const benchZ = (frame.counterZ + BENCH_OUT) * STALL_SCALE;
	const seat = (frame.w - BENCH_SHORT) * STALL_SCALE;
	return {
		width: counter ? width : (frame.w + 0.14) * STALL_SCALE,
		middle,
		// Overhanging the counter, which customers lean on.
		top: depth + 0.04 * STALL_SCALE,
		height: COUNTER_H * STALL_SCALE,
		back: middle - depth / 2 - (style.shelf ? 0.15 : 0),
		front: benched ? benchZ + (BENCH_DEPTH / 2) * STALL_SCALE : middle + depth / 2,
		// Customers sit on it side by side, facing the counter: as many as its width fits.
		bench: benched ? { z: benchZ, width: seat, places: Math.floor(seat / PLACE_WIDTH) } : undefined,
	};
}

/**
 * Where the post of `run`'s cells (one name) stands, world: in the middle of the whole run, a counter along a row of cells
 * reaching out to the face of any wall at either end; turned `yaw`, `span` m along its row.
 */
function stallPlace(chunk:DemoChunk, run:readonly ChunkEntity[]):{ x:number; y:number; z:number; yaw:number; span:number } {
	const ent = run[0]!;
	const alongZ = run.some((e) => e.localZ !== ent.localZ);
	const along = (e:ChunkEntity):number => (alongZ ? e.localZ : e.localX);
	const first = minBy(run, along)!;
	const last = maxBy(run, along)!;
	const [sx, sz] = alongZ ? [0, 1] : [1, 0];
	const reach = (e:ChunkEntity, step:number):number => wallFaceInset(chunk.tile(e.localX + sx * step, e.localZ + sz * step));
	const start = along(first) * CELL_SIZE - reach(first, -1);
	const end = (along(last) + 1) * CELL_SIZE + reach(last, 1);
	const axis = alongZ ? 'z' : 'x';
	const at = entityPoint(chunk, ent);
	at[axis] = (alongZ ? chunk.worldOriginZ() : chunk.worldOriginX()) + (start + end) / 2 + (ent.offset?.[axis] ?? 0);
	return { ...at, yaw: ent.yaw ?? stallYaw(ent.localZ), span: end - start };
}

/** Each seller's post on the chunk: its cells, by the name they share. */
function stallRuns(chunk:DemoChunk):ChunkEntity[][] {
	const ents = chunk.entities.filter((ent) => ent.def in STALL_STYLES || ent.def in COUNTER_STYLES);
	return [...groupBy(ents, (ent) => ent.name ?? `${ent.localX},${ent.localZ}`).values()];
}

/**
 * Every seller's post's counter on the map as a top, and the places on the customers' benches before them, as they
 * stand once spawned: what sitters there lean on.
 */
export function stallSeating(terrain:GlyphTerrain):Seating {
	const tops:TopShape[] = [];
	const seats:SeatPlan[] = [];
	for (const chunk of terrain.chunks) {
		for (const run of stallRuns(chunk)) {
			const at = stallPlace(chunk, run);
			const frame = stallFrame(run[0]!.def, at.span);
			const ahead = { x: Math.sin(at.yaw), z: Math.cos(at.yaw) };
			tops.push({ x: at.x + ahead.x * frame.middle, z: at.z + ahead.z * frame.middle, yaw: at.yaw, top: at.y + frame.height, w: frame.width, d: frame.top, isRound: false });
			if (frame.bench) {
				seats.push({ at: { x: at.x + ahead.x * frame.bench.z, z: at.z + ahead.z * frame.bench.z }, floor: at.y, yaw: at.yaw + Math.PI, places: frame.bench.places, width: frame.bench.width, hasFront: true });
			}
		}
	}
	return { tops, seats };
}

/**
 * A seller's post: a stall in the square, or a counter inside a shop (`yaw` in its legend turns it to the door). A
 * counter drawn over a row of cells (one glyph, so one name) is one counter along them, out to the face of any wall
 * at either end.
 */
function spawnStall(world:DemoWorld, chunk:DemoChunk, run:ChunkEntity[]):void {
	const ent = run[0]!;
	const at = stallPlace(chunk, run);
	const go = thingAt(chunk, ent, `stall_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Stall');
	go.transform.localPosition = { x: at.x, y: at.y, z: at.z };
	go.transform.yaw = at.yaw;
	const counter = COUNTER_STYLES[ent.def];
	const { width, middle, top: depth, height, back, front, bench: seating } = stallFrame(ent.def, at.span);
	const wares = ent.on ?? [];
	const look = counter ? undefined : stallAwning(ent);
	register(go.id, () => mergeStill(counter ? createCounterMesh(counter, width, wares) : createStallMesh(STALL_STYLES[ent.def]!, look!, wares, ent.banner)));
	go.addComponent(DemoMeshRenderer, { meshID: go.id });
	const solid = new GameObject(`${go.id} counter`, 'Stall');
	solid.parent = go;
	solid.transform.localPosition = { x: 0, y: height * 0.5, z: (back + front) / 2 };
	// A collider stands square to the world, not to its object: a post turned sideways is long along Z.
	const isSideways = Math.abs(Math.sin(go.transform.yaw)) > 0.5;
	solid.addComponent(BoxCollider, { size: isSideways ? { x: front - back, y: height, z: width } : { x: width, y: height, z: front - back } });
	const top = new GameObject(`${go.id} top`, 'Stall');
	top.parent = go;
	top.transform.localPosition = { x: 0, y: height, z: middle };
	top.transform.yaw = go.transform.yaw;
	top.addComponent(Tabletop, { top: go.transform.position.y + height, w: width, d: depth });
	if (seating) {
		const bench = new GameObject(`${ent.name ?? go.id}Bench`, 'Bench');
		bench.parent = go;
		bench.transform.localPosition = { x: 0, y: 0, z: seating.z };
		bench.transform.yaw = go.transform.yaw + Math.PI;
		bench.addComponent(Named, { id: bench.id });
		bench.addComponent(Furniture, { kind: 'chair', places: seating.places, width: seating.width });
		bench.addComponent(Servings, { wares });
	}
	world.add(go);
}

/** Every seller's post on the chunk: its cells, by the name they share. Its def is its look; `on`, the wares on its counter. */
export const stall:Thing = {
	defs: [...Object.keys(STALL_STYLES), ...Object.keys(COUNTER_STYLES)],
	spawn: (world, chunk, ents) => {
		const posts = groupBy(ents, (ent) => ent.name ?? `${ent.localX},${ent.localZ}`);
		posts.forEach((run) => spawnStall(world, chunk, run));
	},
};

