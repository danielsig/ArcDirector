import * as THREE from 'three';
import { patchShader } from './shader.js';

/** A region of a picture, as shares of its width and height from its top left. */
export interface PictureRegion {
	x:number;
	y:number;
	width:number;
	height:number;
}

/** A picture a Wang atlas is cut from. */
export type WangSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

/** Tiles across and down a Wang atlas: 16, one for each way its four edges can each take one of two colors. */
const ATLAS_TILES = 4;
/** How sharply a tile's quarters meet along its diagonals: higher is a narrower blend. */
const DIAGONAL_SHARPNESS = 6;

const WHOLE:PictureRegion = { x: 0, y: 0, width: 1, height: 1 };

/**
 * A Wang atlas cut from `picture`, so no new art is needed: 16 tiles of `tile` pixels in a 4 × 4 grid, row by row from
 * the top left, tile `i` having on its north edge color `i & 1`, east `(i >> 1) & 1`, south `(i >> 2) & 1` and west
 * `(i >> 3) & 1`. Each edge color is a diamond of the picture centered on the edge, cut from its own spot in `region`
 * (north and south edges from two spots, east and west from two more); a tile is the quarter diamonds of its four edges,
 * blended along its diagonals. Two tiles that share an edge color show the same diamond across it, so tiles whose edges
 * match join with no seam, and the picture need not repeat. `tile` is at most the region's height and a quarter of its
 * width (that most when unset). Draw it with {@link useWangTiles}.
 */
export function wangAtlas(picture:WangSource, region:PictureRegion = WHOLE, tile?:number):THREE.CanvasTexture {
	const { width, height } = picture;
	const from = { x: region.x * width, y: region.y * height, width: region.width * width, height: region.height * height };
	const size = Math.floor(tile ?? Math.min(from.height, from.width / ATLAS_TILES));
	const pixels = pixelsOf(picture);
	// Diamond middles: north and south edges' two colors, then east and west's.
	const spots = Array.from({ length: 4 }, (unused, k) => ({ x: Math.round(from.x + (k + 0.5) * from.width / 4), y: Math.round(from.y + from.height / 2) }));
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = size * ATLAS_TILES;
	const ctx = canvas.getContext('2d')!;
	const out = ctx.createImageData(canvas.width, canvas.height);
	const half = size / 2;
	const weights = [0, 0, 0, 0];
	for (let i = 0; i < ATLAS_TILES * ATLAS_TILES; i++) {
		const colors = [i & 1, (i >> 1) & 1, (i >> 2) & 1, (i >> 3) & 1];
		// North, east, south, west: the diamond each samples, and where the edge's middle is in the tile.
		const edges = [
			{ spot: spots[colors[0]!]!, mx: half, my: 0 },
			{ spot: spots[2 + colors[1]!]!, mx: size, my: half },
			{ spot: spots[colors[2]!]!, mx: half, my: size },
			{ spot: spots[2 + colors[3]!]!, mx: 0, my: half },
		];
		const ox = (i % ATLAS_TILES) * size;
		const oy = Math.floor(i / ATLAS_TILES) * size;
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				const u = (x + 0.5) / size;
				const v = (y + 0.5) / size;
				const near = [v, 1 - u, 1 - v, u];
				let sum = 0;
				for (let e = 0; e < 4; e++) {
					weights[e] = 1 / Math.max(near[e]!, 1e-4) ** DIAGONAL_SHARPNESS;
					sum += weights[e]!;
				}
				const at = ((oy + y) * canvas.width + ox + x) * 4;
				for (let c = 0; c < 4; c++) {
					let value = 0;
					for (let e = 0; e < 4; e++) {
						const { spot, mx, my } = edges[e]!;
						value += pixels.at(spot.x + x - mx, spot.y + y - my, c) * weights[e]! / sum;
					}
					out.data[at + c] = value;
				}
			}
		}
	}
	ctx.putImageData(out, 0, 0);
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.anisotropy = 4;
	return texture;
}

/** `picture`'s pixels, read with its sides repeating and its top and bottom held. */
function pixelsOf(picture:WangSource):{ at:(x:number, y:number, channel:number)=>number } {
	const { width, height } = picture;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d')!;
	ctx.drawImage(picture, 0, 0);
	const data = ctx.getImageData(0, 0, width, height).data;
	return {
		at: (x, y, channel) => {
			const px = ((x % width) + width) % width;
			const py = Math.min(height - 1, Math.max(0, y));
			return data[(py * width + px) * 4 + channel]!;
		},
	};
}

/** Picks and samples a Wang tile per cell of `p` (in tiles): each edge's color by a hash of where it is, so neighbors agree. */
const WANG_GLSL = `
float wangEdge(vec2 at, float salt) {
	return step(0.5, fract(sin(dot(at, vec2(127.1, 311.7)) + salt) * 43758.5453));
}

vec4 wangTexture(sampler2D atlas, vec2 p) {
	vec2 cell = floor(p);
	vec2 f = p - cell;
	float i = wangEdge(cell, 0.0) + 2.0 * wangEdge(cell + vec2(1.0, 0.0), 5.31) + 4.0 * wangEdge(cell + vec2(0.0, 1.0), 0.0) + 8.0 * wangEdge(cell, 5.31);
	vec2 tile = vec2(mod(i, ${ATLAS_TILES}.0), floor(i / ${ATLAS_TILES}.0));
	// Half a texel in from the tile's border, so filtering never reads the next tile over.
	float inset = 0.5 * ${ATLAS_TILES}.0 / float(textureSize(atlas, 0).x);
	vec2 q = clamp(f, inset, 1.0 - inset);
	vec2 uv = vec2(tile.x + q.x, ${ATLAS_TILES}.0 - tile.y - q.y) / ${ATLAS_TILES}.0;
	// The cell's own slope, so the mip level does not jump at tile borders.
	vec2 dx = dFdx(p) / ${ATLAS_TILES}.0;
	vec2 dy = dFdy(p) / ${ATLAS_TILES}.0;
	return textureGrad(atlas, uv, vec2(dx.x, -dx.y), vec2(dy.x, -dy.y));
}
`;

/**
 * Draws `material`'s map, a {@link wangAtlas}, as Wang tiles: `tilesPerUV` tiles to one unit of the mesh's UVs, each
 * picked by where it is so its edges meet its neighbors', and so no row or grid of a repeating picture shows.
 */
export function useWangTiles(material:THREE.Material, tilesPerUV:number):void {
	patchShader(material, `wang:${tilesPerUV}`, (shader) => {
		shader.fragmentShader = `${WANG_GLSL}\n${shader.fragmentShader}`.replace(
			'#include <map_fragment>',
			`diffuseColor *= wangTexture(map, vMapUv * ${tilesPerUV.toFixed(4)});`,
		);
	});
}
