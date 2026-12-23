import * as THREE from 'three';
import { bevelBox, GameObject, MeshRenderer, mergeParts, solidMesh, tube, type PosedPart, type SfxPatch, type XZ } from '@arc-director/kindling';
import { showNamingText } from 'arc-director';
import { range } from 'arc-director/utils';
import { cueAt } from '../../audio/cue';
import { Barrier, BoxCollider, Lock, lockedNote, lockedReason, setOpen } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { Order } from '../../engine/order';
import { findCarried } from '../../items/inventory';
import type { ItemInstance } from '../../items/instance';
import type { UseResult } from '../../items/use';
import { doorMat, PALETTE, plankMat, toon } from '../../render/toon';
import { doorInteriorAlong, nearestDoorway } from '../houses/interior';
import { CELL_SIZE, WALL_HEIGHT } from '../../world/constants';
import { sharedMesh, thingAt, type Sense, type Thing } from '../thing';

/** A door's creak and thud opening, and its creak, slam and latch shutting. */
const SFX = {
	open: {
		gain: 0.9,
		layers: [
			{ kind: 'creak', dur: 0.62, freq: 38, freqTo: 22, cutoff: 260, q: 5, gain: 0.8 },
			{ kind: 'creak', dur: 0.4, when: 0.12, freq: 70, freqTo: 45, cutoff: 480, q: 7, gain: 0.35 },
			{ kind: 'thump', dur: 0.12, freq: 90, when: 0.02, gain: 0.35 },
		],
	},
	close: {
		gain: 0.95,
		layers: [
			{ kind: 'creak', dur: 0.24, freq: 45, freqTo: 30, cutoff: 280, q: 5, gain: 0.5 },
			{ kind: 'thump', dur: 0.14, freq: 78, when: 0.08, gain: 0.8 },
			{ kind: 'click', dur: 0.04, freq: 280, when: 0.16, gain: 0.35 },
		],
	},
} satisfies { [id:string]:SfxPatch };

/** How near a walker comes to a shut door before it reaches out and opens it. */
const DOOR_REACH = 1.2;
/** How far past a door a walker stands before shutting it behind itself, clear of the leaf. */
const LEAF_CLEAR = 0.6;

export class Door extends Barrier {
	public static override order = Order.door;
	public static override saved = ['open'];
	public open = false;
	public axis:'x' | 'z' = 'x';
	/** The way out through it, where it has one: its front, as what is put against it reads it. */
	public front:XZ | undefined;
	public panel:GameObject | null = null;
	/** Hung from the other side of its doorway. */
	public flipped = false;
	/** Named building this door opens into, if any. */
	public buildingID = '';
	/** Who walked up and opened it, and from which side ({@link sideOf}), to shut it behind them once through unless still locked. */
	private _openedBy:{ body:GameObject; side:number } | null = null;

	/**
	 * Opens or shuts it, with its creak. `unlock` turns its key first ({@link Lock.turnKey}). Every hand, key, walker and
	 * riddle opens a door through here.
	 */
	public setOpen(open:boolean, unlock = false):void {
		if (setOpen(this, open, unlock, SFX)) {
			this._openedBy = null;
			this.syncCollision();
		}
	}

	/**
	 * Called as `body` walks toward `to` near this door. If the door is shut and in the way, `body` opens it (and unlocks
	 * it, if it carries the key). Once `body` is through, it shuts the door behind itself, unless the door is still locked:
	 * then it is left open, so whoever follows can get through.
	 */
	public walkThrough(body:GameObject, to:XZ):void {
		const p = body.transform.position;
		const side = this.sideOf(p);
		if (!this.open) {
			const d = this.gameObject.transform.position;
			if ((to.x - p.x) * (d.x - p.x) + (to.z - p.z) * (d.z - p.z) > 0 && this.opensFrom(body, p)) {
				this.setOpen(true, true);
				this._openedBy = { body, side };
			}
		}
		else if (this._openedBy?.body === body && side * this._openedBy.side < 0 && Math.abs(side) > LEAF_CLEAR && !this.gameObject.getComponent(Lock)?.locked) {
			this.setOpen(false);
		}
	}

	/** How far `at` stands out from it along its passage: positive one way, negative the other. */
	private sideOf(at:XZ):number {
		const p = this.gameObject.transform.position;
		return this.axis === 'x' ? at.x - p.x : at.z - p.z;
	}

	/** Its key opens it ({@link Lock.useKey}). */
	public useOn(character:GameObject, item:ItemInstance):UseResult | undefined {
		return this.gameObject.getComponent(Lock)?.useKey(character, item, () => this.setOpen(true, true));
	}

	/** Keep the AABB in sync the moment the leaf moves — do not wait for the next tick. */
	public syncCollision():void {
		if (!this.panel) {
			return;
		}
		const yaw = this.leafYaw;
		this.panel.transform.localYaw = yaw;
		const offset = Math.sin(yaw) * 0.5;
		this.panel.transform.localPosition.z = this.flipped ? -offset : offset;
		this.panel.transform.localPosition.x = offset;
		const collider = this.panel.getComponent(BoxCollider);
		if (collider) {
			// The leaf, thin across the doorway when shut and along the wall when open.
			const thinX = (this.axis === 'x') !== this.open;
			collider.size = { x: thinX ? 0.16 : 1, y: 2.12, z: thinX ? 1 : 0.16 };
		}
	}

	public override update(dt:number):void {
		this.syncCollision();
	}

	/** After physics: the leaf on its hinge (a gate's second leaf the other way, on its own pier), and the sheet that stops light while it is shut. */
	public override lateUpdate():void {
		const mesh = this.gameObject.getComponent(MeshRenderer)?.mesh;
		if (!mesh) {
			return;
		}
		const yaw = this.leafYaw;
		const hinge = mesh.getObjectByName('hinge');
		const hinge2 = mesh.getObjectByName('hinge2');
		if (hinge) {
			hinge.rotation.y = yaw;
		}
		if (hinge2) {
			hinge2.rotation.y = -yaw;
		}
		const occluder = mesh.getObjectByName('doorOccluder');
		if (occluder) {
			occluder.visible = !this.open;
		}
	}

	/** The leaf's yaw on its hinge: a quarter turn open, else across the doorway (from the other side when `flipped`). */
	private get leafYaw():number {
		return this.open ? -Math.PI / 2 : this.flipped ? Math.PI : 0;
	}

	/** Shut. Its open leaf clears nothing by walking up to it. */
	public override get standsInWay():boolean {
		return !this.open;
	}

	/**
	 * Whether `body` at `from` can open it: no lock holds it, `body` carries its key, or its lock bars only the other
	 * side.
	 */
	public override opensFrom(body:GameObject, from:XZ):boolean {
		const lock = this.gameObject.getComponent(Lock);
		if (!lock?.locked || findCarried(body, (it) => lock.fits(it))) {
			return true;
		}
		const inward = doorInteriorAlong(this.gameObject);
		return lock.lockedFrom === 'outside' && inward !== 0 && this.sideOf(from) * inward >= 0;
	}

	/** Locked, and `body` lacks the key. */
	protected blockedText(body:GameObject, name:(id:string)=>string):string {
		const lock = this.gameObject.getComponent(Lock)!;
		return `${name(this.label)} is ${showNamingText(lockedReason(this.gameObject.world, lock, body), name)}`;
	}

	/** A landmark to open and shut, as minds see it. */
	public sense():Sense {
		const state = this.open ? 'open' : 'shut';
		return {
			kind: 'Door',
			tags: ['door', 'landmark'],
			prominent: true,
			interactable: true,
			movable: false,
			note: state,
			state: { door: state },
			examine: (name, nameOf, viewer) => `${name} is a door, ${state}${lockedNote(this.gameObject, nameOf, viewer)}.`,
		};
	}
}

/** A walker heading for `to` within arm's reach of a door walks through it ({@link Door.walkThrough}). */
export function openDoorAhead(character:GameObject, to:XZ):void {
	const p = character.transform.position;
	const doorGo = character.world && nearestDoorway(character.world, p.x, p.z, DOOR_REACH);
	doorGo?.getComponent(Door)?.walkThrough(character, to);
}

export function interactDoor(character:GameObject, doorGo:GameObject):string {
	const lock = doorGo.getComponent(Lock);
	const door = doorGo.getComponent(Door);
	if (!door) {
		return 'not a door';
	}
	// Anyone can close a door; a lock only has a say in opening it.
	if (!door.open && lock && !door.opensFrom(character, character.transform.position)) {
		const refused = lock.refusal(character);
		if (refused) {
			return refused;
		}
		door.setOpen(true, true);
		return lock.locked ? 'opened' : 'unlocked';
	}
	door.setOpen(!door.open);
	return door.open ? 'opened' : 'closed';
}

const DOOR_LEAF_W = 0.86;
const DOOR_LEAF_T = 0.1;
const DOOR_LEAF_H = 2.12;

function createDoorMesh(flipped = false):THREE.Group {
	const g = new THREE.Group();
	const frameMat = toon(0x3a2416);
	const lintelMat = plankMat();
	const post = new THREE.BoxGeometry(0.12, 2.22, 0.12);
	const left = solidMesh(post, frameMat);
	left.position.set(0, 1, -0.47);
	const right = solidMesh(post, frameMat);
	right.position.set(0, 1, 0.47);
	const lintel = solidMesh(new THREE.BoxGeometry(0.12, 0.35, 1), lintelMat);
	lintel.position.set(0, 2.28, 0);
	g.add(left, right, lintel);

	const sign = flipped ? 1 : -1;
	const hinge = new THREE.Group();
	hinge.name = 'hinge';
	hinge.position.set(0, 0, DOOR_LEAF_W * 0.5 * sign);
	const leaf = solidMesh(leafUV(new THREE.BoxGeometry(DOOR_LEAF_T, DOOR_LEAF_H, DOOR_LEAF_W)), doorMat());
	leaf.position.set(DOOR_LEAF_T * 0.5 * sign, DOOR_LEAF_H * 0.5, DOOR_LEAF_W * 0.5);
	leaf.add(battens(DOOR_LEAF_W, -DOOR_LEAF_H * 0.5, DOOR_LEAF_H));
	hinge.add(leaf);
	g.add(hinge, doorOccluder(sign));
	return g;
}

/**
 * UVs across a part (Z) and up it (Y), seen side on, so its {@link doorMat} boards fit it whatever its outline: 0–1
 * over the leaf, or the middle `across` of that, which is one board, for a batten built upright.
 */
function leafUV(geo:THREE.BufferGeometry, across = 1):THREE.BufferGeometry {
	const pos = geo.getAttribute('position');
	const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
	const size = box.getSize(new THREE.Vector3());
	const uv = new Float32Array(pos.count * 2);
	for (let i = 0; i < pos.count; i++) {
		uv[i * 2] = 0.5 + ((pos.getZ(i) - box.min.z) / size.z - 0.5) * across;
		uv[i * 2 + 1] = (pos.getY(i) - box.min.y) / size.y;
	}
	geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
	return geo;
}

/** How thick a door's battens stand off its leaf, how tall its ledges and its brace are, and how many boards it has. */
const BATTEN = { thick: 0.03, ledge: 0.16, brace: 0.13, boards: 5 };

/**
 * The battens nailed across both faces of a leaf `width` wide, from `foot` up `height` in the leaf's own frame (Z
 * across with the hinge at −Z, Y up): two ledges, and a brace rising from the lower at the hinge to the upper, in the
 * door's wood, with an iron nail head where a ledge crosses each board.
 */
function battens(width:number, foot:number, height:number):THREE.Group {
	const len = width - 0.06;
	const [low, high] = [foot + height * 0.16, foot + height * 0.74];
	const rise = high - low - BATTEN.ledge;
	const run = len - 0.2;
	// Built upright as one board of the door's, then laid along the leaf.
	const ledge = leafUV(new THREE.BoxGeometry(BATTEN.thick, len, BATTEN.ledge), 0.12);
	const brace = leafUV(new THREE.BoxGeometry(BATTEN.thick - 0.006, Math.hypot(run, rise) + 0.1, BATTEN.brace), 0.12);
	const nail = new THREE.CylinderGeometry(0.013, 0.016, 0.012, 8);
	const wood:PosedPart[] = [];
	const iron:PosedPart[] = [];
	for (const side of [-1, 1]) {
		const face = side * DOOR_LEAF_T / 2;
		for (const y of [low, high]) {
			wood.push({ geo: ledge, x: face + side * BATTEN.thick / 2, y, rx: Math.PI / 2 });
			for (const i of range(BATTEN.boards)) {
				iron.push({ geo: nail, x: face + side * (BATTEN.thick + 0.004), y, z: -width / 2 + (i + 0.5) * width / BATTEN.boards, rz: Math.PI / 2 });
			}
		}
		// Thinner than the ledges, so its ends sink into them.
		wood.push({ geo: brace, x: face + side * (BATTEN.thick - 0.006) / 2, y: (low + high) / 2, rx: Math.atan2(run, rise) });
	}
	const g = new THREE.Group();
	g.add(solidMesh(mergeParts(wood), doorMat()), solidMesh(mergeParts(iron), toon(PALETTE.iron, { rim: 0.35 })));
	return g;
}

/** A sheet across a doorway that writes no color: it stops light, and casts the shadow of a shut door. */
function doorOccluder(sign:number):THREE.Mesh {
	const occH = DOOR_LEAF_H - 0.06;
	const occ = new THREE.Mesh(
		new THREE.PlaneGeometry(0.98, occH),
		toon(0x000000, { colorWrite: false, side: THREE.DoubleSide }),
	);
	occ.name = 'doorOccluder';
	occ.rotation.y = Math.PI / 2 * -sign;
	// Above the floor, so the sheet does not slice the threshold.
	occ.position.y = 0.06 + occH * 0.5;
	occ.castShadow = true;
	occ.receiveShadow = false;
	// Drawn after the world's other solids: it writes depth and no color, so anything behind it drawn later would be
	// hidden there, leaving a dark slab of the sky or the backdrop in the doorway.
	occ.renderOrder = 1;
	return occ;
}

/**
 * An arched doorway: half its opening's width, where its arch springs and its crown, how wide its ring of stones is and
 * how much thicker than the wall, how far the surround's opening is tucked in behind the ring, and how far the leaf
 * stands in from the ring all round.
 */
const ARCH = { half: 0.47, spring: 1.95, crown: 2.32, ring: 0.2, proud: 0.2, tucked: 0.03, clearance: 0.005 };

/** The curve of an arch over a doorway `half` wide either side of its middle, `out` past its opening, from one springing to the other. */
function archCurve(half:number, out:number):THREE.Vector2[] {
	// A segment of a circle through both springings and the crown.
	const rise = ARCH.crown - ARCH.spring;
	const r = (half * half + rise * rise) / (2 * rise);
	const cy = ARCH.crown - r;
	const reach = Math.asin(half / r);
	return range(13).map((i) => {
		const a = -reach + (i / 12) * reach * 2;
		return new THREE.Vector2(Math.sin(a) * (r + out), cy + Math.cos(a) * (r + out));
	});
}

/** A flat shape along Z (its outline's X) and up, `depth` thick across the wall (X), centered on it. */
function across(shape:THREE.Shape, depth:number):THREE.BufferGeometry {
	const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 12 });
	geo.translate(0, 0, -depth / 2);
	geo.rotateY(Math.PI / 2);
	return geo;
}

/**
 * A door under a stone arch, its leaf rounded to it: a stone surround from the floor to the wall's top with the
 * doorway cut through it, a ring of cut stones round the arch standing out of the wall on both faces, and a low step.
 */
function createArchedDoorMesh(flipped = false):THREE.Group {
	const g = new THREE.Group();
	const stone = toon(PALETTE.wall, { pattern: 'stone', patternScale: 0.18, patternInk: 0.5 });
	const ring = toon(0x8a8276, { pattern: 'stone', patternScale: 0.12, patternInk: 0.6 });
	const half = ARCH.half;
	const outline = (out:number, top:number):THREE.Shape => {
		const shape = new THREE.Shape();
		shape.moveTo(-0.5 - out, 0).lineTo(-0.5 - out, top).lineTo(0.5 + out, top).lineTo(0.5 + out, 0).lineTo(half + ARCH.tucked, 0);
		archCurve(half, ARCH.tucked).reverse().forEach((p) => shape.lineTo(p.x, p.y));
		shape.lineTo(-half - ARCH.tucked, 0).closePath();
		return shape;
	};
	// The surround's opening is cut a little wider than the ring's, inside it, so the doorway's sides are the ring's alone.
	g.add(solidMesh(across(outline(0, WALL_HEIGHT), 0.34), stone));
	// The ring: the arch's curve out `ring` past the opening, and down both jambs.
	const band = new THREE.Shape([new THREE.Vector2(-half - ARCH.ring, 0), ...archCurve(half, ARCH.ring), new THREE.Vector2(half + ARCH.ring, 0), new THREE.Vector2(half, 0), ...archCurve(half, 0).reverse(), new THREE.Vector2(-half, 0)]);
	const ringMesh = solidMesh(across(band, 0.34 + ARCH.proud), ring);
	ringMesh.name = 'archRing';
	g.add(ringMesh);
	g.add(solidMesh(bevelBox(1.5, 0.05, 1.3, 0.04), stone));
	const sign = flipped ? 1 : -1;
	const hinge = new THREE.Group();
	hinge.name = 'hinge';
	// The leaf: the opening's own curve, in from the ring by its clearance at the jambs and all round the arch.
	const leafHalf = half - ARCH.clearance;
	hinge.position.set(0, 0, leafHalf * sign);
	const leafShape = new THREE.Shape([new THREE.Vector2(-leafHalf, 0.08), ...archCurve(half, -ARCH.clearance), new THREE.Vector2(leafHalf, 0.08)]);
	const leaf = solidMesh(leafUV(across(leafShape, DOOR_LEAF_T)), doorMat());
	// Hung by the face it swings toward, so the open leaf stands in its doorway, not out of the ring's stones.
	leaf.position.set(-DOOR_LEAF_T * 0.5 * sign, 0, leafHalf);
	leaf.add(battens(leafHalf * 2, 0.08, ARCH.crown - ARCH.clearance - 0.08));
	hinge.add(leaf);
	g.add(hinge, doorOccluder(sign));
	return g;
}

/** How far a gate's leaves swing: each on its own pier, flat against the wall outside when open. */
const GATE_LEAF_W = 0.44;
const GATE_H = 2.1;
/** A gate pier's face, from the passage's middle: a little proud of the wall's end, never in its plane. */
const PIER_FACE = 0.5 - 0.03;
/** A gate pier: the wall runs into it, thinner and lower on every side. */
const PIER = { across: CELL_SIZE + 0.16, along: 0.5, height: WALL_HEIGHT + 0.3 };

/** One barred iron leaf of a gate, hung on a hinge at its own `z` edge: frame, bars, and spear tips along the top. */
function gateLeaf(hingeZ:number, sign:number):THREE.Group {
	const iron = toon(PALETTE.iron, { rim: 0.35 });
	const hinge = new THREE.Group();
	hinge.position.set(0, 0, hingeZ);
	const bar = 0.022;
	const z = (t:number):number => sign * t;
	const parts:PosedPart[] = [
		{ geo: new THREE.BoxGeometry(0.04, GATE_H, 0.04), y: GATE_H * 0.5, z: z(0.02) },
		{ geo: new THREE.BoxGeometry(0.04, GATE_H, 0.04), y: GATE_H * 0.5, z: z(GATE_LEAF_W - 0.02) },
		{ geo: new THREE.BoxGeometry(0.035, 0.05, GATE_LEAF_W), y: 0.12, z: z(GATE_LEAF_W * 0.5) },
		{ geo: new THREE.BoxGeometry(0.035, 0.05, GATE_LEAF_W), y: GATE_H - 0.32, z: z(GATE_LEAF_W * 0.5) },
		{ geo: new THREE.BoxGeometry(0.035, 0.05, GATE_LEAF_W), y: 1.0, z: z(GATE_LEAF_W * 0.5) },
	];
	for (let i = 1; i <= 3; i++) {
		const t = (GATE_LEAF_W * i) / 4;
		parts.push({ geo: new THREE.BoxGeometry(bar, GATE_H - 0.2, bar), y: (GATE_H - 0.2) * 0.5 + 0.1, z: z(t) });
		parts.push({ geo: new THREE.ConeGeometry(0.03, 0.12, 4), y: GATE_H - 0.04, z: z(t) });
	}
	hinge.add(solidMesh(mergeParts(parts), iron));
	return hinge;
}

/**
 * A gate in a town wall, its passage along X: two stone piers with caps, an iron arch between them with a finial
 * on top, and a pair of barred leaves (`hinge`, `hinge2`) that swing out to lie flat against the wall when open.
 */
function createGateMesh():THREE.Group {
	const g = new THREE.Group();
	const stone = toon(PALETTE.wall, { pattern: 'stone', patternScale: 0.18, patternInk: 0.5 });
	const iron = toon(PALETTE.iron, { rim: 0.35 });
	const z = PIER_FACE + PIER.along / 2;
	const piers:PosedPart[] = [-1, 1].flatMap((s) => [
		{ geo: new THREE.BoxGeometry(PIER.across, PIER.height, PIER.along), y: PIER.height / 2, z: s * z },
		{ geo: bevelBox(PIER.across + 0.14, 0.16, PIER.along + 0.14, 0.03), y: PIER.height + 0.08, z: s * z },
	]);
	g.add(solidMesh(mergeParts(piers), stone));
	// The arch: a half ring over the opening, between the pier caps, with a lantern hook at its crown.
	const arch = range(9).map((i) => {
		const a = (i / 8) * Math.PI;
		return { x: 0, y: 2.3 + Math.sin(a) * 0.5, z: -Math.cos(a) * 0.52 };
	});
	const ironwork = new THREE.Mesh(mergeParts([
		{ geo: tube(arch, 0.03, 6) },
		{ geo: tube([{ x: 0, y: 2.8, z: 0 }, { x: 0, y: 3.02, z: 0 }], 0.02, 5) },
		{ geo: new THREE.ConeGeometry(0.05, 0.14, 4), y: 3.08 },
	]), iron);
	ironwork.castShadow = true;
	g.add(ironwork);
	// Hung half a stile in front of each pier, so an open leaf lies on its face, not in it.
	const left = gateLeaf(-(PIER_FACE - 0.02), 1);
	left.name = 'hinge';
	g.add(left);
	const right = gateLeaf(PIER_FACE - 0.02, -1);
	right.name = 'hinge2';
	g.add(right);
	return g;
}

/**
 * A solid for each of `gate`'s piers. The wall it stands in stops bodies only at its middle board, and a pier stands
 * out from that board on either side.
 */
function addPierColliders(gate:GameObject):void {
	const cos = Math.abs(Math.cos(gate.transform.yaw));
	const sin = Math.abs(Math.sin(gate.transform.yaw));
	for (const s of [-1, 1]) {
		const pier = new GameObject();
		pier.parent = gate;
		pier.transform.localPosition = { x: 0, y: 0, z: s * (PIER_FACE + PIER.along / 2) };
		// Widened to stay axis-aligned as the gate is turned.
		pier.addComponent(BoxCollider, { size: { x: PIER.across * cos + PIER.along * sin, y: PIER.height, z: PIER.across * sin + PIER.along * cos } });
	}
}

/** Doors in walls, and gates (`gate`: stone piers and iron leaves) in town walls. Both open and shut as a `Door`. */
export const door:Thing = {
	defs: ['door', 'door_flipped', 'gate'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const axis = ent.axis ?? 'x';
		const go = thingAt(chunk, ent, `${ent.def}_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Door');
		const panel = new GameObject();
		panel.addComponent(BoxCollider);
		const door = go.addComponent(Door, { axis, open: !!ent.open, panel, flipped: ent.def.includes('flipped') });
		// Its open leaf lies to its left: a legend's `yaw` turns it around, to open the other way.
		go.transform.yaw = ent.yaw ?? (axis === 'x' ? 0 : Math.PI / 2);
		panel.parent = go;
		if (ent.def === 'gate') {
			addPierColliders(go);
		}
		go.addComponent(Lock, { keyID: ent.keyID ?? 'brass', locked: ent.locked ?? true, lockedFrom: ent.lockedFrom ?? 'both' });
		go.addComponent(DemoMeshRenderer, { meshID: ent.arch ? `${ent.def}_arch` : ent.def });
		world.add(go);
		door.syncCollision();
	}),
	meshes: {
		door: sharedMesh(() => createDoorMesh(false)),
		door_flipped: sharedMesh(() => createDoorMesh(true)),
		door_arch: sharedMesh(() => createArchedDoorMesh(false)),
		door_flipped_arch: sharedMesh(() => createArchedDoorMesh(true)),
		gate: sharedMesh(createGateMesh),
	},
};
