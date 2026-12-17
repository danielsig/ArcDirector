import * as THREE from 'three';
import { boundsOf, ChunkBound, Component, GameObject, mergeParts, register, solidMesh, tube, type Bounds, type Cover, type PosedPart } from '@arc-director/kindling';
import { range } from 'arc-director/utils';
import { BoxCollider, Named } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { PALETTE, plankMat, toon } from '../../render/toon';
import { CELL_SIZE } from '../../world/constants';
import { sharedMesh, type Sense, type Thing } from '../thing';

/**
 * A humped bridge of stone with a timber deck and railings, over the cells its glyph covers and a ramp onto either
 * bank. Feet rest on its deck through a terrain cover that follows the hump, so bodies and routes cross it as they
 * cross any ground; each railing is solid.
 */

/** Its shape, in meters: how far it runs onto each bank, how high its deck humps, how far apart its railings stand, how tall they are, and the arch's clear span. */
const ARCH_BRIDGE = { ramp: 2, hump: 1.5, rails: 2.5, rail: 1.05, span: 7 } as const;

/** Railing posts along each side, end to end. */
const POSTS = 11;

/** A bridge's length along its axis, from bank to bank, and its width across. */
type Span = { length:number; width:number };

/** How high its deck stands `t` along it from its middle, over the ground at its ends. */
function deckY({ length }:Span, t:number):number {
	return ARCH_BRIDGE.hump * Math.cos((Math.PI * t) / length) ** 2;
}

/** A landmark everyone sees from anywhere: the deck feet rest on, along its X (its object turned to its axis). */
export class ArchBridge extends Component {
	public length = 0;
	public width = 0;
	/** Where feet rest on it, world XZ. */
	public bounds:Bounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
	private _cover:Cover | undefined;

	/** Its deck is ground from its first moment in a world, and stays so while its chunk is parked, as the river under it does. */
	public override awake():void {
		const terrain = this.gameObject.world?.terrain;
		if (!terrain) {
			return;
		}
		const { x, z } = this.gameObject.transform.position;
		const yaw = this.gameObject.transform.yaw;
		const along = { x: Math.cos(yaw), z: -Math.sin(yaw) };
		const ground = (t:number):number => terrain.sample(x + along.x * t, z + along.z * t)?.worldY ?? 0;
		// Off the bridge's ends, the banks it lands on.
		const [from, to] = [ground(-this.length / 2 - 0.5), ground(this.length / 2 + 0.5)];
		this._cover = {
			bounds: this.bounds,
			sample: (px, pz) => {
				const t = (px - x) * along.x + (pz - z) * along.z;
				return from + ((to - from) * (t + this.length / 2)) / this.length + deckY(this, t);
			},
		};
		terrain.addCover(this._cover);
	}

	public override onDestroy():void {
		if (this._cover) {
			this.gameObject.world?.terrain.removeCover(this._cover);
		}
	}

	public sense():Sense {
		return {
			tags: ['bridge', 'landmark'],
			movable: false,
			always: true,
			examine: (name) => `${name} is a stone bridge over the river, humped, with a timber deck and railings.`,
		};
	}
}

/**
 * The bridge's mesh, `length` along X and `width` across, its middle at the origin on the banks' ground: a stone body
 * with an arch through it, a ring of cut stones and a keystone on each face, a deck of planks across, an edge beam
 * along each side, and a railing of posts, a top and a middle rail and crossed braces.
 */
function createArchBridgeMesh(span:Span):THREE.Group {
	const { length, width } = span;
	const g = new THREE.Group();
	const stone = toon(0x9a917f, { pattern: 'stone', patternScale: 0.22, patternInk: 0.5 });
	const ringStone = toon(0x6f685a, { pattern: 'stone', patternScale: 0.14, patternInk: 0.6 });
	const timber = toon(PALETTE.timber);
	const half = length / 2;
	const [a, springY, crown] = [ARCH_BRIDGE.span / 2, -0.45, ARCH_BRIDGE.hump - 0.42];
	// The arch's underside, a half ellipse from one springing to the other, `out` out from it.
	const arch = (out:number):THREE.Vector2[] => range(17).map((i) => {
		const angle = Math.PI - (i / 16) * Math.PI;
		return new THREE.Vector2(Math.cos(angle) * (a + out), springY + Math.sin(angle) * (crown - springY + out));
	});
	const deck = range(29).map((i) => -half + (i / 28) * length);
	// The body: under the deck from end to end, down into the banks, the arch cut through it.
	const body = new THREE.Shape([
		...deck.map((t) => new THREE.Vector2(t, deckY(span, t) - 0.1)),
		new THREE.Vector2(half, -0.6),
		new THREE.Vector2(a, -0.6),
		...arch(0).reverse(),
		new THREE.Vector2(-a, -0.6),
		new THREE.Vector2(-half, -0.6),
	]);
	const across = (shape:THREE.Shape, depth:number):THREE.BufferGeometry => new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 8 }).translate(0, 0, -depth / 2);
	g.add(solidMesh(across(body, width - 0.1), stone));
	const ring = new THREE.Shape([...arch(0.3), ...arch(0).reverse()]);
	g.add(solidMesh(across(ring, width + 0.06), ringStone));
	g.add(solidMesh(mergeParts([-1, 1].map((side) => ({ geo: new THREE.BoxGeometry(0.44, 0.42, 0.12), y: crown + 0.18, z: side * (width / 2 + 0.03) }))), ringStone));
	// The deck: planks across, each tilted with the hump.
	const slope = (t:number):number => Math.atan2(deckY(span, t + 0.05) - deckY(span, t - 0.05), 0.1);
	const planks = range(Math.round(length / 0.25)).map((i) => -half + (i + 0.5) * 0.25);
	g.add(solidMesh(mergeParts(planks.map((t, i) => ({ geo: new THREE.BoxGeometry(0.23, 0.06, width - 0.3 + (i % 3) * 0.04), x: t, y: deckY(span, t) - 0.03, rz: slope(t) }))), plankMat(PALETTE.woodLight)));
	// Each side: the edge beam, the posts, the rails along their tops and middles, and a cross of braces between each pair.
	const posts = range(POSTS).map((k) => -half + (k * length) / (POSTS - 1));
	const timberParts:PosedPart[] = [];
	for (const side of [-1, 1]) {
		const z = (side * ARCH_BRIDGE.rails) / 2;
		const along = (ts:number[], up:number, r:number, at = z):PosedPart => ({ geo: tube(ts.map((t) => ({ x: t, y: deckY(span, t) + up, z: at })), r, 5) });
		timberParts.push(along(deck, -0.08, 0.09, side * (width / 2 - 0.12)), along(posts, ARCH_BRIDGE.rail, 0.055), along(posts, ARCH_BRIDGE.rail * 0.5, 0.04));
		posts.forEach((t, k) => {
			timberParts.push({ geo: new THREE.BoxGeometry(0.13, ARCH_BRIDGE.rail + 0.1, 0.13), x: t, y: deckY(span, t) + (ARCH_BRIDGE.rail + 0.1) / 2 - 0.05, z });
			const next = posts[k + 1];
			if (next !== undefined) {
				const [lo, hi] = [0.08, ARCH_BRIDGE.rail * 0.5];
				timberParts.push(
					{ geo: tube([{ x: t, y: deckY(span, t) + hi, z }, { x: next, y: deckY(span, next) + lo, z }], 0.025, 4) },
					{ geo: tube([{ x: t, y: deckY(span, t) + lo, z }, { x: next, y: deckY(span, next) + hi, z }], 0.025, 4) },
				);
			}
		});
	}
	g.add(solidMesh(mergeParts(timberParts), timber));
	return g;
}

/** The size its mesh is registered under. */
const meshID = ({ length, width }:Span):string => `arch_bridge:${length}x${width}`;

/** Each chunk's humped bridge: all its glyph's cells are one span, with a ramp onto the bank at each end of it, along its longer side. */
export const archBridge:Thing = {
	defs: ['arch_bridge'],
	spawn: (world, chunk, ents) => {
		if (ents.length === 0) {
			return;
		}
		const cells = ents.map((ent) => chunk.worldCellCenter(ent.localX, ent.localZ));
		const box = boundsOf(cells, CELL_SIZE / 2);
		const alongX = box.maxX - box.minX >= box.maxZ - box.minZ;
		const span:Span = alongX
			? { length: box.maxX - box.minX + ARCH_BRIDGE.ramp * 2, width: box.maxZ - box.minZ }
			: { length: box.maxZ - box.minZ + ARCH_BRIDGE.ramp * 2, width: box.maxX - box.minX };
		const bounds = alongX ? { ...box, minX: box.minX - ARCH_BRIDGE.ramp, maxX: box.maxX + ARCH_BRIDGE.ramp } : { ...box, minZ: box.minZ - ARCH_BRIDGE.ramp, maxZ: box.maxZ + ARCH_BRIDGE.ramp };
		const go = new GameObject(ents[0]!.name ?? `ArchBridge_${chunk.id}`, 'Bridge');
		go.transform.localPosition = { x: (box.minX + box.maxX) / 2, y: 0, z: (box.minZ + box.maxZ) / 2 };
		go.transform.yaw = alongX ? 0 : Math.PI / 2;
		const id = meshID(span);
		register(id, sharedMesh(() => createArchBridgeMesh(span)));
		go.addComponent(DemoMeshRenderer, { meshID: id });
		go.addComponent(ArchBridge, { ...span, bounds });
		go.addComponent(Named, { id: go.id });
		go.addComponent(ChunkBound, { chunkID: chunk.id });
		// Each railing solid, a length at a time, as tall as it stands over the deck there.
		const pieces = Math.ceil(span.length / 2);
		for (const side of [-1, 1]) {
			range(pieces).forEach((i) => {
				const t = -span.length / 2 + ((i + 0.5) * span.length) / pieces;
				const rail = new GameObject(`${go.id} railing`, 'Railing');
				rail.parent = go;
				const tall = deckY(span, t) + ARCH_BRIDGE.rail;
				rail.transform.localPosition = { x: t, y: tall / 2, z: (side * ARCH_BRIDGE.rails) / 2 };
				// A collider stands square to the world, not to its object: its long side runs the way the bridge does.
				const [lengthwise, across] = [span.length / pieces, 0.12];
				rail.addComponent(BoxCollider, { size: alongX ? { x: lengthwise, y: tall, z: across } : { x: across, y: tall, z: lengthwise } });
			});
		}
		world.add(go);
	},
};
