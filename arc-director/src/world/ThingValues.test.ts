import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { JsonValue } from '../json.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { STOCK_VALUE_TYPES, type ValueType } from './value-spec.js';
import { showNamingText } from '../character/text-with-ids.js';

/** A point from -1 to 1 each way, written as a pair or a map, at rest in the middle. */
const POINT:ValueType<{ x:number; y:number }> = {
	parse: (written) => {
		const [x, y] = Array.isArray(written) ? written : written !== null && typeof written === 'object' ? [written.x, written.y] : [];
		return typeof x === 'number' && typeof y === 'number' && Math.abs(x) <= 1 && Math.abs(y) <= 1 ? { x, y } : undefined;
	},
	takes: () => 'two numbers from -1 to 1',
	rest: () => ({ x: 0, y: 0 }),
};

/** A director over an open world, with a turret, the point type, and Mira to read watches. */
async function range() {
	return new ArcDirector<string>()
		.withValueTypes({ point: POINT })
		.withWorld({ ...OPEN_WORLD, getThings: () => ['Mira', 'Turret'], getTags: (id) => (id === 'Mira' ? ['character'] : []) })
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['wait'] })
		.addCharacter('Mira', {})
		.connect();
}

describe('STOCK_VALUE_TYPES', () => {
	it('reads a number in its range snapped to its step, one of the options, a switch\'s words and a line of text, refusing the rest', () => {
		const { number, option, switch: toggle, text } = STOCK_VALUE_TYPES;
		assert.deepEqual([number.parse(7.4, { min: 0, max: 10, step: 1 }), number.parse('3', { min: 0, max: 10 }), number.parse(12, { min: 0, max: 10 }), number.parse('', {})], [7, 3, undefined, undefined]);
		assert.deepEqual([option.parse('low', { options: ['off', 'low'] }), option.parse('high', { options: ['off', 'low'] })], ['low', undefined]);
		assert.deepEqual([toggle.parse(true), toggle.parse('off'), toggle.parse('maybe')], [true, false, undefined]);
		assert.deepEqual([text.parse(7), text.parse('x'.repeat(90))?.length, text.parse([])], ['7', 80, undefined]);
	});

	it('says what each takes and where each rests', () => {
		const { number, option, switch: toggle, text } = STOCK_VALUE_TYPES;
		assert.deepEqual([number.takes({ min: 0, max: 10, step: 1 }), option.takes({ options: ['off', 'low', 'high'] }), toggle.takes(), text.takes()], ['whole 0 to 10', 'off, low or high', 'on or off', 'a line of text']);
		assert.deepEqual([number.rest({ min: 2 }), option.rest({ options: ['off', 'low'] }), toggle.rest(), text.rest()], [2, 'off', false, '']);
		assert.deepEqual([number.check({ min: 3, max: 3 }), option.check({ options: ['one'] })], ['needs min below max', 'needs options=[a, b], two or more']);
	});
});

describe('ThingValues', () => {
	it('keeps a value of the game\'s own type through a save, read by watches part by part', async () => {
		const director = await range();
		assert.equal(director.values.declare('Turret', 'aim', { type: 'point' }).ok, true);
		assert.equal(director.values.set('Turret', 'aim', [0.5, -1], 'Mira').ok, true);
		assert.equal(showNamingText(director.values.set('Turret', 'aim', [2, 0], 'Mira').reason ?? ''), 'aim takes two numbers from -1 to 1');
		const saved = JSON.parse(JSON.stringify(director.toJSON()));
		director.dispose();
		const loaded = await range();
		loaded.values.declare('Turret', 'aim', { type: 'point' });
		loaded.load(saved);
		loaded.tick(0.1);
		assert.deepEqual(loaded.values.get('Turret', 'aim'), { x: 0.5, y: -1 });
		assert.deepEqual(loaded.evaluate('Mira', 'Turret.aim.x').value, { kind: 'number', value: 0.5 });
		loaded.dispose();
	});

	it('reads a kept value again as a new declaration takes it, and drops one it does not', async () => {
		const director = await range();
		const values = director.values;
		values.declare('Turret', 'heat', { type: 'number', min: 0, max: 10 });
		values.set('Turret', 'heat', 8, 'Mira');
		values.declare('Turret', 'heat', { type: 'number', min: 0, max: 20 });
		assert.equal(values.get('Turret', 'heat'), 8);
		const undo = values.declare('Turret', 'heat', { type: 'number', min: 0, max: 5, start: 1 }).undo!;
		assert.equal(values.get('Turret', 'heat'), 1);
		undo();
		assert.equal(values.get('Turret', 'heat'), 8);
		director.dispose();
	});

	it('hands a value the game owns to its setField, reads one it lists no spec for as read only, and changes nothing for a value it holds', async () => {
		const set:JsonValue[] = [];
		const director = await new ArcDirector<string>()
			.withWorld({
				...OPEN_WORLD,
				getFields: () => ({ lit: false, floor: 2 }),
				getFieldSpecs: () => ({ lit: { type: 'switch' } }),
				setField: (id, name, value) => {
					set.push(value);
					return { ok: true };
				},
			})
			.connect();
		const values = director.values;
		assert.deepEqual([values.set('Lamp', 'lit', 'on', 'Mira').ok, values.set('Lamp', 'lit', false, 'Mira').ok, set], [true, true, [true]]);
		assert.deepEqual([values.isSettable('Lamp', 'floor'), showNamingText(values.set('Lamp', 'floor', 3, 'Mira').reason ?? '')], [false, 'floor is read only']);
		director.dispose();
	});
});
