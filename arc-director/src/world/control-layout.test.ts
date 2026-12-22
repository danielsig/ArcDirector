import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { faultText, LayoutFaultKind, placeWords, readLayout, SCREEN, slotLines, spotSlot } from './control-layout.js';

const HUD = ['Health', 'Minimap', 'Chat', 'Hotbar'];
const words = (svg:string, names:readonly string[] = HUD, what = SCREEN):string[] => readLayout(svg, names).faults.map((fault) => faultText([fault], what, names)!);

describe('readLayout', () => {
	it('reads each element with an id as the slot of that name, the rest as drawing', () => {
		const { layout, faults } = readLayout('<svg viewBox="0 0 100 100"><rect id="Health" x="2" y="2" width="30" height="6"/><circle cx="50" cy="50" r="3"/><rect id="Chat" x="2" y="70" width="28" height="26"/></svg>', HUD);
		assert.deepEqual(faults, []);
		assert.deepEqual(layout.slots, { Health: { x: 2, y: 2, width: 30, height: 6 }, Chat: { x: 2, y: 70, width: 28, height: 26 } });
	});

	it('scales another viewBox, or a root width and height, to the 100 by 100 canvas, and reads a shape by the box its lines cover', () => {
		const wide = readLayout('<svg viewBox="0 0 1920 1080"><rect id="Health" x="192" y="108" width="960" height="54"/></svg>').layout.slots.Health;
		assert.deepEqual(wide, { x: 10, y: 10, width: 50, height: 5 });
		const sized = readLayout('<svg width="200" height="50"><g transform="translate(10 5)"><circle id="Minimap" cx="40" cy="20" r="10"/></g></svg>').layout.slots.Minimap!;
		assert.deepEqual([sized.x, sized.y, sized.width, sized.height].map(Math.round), [20, 30, 10, 40]);
	});

	it('finds an SVG that does not read, a name not there, a name twice, a box past an edge, and two boxes over each other', () => {
		assert.deepEqual(words('<svg><circle cx="5" cy="5" r="2"/></svg>'), ['the svg draws no box with an id: give one <rect id="NAME" x="…" y="…" width="…" height="…"/> for each']);
		assert.deepEqual(words('<rect id="Quest" x="0" y="0" width="10" height="10"/>'), ['there is no panel Quest up: Health, Minimap, Chat, Hotbar']);
		assert.deepEqual(words('<rect id="speed" x="0" y="0" width="10" height="10"/>', ['wheel'], 'Cockpit'), ['Cockpit has no row speed: wheel']);
		assert.deepEqual(words('<rect id="Chat" x="0" y="0" width="10" height="10"/><rect id="Chat" x="50" y="50" width="10" height="10"/>'), ['Chat is drawn twice: draw it once']);
		assert.deepEqual(words('<rect id="Health" x="80" y="0" width="30" height="10"/>'), ['Health runs past the right edge: keep it within 0 to 100']);
		assert.deepEqual(words('<rect id="Chat" x="2" y="70" width="40" height="26"/><rect id="Hotbar" x="35" y="88" width="30" height="8"/>'), ['Chat and Hotbar overlap: move one']);
	});

	it('draws a box a little past an edge back inside, and lets boxes touch or overlap by a sliver', () => {
		const { layout, faults } = readLayout('<rect id="Health" x="-1" y="0" width="30" height="101"/><rect id="Chat" x="29.5" y="0" width="30" height="50"/>', HUD);
		assert.deepEqual(faults, []);
		assert.deepEqual(layout.slots.Health, { x: 0, y: 0, width: 29, height: 100 });
	});

	it('keeps the slots around it that it does not draw, and finds a box it draws over one of them', () => {
		const around = { Health: { x: 2, y: 2, width: 30, height: 6 }, Chat: { x: 2, y: 70, width: 28, height: 26 } };
		assert.deepEqual(Object.keys(readLayout('<rect id="Chat" x="70" y="70" width="28" height="26"/>', HUD, around).layout.slots), ['Chat', 'Health']);
		assert.deepEqual(readLayout('<rect id="Hotbar" x="0" y="0" width="20" height="20"/>', HUD, around).faults, [{ kind: LayoutFaultKind.Overlap, names: ['Hotbar', 'Health'] }]);
	});
});

describe('layout words', () => {
	it('says where a slot is by the nearest of the nine points, and writes slots as one rect a line', () => {
		const slot = { x: 2, y: 2, width: 30, height: 6 };
		assert.equal(placeWords(slot), 'top left');
		assert.equal(placeWords({ x: 0, y: 40, width: 10, height: 20 }), 'middle left');
		assert.equal(placeWords({ x: 40, y: 40, width: 20, height: 20 }), 'center');
		assert.deepEqual(slotLines({ Health: slot }), ['<rect id="Health" x="2" y="2" width="30" height="6"/>']);
	});

	it('gives a stock spot its third of the canvas, and none to a spot of the game\'s own', () => {
		assert.deepEqual(spotSlot('bottom_center'), { x: 33, y: 67, width: 34, height: 33 });
		assert.deepEqual(spotSlot('center'), { x: 33, y: 33, width: 34, height: 34 });
		assert.equal(spotSlot('sidebar'), undefined);
	});
});
