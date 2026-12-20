import { ControlValue, type ControlRow, type ControlsFeature } from 'arc-director';
import type { PanelRow } from '../engine/demo-world';

/**
 * `row` of thing `id`'s controls as the player's panel shows it, with what it holds now: a number as a slider, a switch,
 * a choice, a line to write, a button or a line of text. A row of more numbers (a stick) has no look on the panel.
 */
export function panelRow<TEntity>(controls:ControlsFeature<TEntity>, id:string, row:ControlRow):PanelRow[] {
	if ('text' in row) {
		return [{ kind: 'label', text: row.text }];
	}
	if ('arc' in row) {
		return [{ kind: 'button', name: row.name }];
	}
	const value = controls.getValue(id, row.name);
	switch (controls.getKind(row.kind)?.holds) {
		case ControlValue.Switch:
			return [{ kind: 'switch', name: row.name, value: value === true }];
		case ControlValue.Options:
			return [{ kind: 'choice', name: row.name, options: row.options ?? [], value: String(value ?? '') }];
		case ControlValue.Text:
			return [{ kind: 'text', name: row.name, value: String(value ?? '') }];
		default:
			return typeof value === 'number' ? [{ kind: 'slider', name: row.name, min: row.min ?? 0, max: row.max ?? 1, step: row.step ?? 0, value }] : [];
	}
}
