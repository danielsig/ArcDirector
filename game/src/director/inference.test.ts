import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prefs } from '../prefs';
import { menuModel } from './inference';

describe('menuModel', () => {
	it('samples at the menu\'s temperature in play', () => {
		assert.deepEqual(menuModel({ ...prefs(), temperature: 0.4 }).sampling, { temperature: 0.4 });
	});

	it('samples with the settings a bench gives, whatever the menu\'s temperature', () => {
		assert.deepEqual(menuModel({ ...prefs(), temperature: 0.4 }, { temperature: 0.9 }).sampling, { temperature: 0.9 });
		assert.deepEqual(menuModel({ ...prefs(), temperature: 0.4 }, {}).sampling, {});
	});
});
