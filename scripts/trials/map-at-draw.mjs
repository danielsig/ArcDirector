// Draws the maps of map-at-trial.mjs as the library asks for them, in a browser's canvas (one page of
// kindling/scripts/shoot.mjs), since where a mind looks is its own choice:
//
//   node scripts/trials/map-at-draw.mjs [port]
//
// Serves until a GET of `/stop`: `/widths` is what each ASCII character takes of a font of 1 px, and a POST of `/draw`
// turns a canvas's calls into its picture.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

const port = Number(process.argv[2] ?? 5199);

/** Runs in the page: draws each job until there are no more. */
async function serve() {
	const canvas = new globalThis.OffscreenCanvas(1, 1);
	const measure = canvas.getContext('2d');
	measure.font = 'bold 100px Arial, sans-serif';
	const widths = Object.fromEntries(Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).map((c) => [c, measure.measureText(c).width / 100]));
	await fetch('/page/widths', { method: 'POST', body: JSON.stringify(widths) });
	for (;;) {
		const job = await (await fetch('/page/job')).json();
		if (!job) {
			return 'stopped';
		}
		canvas.width = job.width;
		canvas.height = job.height;
		const ctx = canvas.getContext('2d');
		for (const [name, ...args] of job.calls) {
			if (typeof ctx[name] === 'function') {
				ctx[name](...args);
			}
			else {
				[ctx[name]] = args;
			}
		}
		const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
		await fetch(`/page/done?${job.n}`, { method: 'POST', body: `data:image/png;base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))}` });
	}
}

const page = `<!doctype html><meta charset="utf-8"><script>window.done = (${serve})(); document.title = 'ready';</script>`;
const jobs = [];
/** The trial's requests waiting for a picture, by job. */
const waiting = new Map();
let nextJob = 0;
let pageAsks;
let widths;
let onWidths;
const hasWidths = new Promise((resolve) => {
	onWidths = resolve;
});

/** Hands the page its next job, when it has asked for one and there is one. */
function hand(stop = false) {
	if (pageAsks && (stop || jobs.length > 0)) {
		pageAsks.end(JSON.stringify(stop ? null : jobs.shift()));
		pageAsks = undefined;
	}
}

const server = createServer(async (req, res) => {
	const [path, query] = req.url.split('?');
	if (path === '/') {
		res.writeHead(200, { 'content-type': 'text/html' }).end(page);
	}
	else if (path === '/widths') {
		await hasWidths;
		res.end(JSON.stringify(widths));
	}
	else if (path === '/draw') {
		const n = nextJob++;
		jobs.push({ n, ...JSON.parse(await text(req)) });
		waiting.set(String(n), res);
		hand();
	}
	else if (path === '/page/widths') {
		widths = JSON.parse(await text(req));
		onWidths();
		res.end();
	}
	else if (path === '/page/job') {
		pageAsks = res;
		hand();
	}
	else if (path === '/page/done') {
		waiting.get(query)?.end(await text(req));
		waiting.delete(query);
		res.end();
	}
	else if (path === '/stop') {
		hand(true);
		res.end();
	}
	else {
		res.writeHead(404).end();
	}
}).listen(port, '127.0.0.1');
// The page may ask for its next job long after the last.
server.requestTimeout = 0;
await once(server, 'listening');
const shoot = fileURLToPath(new URL('../../kindling/scripts/shoot.mjs', import.meta.url));
const picture = join(mkdtempSync(join(tmpdir(), 'map-at-')), 'page.png');
execFile(process.execPath, [shoot, `http://127.0.0.1:${port}/`, picture], { env: { ...process.env, EVAL: 'window.done' } }, (err, out) => {
	console.log(err ?? out);
	server.close();
	server.closeAllConnections();
});
await hasWidths;
console.log(`drawing at http://127.0.0.1:${port}`);
