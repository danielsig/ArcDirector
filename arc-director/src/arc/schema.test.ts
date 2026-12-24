import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonSchema } from '../json.js';
import { replySchema } from './schema.js';
import { DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE } from './validate.js';
import { VerbRegistry, STOCK_VERB_DEFS } from './stock-verbs.js';
import { CONTROL_VERB_DEFS } from '../world/ControlsFeature.js';

function verbs():VerbRegistry {
	return new VerbRegistry().addAll(STOCK_VERB_DEFS);
}

/** The branches of the step def `def` of `schema`, each verb's read through its own def. */
function branchesOf(schema:JsonSchema, def:string):JsonSchema[] {
	return schema.$defs![def].anyOf!.flatMap((one) => {
		const own = one.$ref?.startsWith('#/$defs/verb_') ? schema.$defs![one.$ref.slice('#/$defs/'.length)] : one;
		return own.anyOf ?? [own];
	});
}

/** The branch for `verb` in the step def `def` of `schema`. */
function branch(schema:JsonSchema, def:string, verb:string):JsonSchema {
	return branchesOf(schema, def).find((step) => step.properties?.verb?.const === verb)!;
}

/** The defs of `schema` but each verb's own. */
function placeDefs(schema:JsonSchema):string[] {
	return Object.keys(schema.$defs!).filter((def) => !def.startsWith('verb_'));
}

describe('replySchema constraints', () => {
	it('gives only the stock law arc defs of its own', () => {
		assert.deepEqual(placeDefs(replySchema(verbs())), ['then', 'arc', 'arc_think', 'step', 'arc_in_law', 'arc_in_law_think', 'step_in_law']);
	});

	it('writes bounds, whole numbers and names on the arg itself', () => {
		const schema = replySchema(verbs().constrain('wait', 'seconds', { min: 1, max: 10, integer: true }).constrain('go_to', 'target', { names: ['Keep', 'Gate'] }));
		assert.deepEqual(branch(schema, 'step', 'wait').properties!.seconds, { type: 'integer', minimum: 1, maximum: 10 });
		assert.deepEqual(branch(schema, 'step', 'go_to').properties!.target, { type: 'string', enum: ['Keep', 'Gate'] });
		assert.deepEqual(placeDefs(schema), ['then', 'arc', 'arc_think', 'step', 'arc_in_law', 'arc_in_law_think', 'step_in_law']);
	});

	it('gives a narrowed arc defs of its own: its verbs, its most steps, and its args as written there', () => {
		const schema = replySchema(verbs()
			.constrain('law', 'arc', { not: ['say', 'law'], maxSteps: 6 })
			.constrain('wait', 'seconds', { max: 10 }, 'law.arc')
			.constrain('wait', 'seconds', { min: 1 }, 'loop.arc'));
		assert.deepEqual(placeDefs(schema), ['then', 'arc', 'arc_think', 'step', 'arc_in_loop', 'arc_in_loop_think', 'step_in_loop', 'arc_in_law', 'arc_in_law_think', 'step_in_law']);
		assert.deepEqual(schema.$defs!.arc_in_law, { type: 'array', minItems: 1, maxItems: 6, items: { $ref: '#/$defs/step_in_law' } });
		assert.equal(branch(schema, 'step_in_law', 'say'), undefined);
		assert.equal(branch(schema, 'step_in_law', 'law'), undefined);
		assert.deepEqual(branch(schema, 'step_in_law', 'wait').properties!.seconds, { type: 'number', minimum: 0, maximum: 10 });
		assert.deepEqual(branch(schema, 'step_in_loop', 'wait').properties!.seconds, { type: 'number', minimum: 1 });
		assert.deepEqual(branch(schema, 'step', 'wait').properties!.seconds, { type: 'number', minimum: 0 }, 'not at the root');
		assert.deepEqual(branch(schema, 'step', 'law').properties!.arc, { $ref: '#/$defs/arc_in_law' });
		assert.deepEqual(branch(schema, 'step_in_law', 'loop').properties!.arc, { $ref: '#/$defs/arc_in_loop' });
		assert.deepEqual(branch(schema, 'step_in_law', 'if').properties!.arc, { $ref: '#/$defs/arc_in_law_think' }, 'an if is where it stands, and may hold a think()');
		assert.deepEqual(branch(schema, 'step_in_law', 'group').properties!.arc, { $ref: '#/$defs/arc_in_law' }, 'and a group too');
		assert.deepEqual(branch(schema, 'step', 'when').properties!.arc, { $ref: '#/$defs/arc' });
	});

	it('writes each verb once, a def every place refers to, but an if and a verb narrowed there', () => {
		const schema = replySchema(verbs().constrain('wait', 'seconds', { max: 10 }, 'law.arc'));
		const verbOf = (def:string, verb:string):JsonSchema | undefined => schema.$defs![def].anyOf!.find((one) => one.$ref === `#/$defs/verb_${verb}` || one.properties?.verb?.const === verb);
		assert.deepEqual(verbOf('step', 'say'), { $ref: '#/$defs/verb_say' });
		assert.deepEqual(verbOf('step_in_law', 'say'), { $ref: '#/$defs/verb_say' });
		assert.deepEqual(verbOf('step', 'wait'), { $ref: '#/$defs/verb_wait' });
		assert.equal(verbOf('step_in_law', 'wait')!.properties!.verb.const, 'wait', 'narrowed in a law');
		assert.equal(verbOf('step_in_law', 'if')!.properties!.verb.const, 'if', 'its arcs are where it stands');
		assert.equal(schema.$defs!.verb_if, undefined);
	});

	it('gives a step\'s while the general arc wherever the step stands', () => {
		const schema = replySchema(verbs().constrain('wait', 'seconds', { max: 10 }, 'law.arc'));
		assert.deepEqual(branch(schema, 'step_in_law', 'wait').properties!.while, { $ref: '#/$defs/arc' });
		assert.deepEqual(branch(schema, 'step_in_law', 'if').properties!.while, { $ref: '#/$defs/arc' });
		assert.deepEqual(branch(schema, 'step_in_law', 'say').properties!.while, { $ref: '#/$defs/arc' });
	});

	it('lets think be a step only of the arcs explicitThinkAllowedInside lists', () => {
		const own = verbs().add('maybe', { args: { chance: 'number', arc: 'arc' } });
		const schema = replySchema(own);
		assert.equal(branch(schema, 'step', 'think'), undefined, 'not at the root, nor in a loop or a when');
		assert.deepEqual(branch(schema, 'step', 'if').properties!.else, { $ref: '#/$defs/arc_think' });
		assert.deepEqual(branch(schema, 'step', 'if').properties!.cond, { $ref: '#/$defs/arc' });
		assert.deepEqual(branch(schema, 'step', 'choose').properties!.choices.items!.properties!.arc, { $ref: '#/$defs/arc_think' });
		assert.deepEqual(branch(schema, 'step', 'maybe').properties!.arc, { $ref: '#/$defs/arc' });
		const listed = replySchema(own, {}, [...DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, 'maybe.arc']);
		assert.deepEqual(branch(listed, 'step', 'maybe').properties!.arc, { $ref: '#/$defs/arc_think' });
		assert.deepEqual(listed.$defs!.arc_think.items!.anyOf!.map((step) => step.$ref ?? step.properties!.verb.const), ['#/$defs/step', 'think']);
	});

	it('lists only the allowed verbs of an arc, beside a group and a test', () => {
		const schema = replySchema(verbs().constrain('loop', 'arc', { subverbs: ['go_to', 'wait'] }));
		assert.deepEqual(branchesOf(schema, 'step_in_loop').map((step) => step.properties!.verb.const), ['go_to', 'wait', 'group', 'test']);
	});
});

describe('replySchema blocks', () => {
	const verbsOf = (schema:JsonSchema, def:string):unknown[] => schema.$defs![def].items!.anyOf!.map((step) => step.properties!.verb.const);

	it('gives add_control\'s block a def of its own with only its rows and sections, and the root step def none of them', () => {
		const schema = replySchema(verbs().add('add_control', CONTROL_VERB_DEFS.add_control));
		assert.deepEqual(branch(schema, 'step', 'add_control').properties!.arc, { $ref: '#/$defs/arc_in_add_control' });
		assert.deepEqual(verbsOf(schema, 'arc_in_add_control'), ['slider', 'button', 'label', 'law', 'section']);
		assert.deepEqual(schema.$defs!.arc_in_add_control.items!.anyOf![1].properties!.arc, { $ref: '#/$defs/arc' }, 'a button runs any verb');
		const root = branchesOf(schema, 'step').map((step) => step.properties!.verb.const);
		assert.ok(['slider', 'button', 'label'].every((row) => !root.includes(row)));
	});

	it('gives a scalar arg a number, true or false, or text', () => {
		const schema = replySchema(verbs().add('operate', CONTROL_VERB_DEFS.operate));
		assert.deepEqual(branch(schema, 'step', 'operate').properties!.to, { anyOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] });
	});

	it('names a part\'s block by its chain and refers back to it where it nests again', () => {
		const schema = replySchema(verbs().add('panel', { args: { arc: { kind: 'arc', parts: {
			slider: { args: { name: 'string' } },
			row: { args: { arc: { kind: 'arc', directSubverbs: ['slider', 'row'] } } },
		} } } }));
		assert.deepEqual(verbsOf(schema, 'arc_in_panel'), ['slider', 'row']);
		assert.deepEqual(verbsOf(schema, 'arc_in_panel_row'), ['slider', 'row']);
		assert.deepEqual(schema.$defs!.arc_in_panel_row.items!.anyOf![1].properties!.arc, { $ref: '#/$defs/arc_in_panel_row' });
	});

	it('writes a verb once for each value of its deciding arg that narrows, and once for the rest', () => {
		const schema = replySchema(verbs().add('ask', {
			args: { type: { kind: 'string?', names: ['choices', 'int', 'text'] }, arc: { kind: 'arc', parts: { option: { args: { text: 'text' } }, number: { args: { min: 'number' } } } } },
			whenArgIs: { type: { choices: { arc: { directSubverbs: ['option'] } }, int: { arc: { directSubverbs: ['number'] } } } },
		}));
		const asks = branchesOf(schema, 'step').filter((step) => step.properties?.verb?.const === 'ask');
		assert.deepEqual(asks.map((step) => [step.properties!.type, step.properties!.arc, step.required]), [
			[{ const: 'choices' }, { $ref: '#/$defs/arc_in_ask_type_choices' }, ['verb', 'type', 'arc']],
			[{ const: 'int' }, { $ref: '#/$defs/arc_in_ask_type_int' }, ['verb', 'type', 'arc']],
			[{ type: 'string', enum: ['text'] }, { $ref: '#/$defs/arc_in_ask' }, ['verb', 'arc']],
		]);
		assert.deepEqual(verbsOf(schema, 'arc_in_ask_type_choices'), ['option']);
		assert.deepEqual(verbsOf(schema, 'arc_in_ask_type_int'), ['number']);
		assert.deepEqual(verbsOf(schema, 'arc_in_ask'), ['option', 'number']);
	});
});

/** Whether `value` is one `schema` takes, its `$ref`s read in `defs`: the keywords a reply schema uses. */
function takes(schema:JsonSchema, value:unknown, defs:{ readonly [def:string]:JsonSchema }):boolean {
	if (schema.$ref) {
		return takes(defs[schema.$ref.replace('#/$defs/', '')]!, value, defs);
	}
	if (schema.anyOf) {
		return schema.anyOf.some((one) => takes(one, value, defs));
	}
	if (schema.const !== undefined || schema.enum) {
		return schema.const === value || !!schema.enum?.includes(value as string);
	}
	if (schema.type === 'array') {
		return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.every((one) => takes(schema.items!, one, defs));
	}
	if (schema.type === 'object') {
		const object = value as { [key:string]:unknown };
		const keys = typeof value === 'object' && value !== null ? Object.keys(object) : undefined;
		return !!keys && (schema.required ?? []).every((key) => keys.includes(key)) && keys.every((key) => schema.properties?.[key] !== undefined && takes(schema.properties[key]!, object[key], defs));
	}
	return schema.type === undefined || typeof value === schema.type || (schema.type === 'number' && typeof value === 'number');
}

describe('replySchema programs', () => {
	it('offers command at the top of a button\'s block, as the validator lets a program begin with one', () => {
		const schema = replySchema(verbs().addStockGamemaster().add('add_control', CONTROL_VERB_DEFS.add_control));
		assert.deepEqual(schema.$defs!.arc_in_add_control.items!.anyOf![1].properties!.arc, { $ref: '#/$defs/arc_program' });
		assert.ok(schema.$defs!.arc_program.items!.anyOf!.some((step) => step.properties?.verb?.const === 'command'));
		const oath = { steps: [{ verb: 'add_control', thing: 'Forge', arc: [{ verb: 'button', name: 'Oath', arc: [{ verb: 'command', who: 'user', arc: [{ verb: 'say', text: 'I swear it.' }] }] }] }] };
		assert.equal(takes(schema, oath, schema.$defs!), true);
		const looped = { steps: [{ verb: 'loop', arc: [{ verb: 'command', who: 'user', arc: [{ verb: 'say', text: 'Again' }] }] }] };
		assert.equal(takes(schema, looped, schema.$defs!), false, 'nowhere else nested');
		assert.equal(takes(schema, { steps: [{ verb: 'loop', arc: [{ verb: 'say', text: 'Again' }] }] }, schema.$defs!), true);
	});
});
