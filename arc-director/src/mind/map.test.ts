import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Axes, checkAxes } from '../world/axes.js';
import { clusterLetter, clusterMarks, distinctMarks, drawMapPicture, formatLegend, frameOf, isInView, mapView, parseMapZoom, shareOf, shortName, type MapFrame, type ServerCanvas } from './map.js';

const axes = checkAxes(Axes.Plane);
const whole:MapFrame = { x: 0, y: 0, size: 1 };

describe('map legend', () => {
	it('lists the names, a long one shortened to its first and last words with what it stands for', () => {
		assert.equal(formatLegend(['you', 'Cottage']), 'you, Cottage');
		const long = 'VeryLongNamedCampfireRightNextToTheOldBridge';
		assert.equal(shortName(long), 'Very…Bridge');
		assert.equal(formatLegend(['you', long]), `you, Very…Bridge = ${long}`);
		const word = 'X'.repeat(60);
		assert.equal(shortName(word), `${'X'.repeat(16)}…${'X'.repeat(16)}`, 'one long word is cut too');
	});

	it('gives a mark whose symbol another has one of its own', () => {
		const marks = [...'🏠🚪🏠🏠'].map((symbol) => ({ symbol }));
		const symbols = distinctMarks(marks).map((mark) => mark.symbol);
		assert.deepEqual(symbols.slice(0, 2), ['🏠', '🚪'], 'the first keeps it');
		assert.equal(new Set(symbols).size, 4);
	});
});

describe('map view', () => {
	it('spans near at zoom 1 to far at zoom 0 about its center, its first corner ahead and to the left', () => {
		assert.deepEqual(mapView([10, 20], axes, 1), { from: [-2, 8], to: [22, 32], zoom: 1 });
		assert.deepEqual(mapView([0, 0], axes, 0, { near: 5, far: 100 }).to, [100, 100]);
		assert.deepEqual(mapView([0, 0], axes, 0.5, { near: 10, far: 30 }).to, [20, 20]);
		assert.deepEqual(mapView([0, 5, 0], checkAxes(Axes.Unity), 1), { from: [-12, 5, 12], to: [12, 5, -12], zoom: 1 }, 'north is up, whichever way the world says it');
	});

	it('holds what lies between its corners', () => {
		const view = mapView([0, 0], axes, 1);
		assert.deepEqual([[0, 0], [12, -12], [13, 0], [0, -13]].map((point) => isInView(shareOf(view, point, axes))), [true, true, false, false]);
	});
});

describe('map frame', () => {
	it('is the smallest square about the land and the spots', () => {
		const land = [[undefined, undefined, undefined, undefined], [undefined, 0, undefined, undefined], [], []];
		assert.deepEqual(frameOf(land, []), { x: 0.25, y: 0.25, size: 0.25 });
		assert.deepEqual(frameOf(land, [{ x: 0.75, y: 0.5 }]), { x: 0.25, y: 0.125, size: 0.5 }, 'a spot off the land too');
		assert.deepEqual(frameOf([], []), whole);
	});
});

describe('map clusters', () => {
	const at = (name:string, x:number, y = 0):{ name:string; symbol:string; x:number; y:number } => ({ name, symbol: name, x, y });
	const names = (cluster?:number, ...marks:{ name:string; symbol:string; x:number; y:number }[]):string[] => clusterMarks(marks, cluster).map((group) => group.map(({ name }) => name).join('+'));

	it('join marks that would overlap, as far apart as asked', () => {
		const marks = [at('Well', 0), at('Mill', 0.08), at('Barn', 0.3)];
		assert.deepEqual(names(undefined, ...marks), ['Well+Mill', 'Barn'], 'a mark is 0.088 wide');
		assert.deepEqual(names(0, ...marks), ['Well', 'Mill', 'Barn']);
		assert.deepEqual(names(4, ...marks), ['Well+Mill+Barn']);
	});

	it('join the closest first', () => {
		assert.deepEqual(names(1, at('Well', 0), at('Mill', 0.08), at('Barn', 0.11)), ['Well', 'Mill+Barn']);
	});

	it('are told by their letters, with the names at each', () => {
		assert.equal(formatLegend(['you'], [['Well', 'Mill'], ['Barn', 'Dock']]), 'you, a = Well and Mill, b = Barn and Dock');
		assert.deepEqual([0, 25, 26].map(clusterLetter), ['a', 'z', 'a1']);
	});
});

describe('map picture', () => {
	/** A canvas that writes down what is drawn. */
	function canvasClass(lines:string[], sizes:number[][]):unknown {
		return class {
			constructor(width:number, height:number) {
				sizes.push([width, height]);
			}

			public async convertToBlob():Promise<Blob> {
				return new Blob(['x'], { type: 'image/png' });
			}

			public getContext():unknown {
				const ctx = {					fillStyle: '',
					beginPath: () => undefined,
					arc: (x:number, y:number) => lines.push(`disc ${Math.round(x)},${Math.round(y)}`),
					fill: () => undefined,
					fillRect: (x:number, y:number, w:number, h:number) => lines.push(`${ctx.fillStyle} ${x},${y} ${w}x${h}`),
					fillText: (text:string) => lines.push(text),
					measureText: (text:string) => ({ width: text.length * 10 }),
				};
				return ctx;
			}
		};
	}

	/** `draw` with such a canvas as the platform's. */
	async function drawn(draw:()=>Promise<string | undefined>):Promise<{ url?:string; lines:string[]; sizes:number[][] }> {
		const [lines, sizes]:[string[], number[][]] = [[], []];
		const platform = globalThis as { OffscreenCanvas?:unknown };
		platform.OffscreenCanvas = canvasClass(lines, sizes);
		try {
			return { url: await draw(), lines, sizes };
		}
		finally {
			delete platform.OffscreenCanvas;
		}
	}

	it('draws the colors over the whole frame, each mark at its point, and every name beside', async () => {
		const marks = [{ name: 'you', symbol: '❌', x: 0.5, y: 0.5 }, { name: 'Barn', symbol: '🐴', x: 0.75, y: 0.25 }];
		const clusters = [[{ name: 'Well', symbol: '🪣', x: 0.1, y: 0.2 }, { name: 'Mill', symbol: '🌾', x: 0.2, y: 0.2 }]];
		const { url, lines, sizes } = await drawn(() => drawMapPicture(whole, [[0xff0000, undefined], [0, 0x0000ff]], marks, clusters, { resolution: 100 }));
		assert.equal(url, 'data:image/png;base64,eA==');
		assert.ok(lines.includes('#ff0000 0,0 50x50') && lines.includes('#000000 0,50 50x50') && lines.includes('#0000ff 50,50 50x50'));
		assert.equal(lines.some((line) => line.endsWith('50,0 50x50')), false, 'nothing off the map');
		assert.ok(lines.includes('disc 50,50') && lines.includes('disc 75,25'));
		assert.ok(lines.includes('Barn'));
		assert.equal(lines[lines.indexOf('disc 15,20') + 1], 'a', 'a cluster by its letter, at its middle');
		assert.equal(lines.includes('Well'), false, 'its names are not in the picture');
		assert.deepEqual(sizes.at(-1), [100 + Math.ceil(7.8 * 1.8 + 40), 100]);
	});

	it('starts another column of names where one is full', async () => {
		const marks = Array.from(Array(13).keys(), (i) => ({ name: 'Well', symbol: String(i), x: 0, y: 0 }));
		const { sizes } = await drawn(() => drawMapPicture(whole, [[0xff0000]], marks, [], { resolution: 100 }));
		assert.equal(sizes.at(-1)![0], 100 + 2 * Math.ceil(7.8 * 1.8 + 40));
	});

	it('is drawn on the canvas a server gives', async () => {
		const serverCanvas = ():ServerCanvas => ({ getContext: () => ({ fillRect: () => undefined, measureText: () => ({ width: 0 }) }), toDataURL: () => 'data:image/png;base64,server' });
		assert.equal(await drawMapPicture(whole, [[0xff0000]], [], [], { serverCanvas }), 'data:image/png;base64,server');
	});

	it('is nothing where there is no canvas', async () => {
		assert.equal(await drawMapPicture(whole, [[0xff0000]], [], []), undefined);
	});
});

describe('map zoom', () => {
	it('reads zoom 0..1, 1 by default', () => {
		assert.equal(parseMapZoom({ zoom: 1 }), 1);
		assert.equal(parseMapZoom({ zoom: 0 }), 0);
		assert.equal(parseMapZoom({ zoom: 0.4 }), 0.4);
		assert.equal(parseMapZoom({ zoom: 3 }), 1);
		assert.equal(parseMapZoom({ zoom: -1 }), 0);
		assert.equal(parseMapZoom({}), 1);
	});
});
