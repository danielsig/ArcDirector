import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { colorClass, mapSVG, namedAreas, traceColors, type SVGArea, type TracedLine } from './map-svg.js';

const W = 1;
const G = 2;

/** A grid of `width` by `height` cells, each the color `fill` gives its middle. */
const grid = (width:number, height:number, fill:(x:number, y:number)=>number):number[][] =>
	Array.from({ length: height }, (unused, row) => Array.from({ length: width }, (none, column) => fill(column + 0.5, row + 0.5)));
const loopsOf = (colors:number[][], color:number):TracedLine[] => traceColors(colors).find((area) => area.color === color)!.loops;
const pointsOf = (line:TracedLine):string[] => [line.from, ...line.sides.map((side) => side.to)].map((point) => point.map((n) => n.toFixed(3)).join(','));

describe('traceColors', () => {
	it('takes time in step with a map\'s rows, not with their square', () => {
		/** Milliseconds to trace a map `rows` tall, 3 wide, striped down its middle. */
		const timed = (rows:number):number => {
			const started = performance.now();
			traceColors(grid(3, rows, (x, y) => (x > 1 && x < 2 && Math.floor(y) % 2 === 1 ? G : W)));
			return performance.now() - started;
		};
		timed(500);
		assert.ok(timed(8000) < 8 * timed(2000), 'four times the rows take less than eight times as long');
	});

	it('traces a block of one color into its outline, corners only', () => {
		const [area] = traceColors([[W, W, W], [W, W, W]]);
		assert.equal(area.color, W);
		assert.equal(area.loops.length, 1);
		assert.deepEqual(pointsOf(area.loops[0]).slice(0, 4), ['0.000,0.000', '3.000,0.000', '3.000,2.000', '0.000,2.000']);
	});

	it('gives a hole an outline of its own, and the land in it its own area', () => {
		const ring = traceColors([[G, G, G], [G, W, G], [G, G, G]]);
		assert.equal(ring.find((area) => area.color === G)?.loops.length, 2);
		assert.equal(ring.find((area) => area.color === W)?.loops.length, 1);
	});

	it('makes the stairs along a slope one straight side', () => {
		const [water] = loopsOf(grid(8, 8, (x, y) => (x <= y ? W : G)), W);
		const points = [water.from, ...water.sides.map((side) => side.to)];
		const longest = Math.max(...water.sides.map((side, k) => (side.arc ? 0 : Math.hypot(side.to[0] - points[k][0], side.to[1] - points[k][1]))));
		assert.ok(longest > 9, `the slope is one side, not its steps (longest ${longest})`);
	});

	it('draws a round area as one circle', () => {
		const [land] = loopsOf(grid(16, 16, (x, y) => (Math.hypot(x - 8, y - 8) <= 5 ? G : W)), G);
		assert.equal(land.sides.length, 2);
		for (const { arc } of land.sides) {
			assert.ok(arc && Math.abs(arc.radii[0] - 5) < 0.3, `an arc of radius 5 (${arc?.radii[0]})`);
		}
	});

	it('draws a rounded corner as one arc between its straight sides', () => {
		// A pond whose corners are rounded by 3.
		const pond = grid(24, 16, (x, y) => {
			const [cx, cy] = [Math.min(Math.max(x, 6), 18), Math.min(Math.max(y, 5), 11)];
			return Math.hypot(x - cx, y - cy) <= 3 ? W : G;
		});
		const [shore] = loopsOf(pond, W);
		const arcs = shore.sides.filter((side) => side.arc);
		assert.equal(arcs.length, 4, 'an arc for each corner');
		assert.equal(shore.sides.length, 8, 'and a straight side between each two');
		for (const { arc } of arcs) {
			assert.ok(Math.abs(arc!.radii[0] - 3) < 0.4, `radius 3 (${arc!.radii[0]})`);
		}
	});

	it('keeps the right angles of a square drawn in cells', () => {
		const [pond] = loopsOf(grid(9, 9, (x, y) => (x > 3 && x < 6 && y > 3 && y < 6 ? W : G)), W);
		assert.deepEqual(pointsOf(pond).slice(0, 4), ['3.000,3.000', '6.000,3.000', '6.000,6.000', '3.000,6.000']);
	});

	it('rounds the right angles of smooth tiles, keyed by their color alone', () => {
		const smooth = (0x7f << 24) | W;
		const areas = traceColors(grid(12, 12, (x, y) => (x > 3 && x < 10 && y > 3 && y < 10 ? smooth : (0x7f << 24) | G)));
		assert.deepEqual(areas.map((area) => area.color).sort(), [W, G]);
		const [pond] = areas.find((area) => area.color === W)!.loops;
		const arcs = pond.sides.filter((side) => side.arc);
		assert.equal(arcs.length, 4);
		for (const { arc } of arcs) {
			assert.ok(Math.abs(arc!.radii[0] - 3.5) < 1e-9, `as round as the sides allow (${arc!.radii[0]})`);
		}
	});

	it('keeps a strip one cell wide as wide as its cells', () => {
		const [lane] = loopsOf(grid(12, 9, (x, y) => (y > 4 && y < 5 && x > 2 && x < 10 ? W : G)), W);
		const ys = [lane.from, ...lane.sides.map((side) => side.to)].map((point) => point[1]);
		assert.equal(Math.max(...ys) - Math.min(...ys), 1);
	});

	it('gives two areas the same edge where they meet', () => {
		const colors = grid(16, 16, (x, y) => (x + y <= 16 && Math.hypot(x - 6, y - 6) <= 5 ? G : W));
		const shore = loopsOf(colors, W).find((loop) => pointsOf(loop).every((point) => !/^0\.000|,0\.000$/.test(point)))!;
		const [land] = loopsOf(colors, G);
		assert.deepEqual(pointsOf(shore).sort(), pointsOf(land).sort());
	});

	it('places the outlines in the box it is given', () => {
		const [area] = traceColors([[W, W], [W, W]], { x: 10, y: 20, width: 4, height: 4 });
		assert.deepEqual(pointsOf(area.loops[0]).slice(0, 3), ['10.000,20.000', '14.000,20.000', '14.000,24.000']);
	});

	it('leaves out what is off the map', () => {
		assert.deepEqual(traceColors([[undefined, undefined]]), []);
	});
});

describe('namedAreas', () => {
	const R = 3;
	// A road down the middle, cut in two by water across it.
	const colors = grid(9, 9, (x, y) => (y > 4 && y < 5 ? W : x > 4 && x < 6 ? R : G));
	const areas = ():SVGArea[] => traceColors(colors).map(({ color, loops }) => ({ kind: color === R ? 'road' : color === W ? 'water' : 'grass', loops }));

	it('names the land of its kind a landmark lies in, and leaves the rest of that kind unnamed', () => {
		const named = namedAreas(areas(), [{ name: 'MainRoad', kind: 'road', spots: [[4.5, 1]] }]);
		const roads = named.filter((area) => area.kind === 'road');
		assert.deepEqual(roads.map((area) => [area.name, area.loops.length]), [[undefined, 1], ['MainRoad', 1]]);
	});

	it('names every piece a landmark lies in, on both sides of what cuts it', () => {
		const named = namedAreas(areas(), [{ name: 'MainRoad', kind: 'road', spots: [[4.5, 1], [4.5, 8]] }]);
		assert.deepEqual(named.filter((area) => area.kind === 'road').map((area) => [area.name, area.loops.length]), [['MainRoad', 2]]);
	});

	it('names a round piece of land by a spot inside it, though its outline is two arcs', () => {
		const pond:SVGArea = { kind: 'water', loops: [{ from: [1, 5], sides: [{ to: [9, 5], arc: { radii: [4, 4], isLarge: false, isClockwise: true } }, { to: [1, 5], arc: { radii: [4, 4], isLarge: false, isClockwise: true } }] }] };
		assert.deepEqual(namedAreas([pond], [{ name: 'Lake', kind: 'water', spots: [[5, 3]] }]).map((area) => area.name), ['Lake']);
		assert.deepEqual(namedAreas([pond], [{ name: 'Lake', kind: 'water', spots: [[5, 9.5]] }]).map((area) => area.name), [undefined]);
	});

	it('names no land of another kind', () => {
		const named = namedAreas(areas(), [{ name: 'Well', kind: 'well', spots: [[4.5, 1]] }]);
		assert.ok(named.every((area) => area.name === undefined));
	});
});

describe('mapSVG', () => {
	it('writes the name of a named area as the id of its path', () => {
		const pond:TracedLine = { from: [0, 0], sides: [{ to: [4, 0] }, { to: [4, 4] }, { to: [0, 0] }] };
		const svg = mapSVG({ x: 0, y: 0, width: 4, height: 4 }, [{ kind: 'water', loops: [pond], name: 'Pond' }], []);
		assert.match(svg, /<path id="Pond" class="water"/);
	});


	it('writes the areas and the things one to a line, indented under the root', () => {
		const pond:TracedLine = { from: [0, 0], sides: [{ to: [4, 0] }, { to: [4, 4], arc: { radii: [4, 4], isLarge: false, isClockwise: true } }, { to: [0, 0] }] };
		const svg = mapSVG({ x: 0, y: 0, width: 4, height: 4 }, [{ kind: 'water', loops: [pond] }], [{ name: 'Well', kind: 'well', point: [1.25, 2], radius: 0.5 }]);
		assert.equal(svg, [
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4">',
			'\t<path class="water" fill-rule="evenodd" d="M 0 0 L 4 0 A 4 4 0 0 1 4 4 Z"/>',
			'\t<circle id="Well" class="well" cx="1.3" cy="2" r="0.5"/>',
			'</svg>',
		].join('\n'));
	});

	it('draws a thing that is a line as an open path through its points, with no fill', () => {
		const svg = mapSVG({ x: 0, y: 0, width: 16, height: 16 }, [], [{ name: 'Wall1', kind: 'wall', point: [8.5, 8.5], radius: 0.5, line: [[4, 4], [13.04, 4], [13.04, 4], [13, 13]] }]);
		assert.match(svg, /^\t<path id="Wall1" class="wall" d="M 4 4 L 13 4 L 13 13"\/>$/m);
	});

	it('draws a line with a width that runs straight along an axis as the rectangle it covers', () => {
		const svg = mapSVG({ x: 0, y: 0, width: 16, height: 16 }, [], [{ name: 'Wall1', kind: 'wall', point: [12.5, 8.5], radius: 0.5, line: [[12.5, 4.5], [12.5, 12.5]], width: 1 }]);
		assert.match(svg, /^\t<rect id="Wall1" class="wall" x="12" y="4" width="1" height="9"\/>$/m);
	});

	it('draws a line with a width that bends as its path', () => {
		const svg = mapSVG({ x: 0, y: 0, width: 16, height: 16 }, [], [{ name: 'Wall1', kind: 'wall', point: [8.5, 8.5], radius: 0.5, line: [[4, 4], [13, 4], [13, 13]], width: 1 }]);
		assert.match(svg, /^\t<path id="Wall1" class="wall" d="M 4 4 L 13 4 L 13 13"\/>$/m);
	});

	it('closes a line that ends where it began with Z', () => {
		const svg = mapSVG({ x: 0, y: 0, width: 16, height: 16 }, [], [{ name: 'Pen', kind: 'fence', point: [3, 3], radius: 0.5, line: [[1, 1], [5, 1], [5, 5], [1, 1]] }]);
		assert.match(svg, /<path id="Pen" class="fence" d="M 1 1 L 5 1 L 5 5 Z"\/>/);
	});

	it('names a color with no word by its hex', () => {
		assert.equal(colorClass(0x3a6a8a), 'c3a6a8a');
	});
});
