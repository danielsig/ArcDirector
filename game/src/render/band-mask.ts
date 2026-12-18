import * as THREE from 'three';
import { create } from '@arc-director/kindling';

/** How finely a mask reads the texture: cells across and down. */
const CELLS = 1024;
/** How far past its faces' edges a band reaches, in cells: over the seams an atlas leaves between its pieces. */
const SEAM = 3;

const masks = new Map<string, (u:number, v:number)=>number>();

/**
 * A recolor mask ({@link RecolorRule}`.mask`) of the spots of `meshID`'s texture that its faces between `band`'s two
 * heights wear: shares of the model's height in its rest pose, feet 0 and top 1, by each face's middle. A garment's
 * pieces lie all over a texture, among others of its colors (a skirt beside the skin and hair), but on the body they
 * are one band. One mask per model and band, so characters dyed alike share their texture. Read once the model is
 * registered; before that, and for a model with no texture coordinates, it masks everything out.
 */
export function bandMask(meshID:string, band:readonly [number, number]):(u:number, v:number)=>number {
	const key = `${meshID}:${band.join(',')}`;
	let mask = masks.get(key);
	if (!mask) {
		let cells:Uint8Array | undefined;
		mask = (u, v) => {
			cells ??= bandCells(meshID, band);
			if (!cells) {
				return 0;
			}
			const x = Math.min(CELLS - 1, Math.max(0, Math.floor(u * CELLS)));
			const y = Math.min(CELLS - 1, Math.max(0, Math.floor(v * CELLS)));
			return cells[y * CELLS + x]!;
		};
		masks.set(key, mask);
	}
	return mask;
}

/** The mask's cells (1 in the band), or `undefined` while `meshID` is not registered. */
function bandCells(meshID:string, [low, high]:readonly [number, number]):Uint8Array | undefined {
	const model = create(meshID);
	if (!model) {
		return undefined;
	}
	const meshes:THREE.Mesh[] = [];
	model.traverse((o) => {
		if (o instanceof THREE.Mesh && o.geometry.getAttribute('uv')) {
			meshes.push(o);
		}
	});
	const bounds = new THREE.Box3();
	for (const mesh of meshes) {
		mesh.geometry.computeBoundingBox();
		bounds.union(mesh.geometry.boundingBox!);
	}
	const span = bounds.max.y - bounds.min.y || 1;
	// A cell any face in the band covers is in; one only the band's seam reaches stays out if a face outside it covers it.
	const inside = new Uint8Array(CELLS * CELLS);
	const seam = new Uint8Array(CELLS * CELLS);
	const outside = new Uint8Array(CELLS * CELLS);
	for (const mesh of meshes) {
		const position = mesh.geometry.getAttribute('position');
		const uv = mesh.geometry.getAttribute('uv');
		const index = mesh.geometry.getIndex();
		const count = index ? index.count : position.count;
		for (let i = 0; i < count; i += 3) {
			const [a, b, c] = [i, i + 1, i + 2].map((k) => (index ? index.getX(k) : k)) as [number, number, number];
			const height = ((position.getY(a) + position.getY(b) + position.getY(c)) / 3 - bounds.min.y) / span;
			const inBand = height >= low && height <= high;
			const corners = [a, b, c].map((k) => [uv.getX(k) * CELLS, uv.getY(k) * CELLS] as const);
			fillFace(corners, inBand ? SEAM : 0, (cell, isOnFace) => {
				if (inBand) {
					seam[cell] = 1;
				}
				if (isOnFace) {
					(inBand ? inside : outside)[cell] = 1;
				}
			});
		}
	}
	for (let cell = 0; cell < inside.length; cell++) {
		inside[cell] = inside[cell] || (seam[cell] && !outside[cell]) ? 1 : 0;
	}
	return inside;
}

/** Calls `paint` for each cell within `reach` cells of the face with `corners`, and whether the cell is on the face itself. */
function fillFace(corners:(readonly [number, number])[], reach:number, paint:(cell:number, isOnFace:boolean)=>void):void {
	const [p, q, r] = corners as [readonly [number, number], readonly [number, number], readonly [number, number]];
	const area = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]);
	if (Math.abs(area) < 1e-9) {
		return;
	}
	const edges = [[p, q], [q, r], [r, p]].map(([from, to]) => ({ from: from!, to: to!, length: Math.hypot(to![0] - from![0], to![1] - from![1]) || 1 }));
	const xs = corners.map((corner) => corner[0]);
	const ys = corners.map((corner) => corner[1]);
	const x0 = Math.max(0, Math.floor(Math.min(...xs) - reach));
	const x1 = Math.min(CELLS - 1, Math.ceil(Math.max(...xs) + reach));
	const y0 = Math.max(0, Math.floor(Math.min(...ys) - reach));
	const y1 = Math.min(CELLS - 1, Math.ceil(Math.max(...ys) + reach));
	for (let y = y0; y <= y1; y++) {
		for (let x = x0; x <= x1; x++) {
			// How far inside the face the cell's middle lies: the least of its distances in from each edge.
			let depth = Infinity;
			for (const { from, to, length } of edges) {
				const cross = (to[0] - from[0]) * (y + 0.5 - from[1]) - (to[1] - from[1]) * (x + 0.5 - from[0]);
				depth = Math.min(depth, Math.sign(area) * cross / length);
			}
			if (depth >= -reach) {
				paint(y * CELLS + x, depth >= 0);
			}
		}
	}
}
