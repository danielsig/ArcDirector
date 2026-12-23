// Exports the main menu's preview of each scene, then shoots the menu's pictures of it from that preview:
//  - the preview the menu circles (Kindling's `ScenePreview`), from the scene's Showcase once it has settled, to
//    game/public/menu/preview/<id>/: its models as compressed GLBs and its setup as preview.json, with the card's view
//    from `CARDS` below as its still;
//  - the backdrop still, where the preview starts circling, to game/public/menu/backdrop/<id>.jpg;
//  - the card, from its still, to game/public/menu/<id>.jpg.
// So the pictures are the preview's own first frames, and only the export needs the live scene.
// Needs the dev server (`pnpm --filter @arc-director/game dev`) and Kindling built.
//
//   pnpm --filter @arc-director/game backdrops [scene ids…]   (every menu scene when none are given)
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** A page of the dev server with no menu on it (a picture), so nothing else draws there or sets the look meanwhile. */
const PAGE = 'http://localhost:5173/text-logo.png';
const here = dirname(fileURLToPath(import.meta.url));
const menuDir = join(here, '../public/menu');
const shoot = join(here, '../../kindling/scripts/shoot.mjs');
const kindling = createRequire(join(here, '../../kindling/package.json'));
const fromKindling = async (name) => import(pathToFileURL(kindling.resolve(name)).href);
const sharp = kindling('sharp');
const { NodeIO } = await fromKindling('@gltf-transform/core');
const { ALL_EXTENSIONS } = await fromKindling('@gltf-transform/extensions');
const { compactPrimitive, dedup, meshopt, prune, textureCompress, weld } = await fromKindling('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = await fromKindling('meshoptimizer');
const { PREVIEW_SETUP, previewMaterial } = await import(pathToFileURL(join(here, '../../kindling/dist/index.js')).href);

/** Where each card looks from (`ShowcaseView` in `Showcase.ts`): the preview's still. */
const CARDS = {
	combat: { x: 32, z: 12, yaw: 0, zoom: 10 },
	town: { x: 46, z: 37, yaw: -0.79, zoom: 20 },
	glen: { x: 7.5, z: 12, yaw: Math.PI / 2 },
	dungeon: { x: 8, z: 40, yaw: 0 },
	workshop: { x: 9, z: 8, yaw: 0, zoom: 14 },
};

/** `STILL_ASPECT` in `Showcase.ts` for backdrops; the `.card img` aspect in `App.vue` for cards, shot at twice the size and halved. */
const SHOTS = [
	{ dir: join(menuDir, 'backdrop'), width: 2560, height: 1440, size: null, still: false },
	{ dir: menuDir, width: 960, height: 600, size: [480, 300], still: true },
];

/**
 * How each model file of a preview is packed: how wide its pictures are at most (characters stand small in the orbit,
 * the backdrop is painted far off), and whether its meshes are simplified (a character's few pixels of face show any
 * loss, and its bones' bend leaves little to take).
 */
const PACKING = {
	'world.glb': { texture: 1024, simplified: true },
	'characters.glb': { texture: 256, simplified: false },
	'backdrop.glb': { texture: 256, simplified: true },
};

/** Runs in the page first: refuses a renderer on the CPU before anything draws. */
const GPU_ONLY = `const gl = document.createElement('canvas').getContext('webgl2');
	const info = gl?.getExtension('WEBGL_debug_renderer_info');
	const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'no WebGL';
	if (!info || /swiftshader|llvmpipe|software/i.test(renderer)) {
		return 'refused: WebGL renders on the CPU (' + renderer + ')';
	}
	const { preloadArt } = await import('/src/render/preload-art.ts');
	await preloadArt();
	const host = document.createElement('div');
	host.style.cssText = 'position:fixed;inset:0;z-index:99999';
	document.body.appendChild(host);`;

/** Runs in the page: the scene's preview as the menu shows it, at the start of its orbit (or at its still), held there once drawn whole. */
const capture = (id, still) => `(async () => {
	${GPU_ONLY}
	const { loadPreview, menuPreview } = await import('/src/ui/menu-preview.ts');
	const scene = await loadPreview(${JSON.stringify(id)});
	const preview = menuPreview();
	preview.mount(host);
	preview.canvas.style.cssText = 'width:100%;height:100%;display:block';
	preview.start();
	await preview.show(scene, ${still ? 'scene.setup.stills[0]' : 'undefined'});
	preview.stop();
	return 'shot';
})().catch((e) => String(e.stack ?? e))`;

/** Runs in the page: the scene's preview, its files left in `window.shootFiles` for shoot.mjs to write. */
const exporting = (id) => `(async () => {
	${GPU_ONLY}
	const { Showcase } = await import('/src/engine/Showcase.ts');
	const game = new Showcase(${JSON.stringify(id)});
	game.mount(host);
	game.canvas.style.cssText = 'width:100%;height:100%;display:block';
	game.start();
	const { setup, files } = await game.exportPreview([${JSON.stringify(CARDS[id])}]);
	window.shootFiles = { ${JSON.stringify(PREVIEW_SETUP)}: JSON.stringify(setup), ...files };
	return 'exported';
})().catch((e) => String(e.stack ?? e))`;

/** Runs shoot.mjs on the menu page with `env`; throws unless the page said `said`. */
function inPage(png, width, height, env, said) {
	const out = execFileSync('node', [shoot, PAGE, png, String(width), String(height)], {
		stdio: ['ignore', 'pipe', 'inherit'],
		encoding: 'utf8',
		env: { ...process.env, WAIT: '2', ...env },
	});
	process.stdout.write(out);
	if (!out.includes(`eval: "${said}"`)) {
		rmSync(png, { force: true });
		throw new Error(`not ${said}`);
	}
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
await MeshoptDecoder.ready;

/**
 * How far a simplified mesh may stray from its shape, in meters per meter the camera comes nearest it (its
 * `seenFrom`, from the export): about a pixel of the menu's still at every distance.
 */
const ERROR_PER_METER = 0.003;
/** The nearest the orbit's camera comes to anything, in meters: it circles above the scene. */
const NEAREST_SEEN = 10;
/** The most a mesh may stray as a share of its size, so a small thin thing (a grass tuft) keeps its shape at any distance. */
const MOST_ERROR = 0.01;
/** How much a change in an attribute of the game's own weighs against a change of shape when simplifying, the shape's error being 1. */
const OWN_WEIGHT = 0.04;

/**
 * `prim` (welded) simplified within `error` (a share of its size), keeping what attributes of the game's own (`_`, such
 * as the river's flow and shore) say as well as its shape, since a shader reads them.
 */
function simplify(prim, error) {
	const indices = prim.getIndices();
	const position = prim.getAttribute('POSITION');
	if (!indices || !position) {
		return;
	}
	const own = prim.listSemantics().filter((semantic) => semantic.startsWith('_')).map((semantic) => prim.getAttribute(semantic));
	const stride = own.reduce((sum, attribute) => sum + attribute.getElementSize(), 0);
	const count = position.getCount();
	const values = new Float32Array(count * stride);
	const element = [];
	for (let v = 0; v < count; v++) {
		let at = v * stride;
		for (const attribute of own) {
			for (const value of attribute.getElement(v, element)) {
				values[at++] = value;
			}
		}
	}
	const [kept] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(indices.getArray()), new Float32Array(position.getArray()), 3, values, stride, new Array(stride).fill(OWN_WEIGHT), null, 0, error, []);
	indices.setArray(kept);
	compactPrimitive(prim);
}

/** `glb` deduplicated, packed as `packing` says ({@link PACKING}), and its geometry quantized, filtered and meshopt-compressed. */
async function compress(glb, packing) {
	const doc = await io.readBinary(glb);
	await doc.transform(
		dedup(),
		// Every attribute stays: a recipe's shader may read UVs or colors that no picture of the file does.
		prune({ keepAttributes: true }),
	);
	if (packing.simplified) {
		await simplifyAll(doc);
	}
	await doc.transform(
		prune({ keepAttributes: true }),
		textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 80, resize: [packing.texture, packing.texture] }),
		meshopt({ encoder: MeshoptEncoder, level: 'high' }),
	);
	return io.writeBinary(doc);
}

/** Every mesh of `doc` welded and simplified ({@link simplify}) by {@link ERROR_PER_METER} of how near it is seen. */
async function simplifyAll(doc) {
	await doc.transform(weld());
	for (const mesh of doc.getRoot().listMeshes()) {
		const nodes = mesh.listParents().filter((parent) => parent.propertyType === 'Node');
		const seenFrom = Math.max(NEAREST_SEEN, Math.min(...nodes.map((node) => node.getExtras().seenFrom ?? 0)));
		const scale = Math.max(...nodes.map((node) => Math.max(...node.getWorldMatrix().slice(0, 3).map(Math.abs), 1e-6)));
		for (const prim of mesh.listPrimitives()) {
			const position = prim.getAttribute('POSITION');
			const size = Math.max(...position.getMax([]).map((max, i) => max - position.getMin([])[i])) * scale;
			simplify(prim, Math.min(MOST_ERROR, ERROR_PER_METER * seenFrom / Math.max(size, 1e-6)));
			// Nothing left of it (a sliver): it goes, and a mesh left with nothing goes too.
			if (prim.getIndices()?.getCount() === 0) {
				prim.dispose();
			}
		}
		if (mesh.listPrimitives().length === 0) {
			mesh.dispose();
		}
	}
}

/** Reads a written model back and rebuilds every material from its recipe, so a file the menu cannot draw fails here. */
async function check(glb, name) {
	const doc = await io.readBinary(glb);
	const materials = doc.getRoot().listMaterials();
	for (const material of materials) {
		const recipe = material.getExtras().preview;
		if (!recipe) {
			throw new Error(`${name}: material ${material.getName()} has no recipe`);
		}
		// Its shader edits are the game's own, taken back in the page when the menu draws it.
		previewMaterial({ ...recipe, patches: [] }).dispose();
	}
	return materials.length;
}

/** The scene's preview, exported in the page, compressed and checked into game/public/menu/preview/<id>/. */
async function exportPreview(id) {
	const raw = mkdtempSync(join(tmpdir(), `preview-${id}-`));
	try {
		inPage(join(raw, 'page.png'), 1280, 720, { EVAL: exporting(id), FILES: raw }, 'exported');
		const dir = join(menuDir, 'preview', id);
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		const setup = JSON.parse(readFileSync(join(raw, PREVIEW_SETUP), 'utf8'));
		writeFileSync(join(dir, PREVIEW_SETUP), JSON.stringify(setup));
		for (const name of [...setup.layers, ...setup.backdrop ? [setup.backdrop] : []]) {
			const glb = await compress(readFileSync(join(raw, name)), PACKING[name] ?? PACKING['world.glb']);
			writeFileSync(join(dir, name), glb);
			const materials = await check(glb, name);
			console.log(`${id}/${name}: ${(statSync(join(raw, name)).size / 1e6).toFixed(1)} MB → ${(glb.byteLength / 1e6).toFixed(2)} MB, ${materials} materials`);
		}
	}
	finally {
		rmSync(raw, { recursive: true, force: true });
	}
}

const ids = process.argv.slice(2);
for (const id of ids.length ? ids : Object.keys(CARDS)) {
	await exportPreview(id);
	for (const { dir, width, height, size, still } of SHOTS) {
		mkdirSync(dir, { recursive: true });
		const png = join(dir, `${id}.png`);
		inPage(png, width, height, { EVAL: capture(id, still) }, 'shot');
		const image = sharp(png);
		await (size ? image.resize(...size) : image).jpeg({ quality: 82, mozjpeg: true }).toFile(join(dir, `${id}.jpg`));
		rmSync(png);
	}
}
