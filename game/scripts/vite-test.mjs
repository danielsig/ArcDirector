// Runs `node:test` files through Vite SSR, for imports plain Node cannot resolve:
// `node scripts/vite-test.mjs [files…]`, every src/**/*.test.ts when given none.
import { globSync } from 'node:fs';
import { createServer } from 'vite';

const files = process.argv.length > 2 ? process.argv.slice(2) : globSync('src/**/*.test.ts').sort();
const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
// The tests share this process and never draw, but Three loads pictures through `document`, and the GPU is asked of it. Set only now:
// Vite's config loads Vue, which takes any `document` for a browser's.
const image = { addEventListener() {}, removeEventListener() {} };
// Draws on nothing: every call gives something to call on.
const canvas = new Proxy({}, { get: () => () => canvas });
globalThis.document ??= { createElementNS: () => image, createElement: () => ({ getContext: () => canvas }) };
try {
	for (const file of files) {
		await server.ssrLoadModule(`/${file}`);
	}
}
finally {
	await server.close();
}
