// Draws one land plan (`LandPlan`) five ways, as PNGs, for the eye: one Voronoi site per zone (drawn here alone, for
// comparison), grown cells at pitch 16 and 8 without warp, pitch 16 warped, and warped with the grid zones' streets and
// lots. Builds arc-director first.
//
//   node scripts/trials/land-draw.mjs <folder>
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const out = process.argv[2] ?? join(ROOT, 'logs', 'land');
const sharp = createRequire(join(ROOT, 'kindling', 'package.json'))('sharp');
execSync('npx tsc -p arc-director/tsconfig.json', { cwd: ROOT, stdio: 'inherit' });
const { LandPlan } = await import(new URL('../../arc-director/dist/index.js', import.meta.url).href);

/** Paces from the middle to each side of the picture, and pixels a pace. */
const HALF = 224;
const SCALE = 2;
const SIZE = HALF * 2 * SCALE;
const LEGEND = 230;

const KINDS = {
	town: { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8] },
	farm: { layout: 'grid', street: 1, block: [2, 2], lot: [16, 12], roughness: 0.5 },
	forest: { roughness: 2 },
	lake: { roughness: 0.5 },
	harbor: { layout: 'grid', street: 2, block: [2, 1], lot: [8, 10] },
	meadow: {},
	hills: { roughness: 3 },
};
const COLORS = {
	town: [196, 120, 82], farm: [222, 196, 92], forest: [46, 110, 58], lake: [70, 130, 200],
	harbor: [130, 150, 170], meadow: [150, 205, 110], hills: [150, 120, 90], wild: [205, 205, 190],
};

/** The zones, each on a site reached by steps from the middle one: `[name, kind, size, steps]`. */
const ZONES = [
	['Harbor', 'harbor', 3000, 'n'],
	['Oakham', 'town', 12000, ''],
	['MirrorLake', 'lake', 'large', 'nw'],
	['Greenwood', 'forest', 24000, 'ee'],
	['Fields', 'farm', 20000, 'ss'],
	['Meadow', 'meadow', 'medium', 'sw'],
	['Hills', 'hills', 'large', 'ww'],
];
const STEP = { n: 'north', e: 'east', s: 'south', w: 'west' };

function build(options) {
	const plan = new LandPlan({ seed: 11, kinds: KINDS, ...options });
	const middle = plan.nearestSites([0, 0], 1)[0].id;
	const walk = (steps) => [...steps].reduce((id, step) => plan.getSite(id).neighbors[STEP[step]], middle);
	for (const [name, kind, size, steps] of ZONES) {
		plan.zone({ name, kind, size, at: walk(steps) });
	}
	return plan;
}

/** The pace in the middle of every picture: the middle site. */
let center = [0, 0];

/** Draws `sampleOf(x, y)` (`{ key, cell, color }`) for every pace, a dark line where the key changes and a faint one where the cell does. */
function raster(sampleOf) {
	const width = HALF * 2;
	const grid = [];
	for (let y = -HALF; y < HALF; y++) {
		for (let x = -HALF; x < HALF; x++) {
			grid.push(sampleOf(x + center[0], y + center[1]));
		}
	}
	const pixels = Buffer.alloc(SIZE * SIZE * 4);
	for (let py = 0; py < SIZE; py++) {
		for (let px = 0; px < SIZE; px++) {
			const [x, y] = [px, py].map((v) => Math.floor(v / SCALE));
			const here = grid[y * width + x];
			const right = grid[y * width + Math.min(x + 1, width - 1)];
			const below = grid[Math.min(y + 1, width - 1) * width + x];
			const atEdge = (px % SCALE === SCALE - 1 && right !== here) || (py % SCALE === SCALE - 1 && below !== here);
			const [isBorder, isCellEdge] = [
				atEdge && (right.key !== here.key || below.key !== here.key),
				atEdge && (right.cell !== here.cell || below.cell !== here.cell),
			];
			const shade = isBorder ? 0.45 : isCellEdge ? 0.85 : 1;
			const k = (py * SIZE + px) * 4;
			here.color.forEach((v, c) => {
				pixels[k + c] = Math.round(v * shade);
			});
			pixels[k + 3] = 255;
		}
	}
	return pixels;
}

function svgOverlay(title, plan) {
	const marks = plan.nearestSites(center, 64)
		.filter(({ point }) => point.every((v, k) => Math.abs(v - center[k]) < HALF))
		.map(({ id, point }) => {
			const [cx, cy] = point.map((v, k) => (v - center[k] + HALF) * SCALE);
			const zone = plan.zones.find((one) => one.at === id);
			return `<circle cx="${cx}" cy="${cy}" r="${zone ? 6 : 4}" fill="white" stroke="black" stroke-width="2"/>`
				+ `<text x="${cx + 8}" y="${cy - 6}" class="${zone ? 'mark' : 'id'}">${zone ? zone.name : `#${id}`}</text>`;
		});
	const legend = Object.entries(COLORS).map(([kind, [r, g, b]], k) => `<rect x="${SIZE + 20}" y="${70 + k * 30}" width="22" height="22" fill="rgb(${r},${g},${b})" stroke="black"/>`
		+ `<text x="${SIZE + 52}" y="${87 + k * 30}" class="legend">${kind}${zoneNames(kind)}</text>`);
	return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE + LEGEND}" height="${SIZE}">
<style>.mark{font:bold 13px sans-serif;fill:black;paint-order:stroke;stroke:white;stroke-width:3px}.legend{font:15px sans-serif}.title{font:bold 15px sans-serif}.id{font:11px sans-serif;fill:#333}</style>
<rect x="${SIZE}" y="0" width="${LEGEND}" height="${SIZE}" fill="white"/>
<text x="${SIZE + 20}" y="30" class="title">${title}</text>
<text x="${SIZE + 20}" y="50" class="legend">${HALF * 2} paces across</text>
${legend.join('\n')}
${marks.join('\n')}
</svg>`);
}

function zoneNames(kind) {
	const names = ZONES.filter((zone) => zone[1] === kind).map((zone) => zone[0]);
	return names.length > 0 ? ` (${names.join(', ')})` : '';
}

async function write(file, title, plan, sampleOf) {
	await sharp(raster(sampleOf), { raw: { width: SIZE, height: SIZE, channels: 4 } })
		.extend({ right: LEGEND, background: '#ffffff' })
		.composite([{ input: svgOverlay(title, plan), top: 0, left: 0 }])
		.png()
		.toFile(join(out, file));
	console.log(join(out, file));
}

/** Zone colors from the plan's samples; with `isGrid`, lots in alternating tints and streets dark. */
function fromPlan(plan, isGrid = false) {
	return (x, y) => {
		const sample = plan.at([x, y]);
		let color = COLORS[sample.kind] ?? COLORS.wild;
		if (isGrid && sample.isStreet) {
			color = [90, 80, 70];
		}
		else if (isGrid && sample.lot) {
			const tint = Number(sample.lot.match(/\d+$/)[0]) % 3;
			color = color.map((v) => Math.min(255, v + 18 * tint));
		}
		const key = isGrid ? `${sample.zone}|${sample.lot}|${sample.isStreet}` : sample.zone;
		return { key, cell: isGrid ? key : sample.cell, color };
	};
}

mkdirSync(out, { recursive: true });
const unwarped = build({ pitch: 16, warp: 0 });
center = unwarped.nearestSites([0, 0], 1)[0].point;
const sites = ZONES.map(([name, kind]) => ({ kind, name, point: unwarped.getSite(unwarped.getZone(name).at).point }));
await write('a-one-site-per-zone.png', 'a) one site per zone', unwarped, (x, y) => {
	const nearest = sites.reduce((best, site) => ((site.point[0] - x) ** 2 + (site.point[1] - y) ** 2 < (best.point[0] - x) ** 2 + (best.point[1] - y) ** 2 ? site : best));
	return { key: nearest.name, cell: nearest.name, color: COLORS[nearest.kind] };
});
await write('b-pitch16.png', 'b) cells, pitch 16', unwarped, fromPlan(unwarped));
const fine = build({ pitch: 8, warp: 0 });
await write('c-pitch8.png', 'c) cells, pitch 8', fine, fromPlan(fine));
const warped = build({ pitch: 16, warp: 4 });
await write('d-pitch16-warped.png', 'd) pitch 16, warp 4', warped, fromPlan(warped));
await write('e-warped-grids.png', 'e) warped, with grids', warped, fromPlan(warped, true));
