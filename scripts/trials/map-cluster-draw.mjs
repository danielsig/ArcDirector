// Draws the maps of map-cluster-trial.mjs in a browser's canvas, with the library's own `drawMapPicture` and the letters
// over it (build the library first):
//
//   node scripts/trials/map-cluster-draw.mjs <maps.json>
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CELLS, SETS, SYMBOLS } from './map-cluster-trial.mjs';

const pictures = Object.entries(SETS).flatMap(([set, layouts]) => layouts.flatMap(({ at, ways }, i) => Object.entries(ways).map(([variant, way]) => ({
	key: `${set}-${variant}-${i}`,
	marks: way.marks.map((name) => ({ name, symbol: SYMBOLS[name], x: at[name].x / CELLS, y: at[name].y / CELLS })),
	letters: way.letters.map(({ letter, x, y }) => ({ letter, x, y })),
}))));

/** Runs in the page: each picture's data URL by its key. */
async function draw({ drawMapPicture }, { CELLS, pictures }) {
	const SCALE = 512 / CELLS;
	const colors = Array.from({ length: CELLS }, (row, y) => Array(CELLS).fill(y >= 17 && y < 20 ? 0x3a6a8a : 0x3d6e34));
	const maps = { sizes: {} };
	for (const { key, marks, letters } of pictures) {
		const picture = new globalThis.Image();
		picture.src = await drawMapPicture({ x: 0, y: 0, size: 1 }, colors, marks, []);
		await picture.decode();
		const out = globalThis.document.createElement('canvas');
		out.width = picture.width;
		out.height = picture.height;
		const p = out.getContext('2d');
		p.drawImage(picture, 0, 0);
		for (const { letter, x, y } of letters) {
			p.fillStyle = '#1a1208';
			p.beginPath();
			p.arc(x * SCALE, y * SCALE, 23, 0, Math.PI * 2);
			p.fill();
			p.fillStyle = '#ffffff';
			p.font = 'bold 30px Arial, sans-serif';
			p.textAlign = 'center';
			p.textBaseline = 'middle';
			p.fillText(letter, x * SCALE, y * SCALE);
		}
		maps[key] = out.toDataURL('image/png');
		maps.sizes[key] = `${out.width}x${out.height}`;
	}
	return maps;
}

const page = `<!doctype html><meta charset="utf-8"><script type="module">
import * as map from '/mind/map.js';
window.maps = await (${draw})(map, ${JSON.stringify({ CELLS, pictures })});
document.title = 'ready';
</script>`;
const server = createServer((req, res) => {
	const isPage = req.url === '/';
	res.writeHead(200, { 'content-type': isPage ? 'text/html' : 'text/javascript' });
	res.end(isPage ? page : req.url.endsWith('.js') ? readFileSync(new URL(`../../arc-director/dist${req.url}`, import.meta.url)) : '');
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const shoot = fileURLToPath(new URL('../../kindling/scripts/shoot.mjs', import.meta.url));
const { stdout } = await promisify(execFile)(process.execPath, [shoot, `http://127.0.0.1:${server.address().port}/`, join(mkdtempSync(join(tmpdir(), 'map-cluster-')), 'page.png')], { env: { ...process.env, EVAL: 'JSON.stringify(window.maps)' }, maxBuffer: 1 << 28 });
server.close();
const maps = JSON.parse(JSON.parse(stdout.split('\n').find((l) => l.startsWith('eval: ')).slice('eval: '.length)));
console.log(Object.entries(maps.sizes).filter(([k]) => /-0$/.test(k)).map(([k, v]) => `${k} ${v}`).join('\n'));
writeFileSync(process.argv[2], JSON.stringify(maps));
