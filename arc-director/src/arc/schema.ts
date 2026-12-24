import type { JsonSchema } from '../json.js';
import { JOINS } from './arc-types.js';
import { DEFAULT_MIN_CHOICES, type ChoiceCount } from './choose.js';
import { STOCK_COLLECTIVE_VERB_DEFS } from '../collective/collective-verbs.js';
import { argBase, argKinds, CHOOSE_VERB, IF_VERB, isOptional, GROUP_VERB, partsIn, STOCK_VERB_DEFS, TEST_VERB, type VerbArgKind, type VerbDef, type VerbRegistry, type VerbSpec, WHILE_ARG } from './stock-verbs.js';
import { DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, joinAnd, placesHelp } from './validate.js';
import { constraintAt, constraintHelp, insideOf, narrowsAt, within, type ArgConstraint, type ArgPath } from './constraints.js';
import { uniq } from '../utils/collections.js';

function ref(name:string):JsonSchema {
	return { $ref: `#/$defs/${name}` };
}

/** The schema of one arg by its kind and constraint `c` (not its `custom` rules), on an `endless` verb or not. An arc is `arc`, its defs. */
function argSchema(kind:VerbArgKind, c:ArgConstraint, arc:JsonSchema, endless?:boolean):JsonSchema {
	const base = argBase(kind);
	if (base === 'arc') {
		return arc;
	}
	if (base === 'number') {
		return { type: c.integer ? 'integer' : 'number', ...(c.min === undefined ? {} : { minimum: c.min }), ...(c.max === undefined ? {} : { maximum: c.max }) };
	}
	// True, rounds or seconds; an endless verb is unbreakable for seconds only.
	if (base === 'duration') {
		return endless ? { type: 'string' } : { anyOf: [{ const: true }, { type: 'integer', minimum: 0 }, { type: 'string' }] };
	}
	if (base === 'bool') {
		return { type: 'boolean' };
	}
	if (base === 'scalar') {
		return { anyOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] };
	}
	if (base === 'string[]') {
		// An empty list says what leaving the arg out says, and a model that writes one for a way never fills it in.
		return { type: 'array', minItems: 1, items: { type: 'string' } };
	}
	if (base === 'bundle') {
		return { type: 'object', additionalProperties: { type: 'number' } };
	}
	return c.names ? { type: 'string', enum: [...c.names] } : { type: 'string' };
}

/**
 * Last in every step, so a grammar writes the step's own args before how it joins the next. By reference, as every
 * step has it: written out in each, it cost the schema a tenth of its length.
 */
const THEN:JsonSchema = ref('then');

/** `let name = step`, first in a step as in Arc text. */
const LET:JsonSchema = { type: 'string' };

/** The schema of the arc held where `path` says (none: the root's), directly in the arc arg `here`, by reference. */
type ArcRef = (path?:ArgPath, here?:ArgPath)=>JsonSchema;

/** Where a step is written: directly in the arc arg `at` (none: the root), its verb read from `verbs`, its blocks' defs named after `chain`. */
interface StepPlace {
	at?:ArgPath;
	verbs:VerbRegistry;
	chain:string;
}

/** The schema of `spec`'s arc arg `key` written at `place`, its deciding args saying `told`, by reference. */
type ArcOf = (spec:VerbSpec, key:string, told:{ readonly [arg:string]:string }, place:StepPlace)=>JsonSchema;

/**
 * One way to write a verb with deciding args ({@link VerbDef.whenArgIs}): the value of each that narrows (`told`), or
 * for the rest, the names left (`rest`; none, and the arg is left out).
 */
interface Variant {
	told:{ readonly [arg:string]:string };
	rest:{ readonly [arg:string]:readonly string[] };
}

/** Each way `spec`'s deciding args may be written: one per value that narrows, and one for the rest of their names, or for leaving out an optional one. */
function variantsOf(spec:VerbSpec):Variant[] {
	return Object.entries(spec.whenArgIs ?? {}).reduce<Variant[]>((out, [arg, by]) => {
		const rest = (spec.args[arg]?.names ?? []).filter((name) => !Object.hasOwn(by, name));
		const isLeft = rest.length > 0 || isOptional(spec.args[arg]!);
		return out.flatMap((variant) => [
			...Object.keys(by).map((value) => ({ told: { ...variant.told, [arg]: value }, rest: variant.rest })),
			...isLeft ? [{ told: variant.told, rest: { ...variant.rest, [arg]: rest } }] : [],
		]);
	}, [{ told: {}, rest: {} }]);
}

/**
 * The steps of one verb written at `place`: `verb` is that verb's name and comes first, its args follow in the order
 * the verb lists them; one step for each way its deciding args may be written, each with its own arcs. A `choose`
 * holds `choiceCount`'s fewest to its most, a list since servers count a list's items and not an object's keys.
 */
function verbSteps(spec:VerbSpec, place:StepPlace, arcOf:ArcOf, choiceCount:ChoiceCount):JsonSchema[] {
	if (spec.name === CHOOSE_VERB) {
		return [{
			type: 'object',
			additionalProperties: false,
			required: ['verb', 'goal', 'choices'],
			properties: {
				let: LET,
				verb: { const: CHOOSE_VERB },
				goal: { type: 'string' },
				choices: {
					type: 'array',
					minItems: Math.max(1, Math.min(choiceCount.min, choiceCount.max ?? Infinity)),
					...choiceCount.max === undefined ? {} : { maxItems: choiceCount.max },
					items: {
						type: 'object',
						additionalProperties: false,
						required: ['name', 'arc'],
						properties: { name: { type: 'string' }, arc: arcOf(spec, 'arc', {}, place) },
					},
				},
				then: THEN,
			},
		}];
	}
	return variantsOf(spec).map(({ told, rest }) => {
		const kinds = Object.entries(argKinds(spec)).filter(([key]) => rest[key]?.length !== 0);
		const argSchemaOf = (key:string, kind:VerbArgKind):JsonSchema => {
			if (Object.hasOwn(told, key) || Object.hasOwn(rest, key)) {
				return Object.hasOwn(told, key) ? { const: told[key] } : { type: 'string', enum: [...rest[key]] };
			}
			const c = constraintAt(spec, key, place.at, told);
			return Object.assign(argSchema(kind, c, argBase(kind) === 'arc' ? arcOf(spec, key, told, place) : {}, spec.endless), ...(c.custom ?? []).map((rule) => rule.schema));
		};
		return {
			type: 'object',
			additionalProperties: false,
			required: ['verb', ...kinds.filter(([key, kind]) => !kind.endsWith('?') || Object.hasOwn(told, key)).map(([key]) => key)],
			properties: {
				let: LET,
				verb: { const: spec.name },
				...Object.fromEntries(kinds.map(([key, kind]) => [key, argSchemaOf(key, kind)])),
				then: THEN,
			},
		};
	});
}

function groupStep(arc:JsonSchema):JsonSchema {
	return {
		type: 'object',
		additionalProperties: false,
		required: ['verb', 'arc'],
		properties: { let: LET, verb: { const: GROUP_VERB }, arc, then: THEN },
	};
}

/** The args of `spec` whose arcs are a place of their own: none of an `if`'s (they are where it is), a choice as `arc`. */
function arcKeys(spec:VerbSpec):string[] {
	return spec.name === IF_VERB ? [] : spec.name === CHOOSE_VERB ? ['arc'] : Object.keys(spec.args).filter((key) => argBase(spec.args[key].kind) === 'arc');
}

const TEST_STEP:JsonSchema = {
	type: 'object',
	additionalProperties: false,
	required: ['verb', 'watch'],
	properties: { let: LET, verb: { const: TEST_VERB }, watch: { type: 'string' }, then: THEN },
};

/** One tool call: `{"tool":"recall","query":"Bread"}`. The tool's own parameters sit beside `tool`. */
function toolReply(name:string, parameters:JsonSchema):JsonSchema {
	const properties = parameters.properties ?? {};
	if ('tool' in properties) {
		throw new Error(`tool ${name}: a parameter called 'tool' cannot sit beside the reply's own`);
	}
	return {
		type: 'object',
		additionalProperties: false,
		required: ['tool', ...(parameters.required ?? [])],
		properties: { tool: { const: name }, ...properties },
	};
}

/**
 * What a reply must be: a call to one of the `tools` (by name, with its parameters), or `{"steps":[…]}`. One branch
 * per tool and per verb of the whole `catalog`, never of one mind's kit or tools, so the schema is the same bytes for
 * every mind and think; the kit and the mind's own tools are checked once the reply is read. An arc nests through
 * `$defs`, so any depth costs the same few kilobytes. `command` is a step of the reply's own root only, and of a program
 * another runner runs from its start (a button's block, `arc_program`), never of another nested arc, so a grammar cannot
 * write one inside a loop or a law. An arc arg that constraints narrow (`law.arc`) has defs of
 * its own (`arc_in_law`, `step_in_law`). Each verb's steps are written once, a def of their own (`verb_say`) that every
 * such step def refers to, but for an `if`, whose arcs are where it stands, and a verb narrowed there; a step's `while`
 * is the general arc wherever the step stands, so it never makes a verb differ by place. A block with a direct list or parts of its own ({@link ArgConstraint.directSubverbs}) is a
 * place of its own, `arc_in_add_control`, holding only the verbs it lists, its parts' blocks named by their chain
 * (`arc_in_quest_all`) and a deciding arg's by its value (`arc_in_ask_type_choices`); below it the arcs are the general
 * ones. `think` is a step only of the arcs `explicitThinkAllowedInside` lists (`if.arc`): each has a def
 * of its own (`arc_think`, `arc_in_law_think`). It accepts all the validator does, and may accept more
 * (`depth`, `syntax`, and what a narrowed arc forbids in a block or `while` of its steps): a def per level of nesting,
 * or per place below a narrowed arc, would cost every verb's steps again for each, so how deep an Arc nests
 * (`MAX_ARC_DEPTH`) and what a narrowed arc's steps hold below it are the validator's to check, and how deep
 * `replyBreakdown`'s to stop as it is written.
 */
export function replySchema(catalog:VerbRegistry, tools:{ [property:string]:JsonSchema } = {}, explicitThinkAllowedInside = DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, choiceCount:ChoiceCount = { min: DEFAULT_MIN_CHOICES }):JsonSchema {
	const command = catalog.list().find((spec) => spec.name === 'command');
	const places = new Map<ArgPath, ArgConstraint>();
	for (const spec of catalog.list()) {
		for (const key of arcKeys(spec)) {
			const path:ArgPath = `${spec.name}.${key}`;
			const c = constraintAt(spec, key);
			if (c.directSubverbs || spec.args[key]?.parts) {
				continue;
			}
			if (c.subverbs || c.not || c.maxSteps !== undefined || narrowsAt(catalog.list(), path)) {
				places.set(path, c);
			}
		}
	}
	const nameOf = (path:ArgPath):string => path.replace(/\.arc$/, '').replace('.', '_');
	const allows = (spec:VerbSpec, { subverbs, not }:ArgConstraint):boolean => (subverbs?.includes(spec.name) ?? true) && !not?.includes(spec.name);
	const defs:{ [def:string]:JsonSchema } = {};
	const think = catalog.get('think');
	const arcRef:ArcRef = (path, here) => {
		const c = (path && places.get(path)) || {};
		const base = path && places.has(path) ? `arc_in_${nameOf(path)}` : 'arc';
		if (!think || !within(explicitThinkAllowedInside, here) || !allows(think, c)) {
			return ref(base);
		}
		defs[`${base}_think`] ??= { type: 'array', minItems: 1, ...(c.maxSteps === undefined ? {} : { maxItems: c.maxSteps }), items: { anyOf: [ref(base.replace(/^arc/, 'step')), ...verbSteps(think, { at: path, verbs: catalog, chain: think.name }, arcOf, choiceCount)] } };
		return ref(`${base}_think`);
	};
	// The chain a part's own blocks are named by: the block it is a part of, then its name.
	const chains = new Map<VerbSpec, string>();
	const blockRef = (spec:VerbSpec, key:string, told:{ readonly [arg:string]:string }, { verbs, chain }:StepPlace):JsonSchema | undefined => {
		const parts = spec.args[key]?.parts ?? {};
		const c = constraintAt(spec, key, undefined, told);
		const listed = c.directSubverbs ?? (Object.keys(parts).length > 0 ? Object.keys(parts) : undefined);
		if (!listed) {
			return undefined;
		}
		const name = `arc_in_${[chain, ...key === 'arc' ? [] : [key], ...Object.entries(told).flat()].join('_')}`;
		if (!defs[name]) {
			// Named before it is written, so a part's block that holds this one again refers to it.
			defs[name] = {};
			const inner = verbs.block(listed, parts);
			for (const part of inner.list().filter((one) => Object.hasOwn(parts, one.name) && !chains.has(one))) {
				chains.set(part, `${chain}_${part.name}`);
			}
			const here:ArgPath = `${spec.name}.${key}`;
			const items = listed.flatMap((verb) => inner.get(verb) ?? []).flatMap((one) => verbSteps(one, { at: here, verbs: inner, chain: chains.get(one) ?? one.name }, arcOf, choiceCount));
			defs[name] = { type: 'array', minItems: 1, ...(c.maxSteps === undefined ? {} : { maxItems: c.maxSteps }), items: { anyOf: items } };
		}
		return ref(name);
	};
	// A program another runner runs from its start (a button's block) holds what a reply's root does.
	let isProgramHeld = false;
	const arcOf:ArcOf = (spec, key, told, place) => {
		const here:ArgPath = `${spec.name}.${key}`;
		if (command && spec.args[key]?.isProgram) {
			isProgramHeld = true;
			return ref('arc_program');
		}
		if (key === WHILE_ARG) {
			return arcRef(undefined, here);
		}
		return spec.name === IF_VERB ? arcRef(place.at, here) : blockRef(spec, key, told, place) ?? arcRef(here, here);
	};
	// A verb's steps are the same wherever it stands, unless it is an `if` or narrows there: written once, as a def of their own.
	const stepsOf = (spec:VerbSpec, at?:ArgPath):JsonSchema[] => {
		if (spec.name === IF_VERB || (at && narrowsAt([spec], at))) {
			return verbSteps(spec, { at, verbs: catalog, chain: spec.name }, arcOf, choiceCount);
		}
		const name = `verb_${spec.name}`;
		if (!defs[name]) {
			const own = verbSteps(spec, { verbs: catalog, chain: spec.name }, arcOf, choiceCount);
			defs[name] = own.length === 1 ? own[0] : { anyOf: own };
		}
		return [ref(name)];
	};
	const stepAt = (at?:ArgPath, c:ArgConstraint = {}):JsonSchema => ({
		anyOf: [
			...catalog.list().filter((spec) => spec !== command && spec !== think && allows(spec, c)).flatMap((spec) => stepsOf(spec, at)),
			groupStep(arcRef(at)),
			TEST_STEP,
		],
	});
	const program:JsonSchema | undefined = command && { type: 'array', minItems: 1, items: { anyOf: [...verbSteps(command, { verbs: catalog, chain: command.name }, arcOf, choiceCount), ref('step')] } };
	const steps:JsonSchema = {
		type: 'object',
		additionalProperties: false,
		required: ['steps'],
		properties: { steps: program ?? ref('arc') },
	};
	defs.then = { type: 'string', enum: [...JOINS] };
	defs.arc = { type: 'array', minItems: 1, items: ref('step') };
	defs.step = stepAt();
	for (const [path, c] of places) {
		defs[`arc_in_${nameOf(path)}`] = { type: 'array', minItems: 1, ...(c.maxSteps === undefined ? {} : { maxItems: c.maxSteps }), items: ref(`step_in_${nameOf(path)}`) };
		defs[`step_in_${nameOf(path)}`] = stepAt(path, c);
	}
	if (program && isProgramHeld) {
		defs.arc_program = program;
	}
	const calls = Object.entries(tools).map(([name, parameters]) => toolReply(name, parameters));
	return calls.length === 0 ? { ...steps, $defs: defs } : { anyOf: [...calls, steps], $defs: defs };
}

/** The most steps a verdict holds, so a model that falls into repeating one step stops long before its token limit. */
const MAX_VERDICT_STEPS = 12;

/**
 * What a reply that only judges must be: `{"steps":[…]}` of `catalog`'s verbs and the `tools`, each step its verb
 * or tool and its own args alone: no nested arc, join, `let` or runtime arg. A tool is a step like a verb, so a model
 * that means a verdict is never steered into a call by the reply's first key.
 */
export function verdictSchema(catalog:VerbRegistry, tools:{ [property:string]:JsonSchema } = {}):JsonSchema {
	const steps = catalog.list().map((spec):JsonSchema => {
		const args = Object.entries(spec.args).map(([key, arg]) => ({ key, kind: arg.kind, isRequired: !isOptional(arg) }));
		return {
			type: 'object',
			additionalProperties: false,
			required: ['verb', ...args.filter(({ isRequired }) => isRequired).map(({ key }) => key)],
			properties: { verb: { const: spec.name }, ...Object.fromEntries(args.map(({ key, kind }) => [key, argSchema(kind, constraintAt(spec, key), {})])) },
		};
	});
	const calls = Object.entries(tools).map(([name, parameters]) => toolStep(name, parameters));
	return { type: 'object', additionalProperties: false, required: ['steps'], properties: { steps: { type: 'array', minItems: 1, maxItems: MAX_VERDICT_STEPS, items: { anyOf: [...steps, ...calls] } } } };
}

/** One tool called as a step: `{"verb":"screenshot","from":"west"}`. The tool's own parameters sit beside `verb`. */
function toolStep(name:string, parameters:JsonSchema):JsonSchema {
	const properties = parameters.properties ?? {};
	if ('verb' in properties) {
		throw new Error(`tool ${name}: a parameter called 'verb' cannot sit beside the step's own`);
	}
	return { type: 'object', additionalProperties: false, required: ['verb', ...(parameters.required ?? [])], properties: { verb: { const: name }, ...properties } };
}

/**
 * The names a help line may write out as code: `specs`, and the parts of their blocks. A part is no verb a kit grants, so
 * a clause that writes one out is left out, as one that names a verb the kit lacks is.
 */
function namesOf(specs:readonly VerbSpec[]):string[] {
	return [...specs, ...partsIn(specs)].map((spec) => spec.name);
}

/** Built-in tools a help line might name. A line may name one only when this thought offers it. */
const DOC_TOOLS = ['recall', 'observe', 'earshot', 'see_map'];

/** Whether `piece` names a verb or tool other than `self` that `allowed` does not grant. */
function mentionsUnavailable(piece:string, self:string, allowed:ReadonlySet<string>, names:readonly string[]):boolean {
	for (const name of names) {
		if (name === self || allowed.has(name)) {
			continue;
		}
		if (namesInCode(piece, name)) {
			return true;
		}
	}
	return false;
}

/**
 * Whether `piece` names `name` as code: `name(`, `name=` or `` `name` ``. A verb named after an English word (`say`,
 * `read`, `leave`) is never read out of plain prose.
 */
function namesInCode(piece:string, name:string):boolean {
	const word = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?<![A-Za-z0-9_])${word}(?=[(=])|\`${word}\``).test(piece);
}

/**
 * Documentation of `self` (a verb help line or a tool description). Sentences and `;` clauses that name some other
 * registered verb or tool as code (`name(`, `name=` or `` `name` ``) are dropped unless that name is available:
 * registered, and in this persona's kit or offered this thought.
 */
export function docsFor(text:string, self:string, allowed:ReadonlySet<string>, catalog:readonly string[]):string {
	const names = uniq([...catalog, ...DOC_TOOLS]);
	const kept = text.split(/(?<=[.;])\s+/).filter((piece) => piece.trim() !== '' && !mentionsUnavailable(piece, self, allowed, names));
	// A clause dropped from the end takes the `;` before it along.
	return kept.join(' ').replace(/\s+/g, ' ').trim().replace(/;$/, '');
}

/** What constraints say of `spec`'s args, in its help line: `seconds at most 10 inside a law`. Only verbs in `allowed` are named. */
function constraintsHelp(spec:VerbSpec, allowed:ReadonlySet<string>):string {
	const shown = (verbs:readonly string[]):string[] => verbs.filter((verb) => allowed.has(verb));
	const inside = Object.entries(spec.whenInside ?? {}).filter(([path]) => path.startsWith('*.') || allowed.has(path.slice(0, path.indexOf('.'))));
	return [
		...Object.entries(spec.args).map(([key, c]) => constraintHelp(key, c, shown)),
		...inside.flatMap(([path, args]) => Object.entries(args).map(([key, c]) => constraintHelp(key, c, shown)).filter(Boolean).map((text) => `${text} ${insideOf(path)}`)),
	].filter(Boolean).join('; ');
}

/**
 * `docs` with each arg of `spec` by what it means and its examples, for a verb whose signature is left out of the list:
 * `as spawn(kind, name=value, …) with from=…; …. e.g. …`. An arg that means what it meant for a verb earlier in the
 * list (`told`, which this adds to) is named after that verb's instead, a run of them at once: `spawn's from, toward
 * and in`.
 */
function meaningsHelp(spec:VerbSpec, docs:string, told:Map<string, string>):string {
	const required = Object.entries(spec.args).filter(([, arg]) => !isOptional(arg)).map(([key]) => key);
	const runs:{ verb?:string; parts:string[] }[] = [];
	for (const [key, meaning] of Object.entries(spec.meanings ?? {})) {
		const said = `${key}=${meaning}`;
		const verb = told.get(said);
		told.set(said, verb ?? spec.name);
		const last = runs.at(-1);
		if (verb && last?.verb === verb) {
			last.parts.push(key);
			continue;
		}
		runs.push(verb ? { verb, parts: [key] } : { parts: [said] });
	}
	const means = runs.map((run) => (run.verb ? `${run.verb}'s ${joinAnd(run.parts)}` : run.parts[0])).join('; ');
	const examples = spec.examples?.length ? `. e.g. ${spec.examples.join('; ')}` : '';
	return [docs, `as ${spec.name}(${[...required, 'name=value, …'].join(', ')}) with ${means}${examples}`].filter(Boolean).join(', ');
}

/**
 * `spec`'s line in the verb list; `think`'s says where it goes, `explicitThinkAllowedInside`. `told` holds the arg
 * meanings the verbs before it in the list gave, and gets its own.
 */
function formatVerbHelp(spec:VerbSpec, allowed:ReadonlySet<string>, catalog:readonly string[], stockHelp:boolean, explicitThinkAllowedInside:readonly ArgPath[], told:Map<string, string>):string {
	const docs = spec.help && (stockHelp || !isStockHelp(spec)) ? docsFor(spec.help, spec.name, allowed, catalog) : '';
	const help = [spec.name === 'think' && placesHelp(explicitThinkAllowedInside, allowed), ...spec.meanings ? [meaningsHelp(spec, docs, told)] : [docs, constraintsHelp(spec, allowed)]].filter(Boolean).join('; ');
	if (spec.name === CHOOSE_VERB) {
		return help ? `${spec.name}(goal, name=arc, …) — ${help}` : `${spec.name}(goal, name=arc, …)`;
	}
	const parts = spec.meanings ? [] : Object.entries(spec.args).map(([k, arg]) => (isOptional(arg) ? `${k}?` : k));
	const base = parts.length === 0 ? spec.name : `${spec.name}(${parts.join(', ')})`;
	return help ? `${base} — ${help}` : base;
}

/** Whether `spec`'s help is the library's own for that verb, which a model trained on ArcDirector's prompts knows. */
function isStockHelp(spec:VerbSpec):boolean {
	const stock:{ [verb:string]:VerbDef } = { ...STOCK_VERB_DEFS, ...STOCK_COLLECTIVE_VERB_DEFS };
	return spec.help === stock[spec.name]?.help;
}

/** Options of {@link verbHelp}: without `stockHelp`, a stock verb's own help is left out. */
interface VerbHelpOptions {
	stockHelp?:boolean;
	explicitThinkAllowedInside?:readonly ArgPath[];
}

/**
 * A verb named in the names-only line, with the words each arg takes from a fixed set (`emote(action=pray|kneel)`): a
 * model that only names a verb would not know them, and guesses another (a prayer said rather than shown).
 */
function nameWithWords(spec:VerbSpec):string {
	const words = Object.keys(spec.args).flatMap((key) => {
		const { names } = constraintAt(spec, key);
		return names?.length ? [`${key}=${names.join('|')}`] : [];
	});
	return words.length > 0 ? `${spec.name}(${words.join(', ')})` : spec.name;
}

/**
 * Every verb of `registry` with its args and help, and in a collective or a gamemaster the verbs only those it commands
 * run, in the arcs it gives them. Those are named ({@link nameWithWords}) where `recall` is offered, which reads their help
 * ({@link nestedVerbHelp}), so a prompt does not carry the help of verbs it rarely writes. Without `stockHelp`, a stock
 * verb's own help is left out: a compact prompt keeps only what this game says.
 */
export function verbHelp(registry:VerbRegistry, tools:readonly string[] = [], options:VerbHelpOptions = {}):string {
	const catalog = [...namesOf(registry.nested().list()), ...tools];
	const own = new Set([...registry.list().map((spec) => spec.name), ...tools]);
	const told = new Map<string, string>();
	const kit = registry.list().map((spec) => formatVerbHelp(spec, own, catalog, options.stockHelp ?? true, options.explicitThinkAllowedInside ?? DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, told)).join(', ');
	const extras = nestedExtras(registry);
	if (extras.length === 0) {
		return kit;
	}
	if (tools.includes('recall')) {
		return `${kit}. Verbs your characters run (in the arcs you give them): ${extras.map(nameWithWords).join(', ')}; recall one by name to read how it works`;
	}
	return `${kit}. Nested arc verbs: ${extras.map((spec) => nestedLine(registry, spec, tools, options, told)).join(', ')}`;
}

/**
 * The help of each verb only those `registry`'s mind commands run that `query` names, else of every such verb where
 * it asks for verbs: what `recall` answers, as {@link verbHelp} would have said it. Empty when it names none.
 */
export function nestedVerbHelp(registry:VerbRegistry, query:string, tools:readonly string[] = []):string[] {
	const extras = nestedExtras(registry);
	const words = new Set(query.toLowerCase().split(/[^a-z_]+/));
	const named = extras.filter((spec) => words.has(spec.name));
	const asked = named.length > 0 ? named : words.has('verbs') || words.has('verb') ? extras : [];
	return asked.map((spec) => nestedLine(registry, spec, tools, {}, new Map()));
}

/** The verbs nested arcs may use that `registry` does not run itself. `choose` reaches a collective's characters only when its own kit grants it, so it is never one. */
function nestedExtras(registry:VerbRegistry):VerbSpec[] {
	const nested = registry.nested();
	if (!registry.has('command') || nested === registry) {
		return [];
	}
	return nested.list().filter((spec) => !registry.has(spec.name) && spec.name !== CHOOSE_VERB);
}

/** `spec`'s line among the nested verbs: its help may name any verb nested arcs use, not a tool this thought does not offer. */
function nestedLine(registry:VerbRegistry, spec:VerbSpec, tools:readonly string[], options:VerbHelpOptions, told:Map<string, string>):string {
	const nested = registry.nested().list().map((one) => one.name);
	const allowed = new Set([...nested.filter((name) => name !== CHOOSE_VERB), ...tools]);
	return formatVerbHelp(spec, allowed, [...namesOf(registry.nested().list()), ...tools], options.stockHelp ?? true, options.explicitThinkAllowedInside ?? DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, told);
}
