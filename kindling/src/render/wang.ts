import * as THREE from 'three';
import { hash } from '../core/math.js';
import { patchShader } from './shader.js';

/** A picture a Wang atlas is cut from or strews. */
export type WangSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

/** One color a Wang tile's edge can take: a ground, and the small things lying on it. */
export interface WangColor {
	/** The ground's picture. A diamond of it, centered on the edge's middle, shows on both sides of the edge. */
	ground:WangSource;
	/** The pixel of {@link ground} at the edge's middle. */
	x:number;
	y:number;
	/** Small pictures strewn whole over the ground, at their own size (pebbles, leaves), with clear backgrounds. */
	strewn:readonly WangSource[];
	/** Share of the ground the strewn pictures cover, from 0 to 1. */
	cover:number;
}

/**
 * The colors a Wang atlas's edges can take: as many for its east and west edges as for its north and south. They come
 * in `kinds` of the same number of colors each, in order (all of one kind, then all of the next); each kind lies in
 * patches over the ground, and its colors vary within them.
 */
export interface WangColors {
	northSouth:readonly WangColor[];
	eastWest:readonly WangColor[];
	kinds:number;
}

/** A Wang atlas: its texture, the colors each edge can take, and the kinds they come in. */
export interface WangAtlas {
	texture:THREE.CanvasTexture;
	colors:number;
	kinds:number;
}

/** How sharply a tile's four quarters meet along its diagonals: higher is a narrower blend. */
const DIAGONAL_SHARPNESS = 6;
/** Share of a tile's {@link WangColor.cover} its edge's own strewn pictures lie on, across the edge. */
const EDGE_COVER = 0.25;
/** Places tried for each strewn picture inside a tile before it is left out. */
const PLACE_TRIES = 24;
/** Ground pixels between a picture strewn along an edge and the next edge over, so it never touches a tile it is not in. */
const EDGE_MARGIN = 1;

/** A strewn picture placed in a tile: its middle in the tile's pixels, and how far it reaches from it. */
interface Strewn {
	image:WangSource;
	x:number;
	y:number;
	reach:number;
}

/**
 * A Wang atlas built from `colors`: a tile `tile` pixels across (an even number) for every way its four edges can take
 * them, row by row from the top left, tile `i` of `n` colors having on its north edge color `i % n`, east
 * `⌊i / n⌋ % n`, south `⌊i / n²⌋ % n` and west `⌊i / n³⌋`. A tile's ground is the diamonds of its four edges' grounds,
 * blended along its diagonals; over it lie the strewn pictures of each edge, laid across the edge so both tiles that
 * share it show them alike, and its own, laid whole inside it, more of them toward its edges that cover more. So tiles
 * whose edges match join with no seam, and no two tiles look alike inside. `seed` picks where the strewn pictures lie.
 * Draw it with {@link useWangTiles}.
 */
export function wangAtlas(colors:WangColors, tile:number, seed = 1):WangAtlas {
	const count = colors.northSouth.length;
	if (colors.eastWest.length !== count || count % colors.kinds !== 0 || tile % 2 !== 0) {
		throw new Error('a Wang atlas needs as many east-west colors as north-south, a whole number of each kind, and an even tile');
	}
	let draws = 0;
	const random = ():number => hash(draws++, seed, 3.7);
	const along = {
		northSouth: colors.northSouth.map((color) => strewAlong(color, tile, random)),
		eastWest: colors.eastWest.map((color) => strewAlong(color, tile, random)),
	};
	const across = count * count;
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = tile * across;
	const ctx = canvas.getContext('2d')!;
	drawGrounds(ctx, colors, tile);
	const half = tile / 2;
	for (let i = 0; i < across * across; i++) {
		const sides = [i % count, Math.floor(i / count) % count, Math.floor(i / across) % count, Math.floor(i / (across * count))];
		const [north, east, south, west] = [colors.northSouth[sides[0]!]!, colors.eastWest[sides[1]!]!, colors.northSouth[sides[2]!]!, colors.eastWest[sides[3]!]!];
		// The edges' strewn pictures, each at its edge's middle: north, east, south, west.
		const placed:Strewn[] = [
			...along.northSouth[sides[0]!]!.map((s) => ({ ...s, x: half + s.x, y: s.y })),
			...along.eastWest[sides[1]!]!.map((s) => ({ ...s, x: tile + s.y, y: half + s.x })),
			...along.northSouth[sides[2]!]!.map((s) => ({ ...s, x: half + s.x, y: tile + s.y })),
			...along.eastWest[sides[3]!]!.map((s) => ({ ...s, x: s.y, y: half + s.x })),
		];
		strewInside(placed, [north, east, south, west], tile, random);
		const ox = (i % across) * tile;
		const oy = Math.floor(i / across) * tile;
		ctx.save();
		ctx.beginPath();
		ctx.rect(ox, oy, tile, tile);
		ctx.clip();
		for (const s of placed) {
			ctx.drawImage(s.image, ox + s.x - Math.floor(s.image.width / 2), oy + s.y - Math.floor(s.image.height / 2));
		}
		ctx.restore();
	}
	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	texture.anisotropy = 4;
	return { texture, colors: count, kinds: colors.kinds };
}

/** Every tile's ground into `ctx`: the diamonds of its four edges' grounds, blended along its diagonals. */
function drawGrounds(ctx:CanvasRenderingContext2D, colors:WangColors, tile:number):void {
	const count = colors.northSouth.length;
	const across = count * count;
	const out = ctx.createImageData(tile * across, tile * across);
	const pictures = new Map<WangSource, PictureData>();
	const read = (color:WangColor):PictureData => getOrRead(pictures, color.ground);
	const weights = quarterWeights(tile);
	const half = tile / 2;
	for (let i = 0; i < across * across; i++) {
		const sides = [colors.northSouth[i % count]!, colors.eastWest[Math.floor(i / count) % count]!, colors.northSouth[Math.floor(i / across) % count]!, colors.eastWest[Math.floor(i / (across * count))]!];
		// North, east, south, west: the ground each samples, and where its edge's middle is in the tile.
		const parts = [
			{ color: sides[0]!, mx: half, my: 0 },
			{ color: sides[1]!, mx: tile, my: half },
			{ color: sides[2]!, mx: half, my: tile },
			{ color: sides[3]!, mx: 0, my: half },
		].map((p) => ({ ...p, picture: read(p.color) }));
		const ox = (i % across) * tile;
		const oy = Math.floor(i / across) * tile;
		for (let y = 0; y < tile; y++) {
			for (let x = 0; x < tile; x++) {
				const w = (y * tile + x) * 4;
				const at = ((oy + y) * out.width + ox + x) * 4;
				let r = 0;
				let g = 0;
				let b = 0;
				for (let p = 0; p < 4; p++) {
					const { color, mx, my, picture } = parts[p]!;
					const src = picture.indexOf(color.x + x - mx, color.y + y - my);
					r += picture.data[src]! * weights[w + p]!;
					g += picture.data[src + 1]! * weights[w + p]!;
					b += picture.data[src + 2]! * weights[w + p]!;
				}
				out.data[at] = r;
				out.data[at + 1] = g;
				out.data[at + 2] = b;
				out.data[at + 3] = 255;
			}
		}
	}
	ctx.putImageData(out, 0, 0);
}

/**
 * How much each edge's ground shows at each pixel of a tile `tile` pixels across, four per pixel row by row (north,
 * east, south, west), summing to one: an edge owns the pixels on it outright, and the quarters meet along the diagonals.
 */
function quarterWeights(tile:number):Float32Array {
	const weights = new Float32Array(tile * tile * 4);
	for (let y = 0; y < tile; y++) {
		for (let x = 0; x < tile; x++) {
			const u = (x + 0.5) / tile;
			const v = (y + 0.5) / tile;
			const near = [v, 1 - u, 1 - v, u];
			const at = (y * tile + x) * 4;
			let sum = 0;
			for (let p = 0; p < 4; p++) {
				weights[at + p] = 1 / Math.max(near[p]!, 1e-4) ** DIAGONAL_SHARPNESS;
				sum += weights[at + p]!;
			}
			for (let p = 0; p < 4; p++) {
				weights[at + p] = weights[at + p]! / sum;
			}
		}
	}
	return weights;
}

/**
 * Strewn pictures of `color` laid across its edge, `x` along it and `y` across it from its middle: each lies within the
 * edge's diamond and between the two edges beside it, so it shows only in the two tiles that share the edge, alike.
 */
function strewAlong(color:WangColor, tile:number, random:()=>number):Strewn[] {
	const half = tile / 2;
	const placed:Strewn[] = [];
	for (const image of strewnBag(color.strewn, color.cover * EDGE_COVER * tile * tile, random)) {
		const reach = reachOf(image);
		const x = Math.round((random() * 2 - 1) * (half - reach - EDGE_MARGIN));
		const y = Math.round((random() * 2 - 1) * reach * 0.8);
		if (Math.abs(x) + Math.abs(y) <= half - reach && !overlaps(placed, x, y, reach)) {
			placed.push({ image, x, y, reach });
		}
	}
	return placed;
}

/**
 * Strews a tile's own pictures whole inside it, around those already `placed` across its edges: as many as its edges
 * cover on average, drawn from their pictures, and more of them toward its edges that cover more.
 */
function strewInside(placed:Strewn[], edges:readonly WangColor[], tile:number, random:()=>number):void {
	const covers = edges.map((edge) => edge.cover);
	const most = Math.max(...covers);
	const strewing = edges.filter((edge) => edge.cover > 0 && edge.strewn.length > 0);
	if (strewing.length === 0) {
		return;
	}
	const covered = placed.reduce((sum, s) => sum + areaOf(s.image), 0) / 2;
	const wanted = (covers[0]! + covers[1]! + covers[2]! + covers[3]!) / 4 * tile * tile - covered;
	const bag:WangSource[] = [];
	for (let area = 0; area < wanted;) {
		const { strewn } = strewing[Math.floor(random() * strewing.length)]!;
		const image = strewn[Math.floor(random() * strewn.length)]!;
		bag.push(image);
		area += areaOf(image);
	}
	// The largest first, while there is room for them.
	bag.sort((a, b) => areaOf(b) - areaOf(a));
	for (const image of bag) {
		const reach = reachOf(image);
		for (let t = 0; t < PLACE_TRIES; t++) {
			const x = Math.round(reach + EDGE_MARGIN + random() * (tile - 2 * (reach + EDGE_MARGIN)));
			const y = Math.round(reach + EDGE_MARGIN + random() * (tile - 2 * (reach + EDGE_MARGIN)));
			const u = x / tile;
			const v = y / tile;
			const cover = (covers[0]! * (1 - v) + covers[2]! * v + covers[3]! * (1 - u) + covers[1]! * u) / 2;
			if (random() * most <= cover && !overlaps(placed, x, y, reach)) {
				placed.push({ image, x, y, reach });
				break;
			}
		}
	}
}

/** Pictures drawn at random from `strewn` until they would cover `area` pixels. */
function strewnBag(strewn:readonly WangSource[], area:number, random:()=>number):WangSource[] {
	const bag:WangSource[] = [];
	for (let covered = 0; covered < area && strewn.length > 0;) {
		const image = strewn[Math.floor(random() * strewn.length)]!;
		bag.push(image);
		covered += areaOf(image);
	}
	return bag;
}

/** Whether a picture reaching `reach` from (`x`, `y`) would touch any of `placed`. */
function overlaps(placed:readonly Strewn[], x:number, y:number, reach:number):boolean {
	return placed.some((s) => (s.x - x) ** 2 + (s.y - y) ** 2 < (s.reach + reach) ** 2);
}

/** How far a strewn picture reaches from its middle, a pixel to spare. */
function reachOf(image:WangSource):number {
	return Math.max(image.width, image.height) / 2 + 1;
}

/** The pixels a strewn picture covers, taking it as round. */
function areaOf(image:WangSource):number {
	return image.width * image.height * Math.PI / 4;
}

/** A picture's RGBA pixels, and where a pixel starts in them, read with its sides repeating and its top and bottom held. */
interface PictureData {
	data:Uint8ClampedArray;
	indexOf:(x:number, y:number)=>number;
}

function getOrRead(pictures:Map<WangSource, PictureData>, picture:WangSource):PictureData {
	const known = pictures.get(picture);
	if (known) {
		return known;
	}
	const { width, height } = picture;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d')!;
	ctx.drawImage(picture, 0, 0);
	const read:PictureData = {
		data: ctx.getImageData(0, 0, width, height).data,
		indexOf: (x, y) => {
			const px = ((x % width) + width) % width;
			const py = Math.min(height - 1, Math.max(0, y));
			return (py * width + px) * 4;
		},
	};
	pictures.set(picture, read);
	return read;
}

/**
 * Picks and samples a Wang tile per cell of `p` (in tiles). Each edge's color is picked at the edge's middle, so the two
 * cells sharing it agree: its kind by a smooth noise `patch` tiles across, a little roughened so patches do not follow
 * the noise's grid, and which color of that kind by a hash.
 */
function wangGLSL(atlas:WangAtlas, patch:number):string {
	const variants = atlas.colors / atlas.kinds;
	const across = atlas.colors * atlas.colors;
	return `
float wangHash(vec2 at, float salt) {
	return fract(sin(dot(at, vec2(127.1, 311.7)) + salt) * 43758.5453);
}

float wangNoise(vec2 at) {
	vec2 i = floor(at);
	vec2 f = at - i;
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(wangHash(i, 1.7), wangHash(i + vec2(1.0, 0.0), 1.7), f.x), mix(wangHash(i + vec2(0.0, 1.0), 1.7), wangHash(i + vec2(1.0), 1.7), f.x), f.y);
}

float wangColor(vec2 middle) {
	float patchy = clamp(wangNoise(middle / ${patch.toFixed(4)}) + (wangHash(middle, 3.1) - 0.5) * 0.3, 0.0, 0.999);
	return floor(patchy * ${atlas.kinds}.0) * ${variants}.0 + floor(wangHash(middle, 0.0) * ${variants}.0);
}

vec4 wangTexture(sampler2D atlas, vec2 p) {
	vec2 cell = floor(p);
	vec2 f = p - cell;
	float n = ${atlas.colors}.0;
	float i = wangColor(cell + vec2(0.5, 0.0)) + n * wangColor(cell + vec2(1.0, 0.5)) + n * n * wangColor(cell + vec2(0.5, 1.0)) + n * n * n * wangColor(cell + vec2(0.0, 0.5));
	vec2 tile = vec2(mod(i, ${across}.0), floor(i / ${across}.0));
	// Half a texel in from the tile's border, so filtering never reads the next tile over.
	float inset = 0.5 * ${across}.0 / float(textureSize(atlas, 0).x);
	vec2 q = clamp(f, inset, 1.0 - inset);
	vec2 uv = vec2(tile.x + q.x, ${across}.0 - tile.y - q.y) / ${across}.0;
	// The cell's own slope, so the mip level does not jump at tile borders.
	vec2 dx = dFdx(p) / ${across}.0;
	vec2 dy = dFdy(p) / ${across}.0;
	return textureGrad(atlas, uv, vec2(dx.x, -dx.y), vec2(dy.x, -dy.y));
}
`;
}

/**
 * Draws `material`, whose map is `atlas`'s texture, as Wang tiles: `tilesPerUV` tiles to one unit of the mesh's UVs,
 * each picked by where it is so its edges meet its neighbors', so no row or grid of a repeating picture shows, and each
 * kind of the atlas's colors lies in patches about `patch` tiles across.
 */
export function useWangTiles(material:THREE.Material, atlas:WangAtlas, tilesPerUV:number, patch:number):void {
	patchShader(material, `wang:${atlas.colors}:${atlas.kinds}:${tilesPerUV}:${patch}`, (shader) => {
		shader.fragmentShader = `${wangGLSL(atlas, patch)}\n${shader.fragmentShader}`.replace(
			'#include <map_fragment>',
			`diffuseColor *= wangTexture(map, vMapUv * ${tilesPerUV.toFixed(4)});`,
		);
	});
}
