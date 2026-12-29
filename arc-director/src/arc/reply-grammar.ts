import type { JsonSchema } from '../json.js';
import { QUERY_NAMES, QUERY_PREFIXES } from './arc-parse.js';
import { choiceRange, DEFAULT_MIN_CHOICES, type ChoiceCount } from './choose.js';
import { constraintAt, within, type ArgPath } from './constraints.js';
import { argBase, argKinds, CHOOSE_VERB, IF_VERB, WHILE_ARG, type VerbRegistry, type VerbSpec } from './stock-verbs.js';
import { DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE } from './validate.js';
import { getOrAdd } from '../utils/collections.js';

/**
 * The rules every reply grammar holds, whatever its catalog: how statements join and nest, and each kind of value. A
 * value of the watch language (`expr`) is any text with its brackets and quotes closed, ending at the `,` or `)` that
 * ends its arg; a quoted string may hold `{…}` holes with quotes of their own, and a `{` no `}` closes is a brace of
 * its text (`"Oh no :{"`). A statement that tests joins its values
 * by the operators the reader reads there, a sentence's `is` not among them; a word operator (`in`) stands apart by a
 * space, so no name splits around one (`Bram.examine(Well)` is no `Bram.exam in e(Well)`). A query alone calls a
 * query, so neither a tool's name with brackets (`recall[query="Salt"]`) nor prose run together by dots
 * (`I.have.ten.gold`) is a test. White space, a name and an unquoted word are bounded (a name or word to 64
 * characters), so a model cannot fall into writing one forever.
 */
const VALUE_RULES = String.raw`join ::= gap ("&&" | "||" | ";") gap | nl
let ::= "let " name ("." name)* sp "=" sp
bind ::= let expr
during ::= sp "while" sp (step | block)
group ::= "(" sp seq sp ")" | block
block ::= "{" gap seq gap "}"
test ::= "!" probe (op operand)* | probe (op operand)+ | query
probe ::= qname tail+ | name "." name tail*
query ::= ((qname ("(" inner ")")? link* | name ("." name link*)?) "." qname | qname) "(" inner ")" qtail*
link ::= "." name | "[" inner "]"
qtail ::= "." name | "." qname "(" inner ")" | "[" inner "]"
op ::= sp ("==" | "!=" | "<=" | ">=" | "<" | ">" | "+" | "-" | "*" | "/" | "%") sp | blank "in" blank
operand ::= number | string | bool | "!"? name tail*
name ::= [A-Za-z_] [A-Za-z0-9_]{0,63}
tail ::= "." name | "(" inner ")" | "[" inner "]"
number ::= "-"? [0-9]+ ("." [0-9]+)? ("s" | "min" | "h")?
bool ::= "true" | "false"
string ::= "\"" ([^"\\\n{] | "\\" [^\n] | "{" inner "}")* ("{" ([^"\\\n}] | "\\" [^\n])*)? "\""
word ::= [^ \t\n,"'(){}\[\]:;=]{1,64}
text ::= string | word
prose ::= string (sp "+" sp operand)*
quoted ::= "\"" ([^"\\\n(] | "\\" [^\n] | "(" inner ")")* "\""
code ::= "!"? operand ((op | blank "is" blank) operand)*
id ::= string | word tail*
list ::= "[" sp (string (cm string)*)? sp "]" | string
bundle ::= "{" sp (pair (cm pair)*)? sp "}"
pair ::= (string | name) sp ":" sp "-"? [0-9]+ ("." [0-9]+)?
expr ::= item+
item ::= [^()\[\]{}"',;\n] | string | "'" [^'\n]* "'" | "(" inner ")" | "[" inner "]" | "{" inner "}"
inner ::= (item | "," | ";")*
cm ::= sp "," sp
sp ::= [ \t]{0,4}
blank ::= [ \t]{1,4}
gap ::= sp ("\n" [ \t\n]{0,12})?
nl ::= sp "\n" [ \t\n]{0,12}
ws ::= [ \t\n]{0,8}`;

/** The rule a value of each kind of arg follows (by its kind without `?`): an arc is a block or `( … )`, prose a quoted line that values may be joined on to with `+`, and any other kind is text. */
const KIND_RULES:{ readonly [kind:string]:string } = {
	id: 'id',
	number: 'number',
	duration: '(number | bool)',
	bool: 'bool',
	scalar: '(number | bool | text)',
	text: 'prose',
	'string[]': 'list',
	bundle: 'bundle',
	watch: 'expr',
	expr: 'expr',
};

/** Kinds whose fixed word list ({@link ArgConstraint.names}) is all a value may be. */
const WORD_KINDS:ReadonlySet<string> = new Set(['id', 'string', 'text', 'law', 'scalar']);

/**
 * A tool parameter's value by its JSON schema type; any other, a string too, is a quoted line, whose brackets may hold
 * quotes of their own (`"count(others.filter("Guard"))"`), or code as it is written (`count(others)`).
 */
const TOOL_TYPES:{ readonly [type:string]:string } = { number: 'number', integer: 'number', boolean: 'bool' };

/** What a word may be written bare as, unquoted: what `formatArg` writes bare. */
const BARE = /^[^\s,"'(){}[\]:;=]+$/;

/** What an id may be written as unquoted, and so be the name a call is written by: `sob("Why me!")`. */
const CALLABLE = /^[A-Za-z_]\w*$/;

/** `text` as a GBNF literal. */
function lit(text:string):string {
	return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

/** `name` as a part of a rule name: GBNF names hold letters, digits and dashes only. */
function slug(name:string):string {
	return name.replace(/[^A-Za-z0-9]+/g, '-');
}

/** Each of `names` as it may be written: bare where it can be, and quoted. */
function wordsOf(names:readonly string[]):string {
	return names.flatMap((name) => (BARE.test(name) ? [lit(name), lit(JSON.stringify(name))] : [lit(JSON.stringify(name))])).join(' | ');
}

/** `first`, then each of `rest` as it may follow: `a (cm b (cm c)?)?`. */
function inOrder(values:readonly string[]):string {
	return values.reduceRight((after, value) => (after ? `${value} (cm ${after})?` : value), '');
}

/** The arg list of a call: `positional`, in order and each after the one before, then `named` in any order; or `named` alone. */
function argList(positional:readonly string[], named:string):string {
	return positional.length === 0 ? `${named} (cm ${named})*` : `${inOrder(positional)} (cm ${named})* | ${named} (cm ${named})*`;
}

/** A block of `seq`'s statements, in braces. */
function braced(seq:string):string {
	return `"{" gap ${seq} gap "}"`;
}

/**
 * The GBNF rules a reply in Arc text follows, from its rule `reply`: one of the `tools` called alone, or an Arc of
 * `catalog`'s verbs. A provider adds the `root` rule that leads to it (`root ::= reply`). It holds what a model gets
 * wrong in form: every bracket and quote closed, each step a verb of the catalog (`if`, `choose`, a group, a query or
 * `let name = value`; a query alone calls queries only, since the reader takes `Wolf.attack()` for `attack(Wolf)`), each verb's own arg names, each arg's value by its kind (a number, `{"ItemA":2}`, a quoted line, `"I have " + n`,
 * a fixed word), a body in braces only on a verb that takes one, a verb marked {@link VerbDef.isRootOnly} at the root
 * only, `think` only in the arcs `explicitThinkAllowedInside` lists, a block's parts in that block only (and in the
 * blocks of its parts), and `choiceCount` choices in a `choose`. A verb's args up to its first arc may be written in
 * order without names. With `def` in the catalog (a gamemaster's), a call to a macro it defines is held to its brackets
 * only, since the grammar is written before the macro is. It leaves to the validator what it cannot say without a rule
 * per place or per name: names of people and things, the watch language inside a value, required args, an arg given
 * twice, how deep an Arc nests, and narrowing by place (`subverbs`, `not`, `maxSteps`, `whenInside`, `whenArgIs`,
 * `min` / `max`). It accepts what `formatArc` and `formatArcBlocks` write of an Arc the validator accepts, so every
 * example a prompt shows reads under it. It is the same text for every mind with the same catalog and tools, whatever
 * it sees.
 */
export function replyGrammar(catalog:VerbRegistry, tools:{ [name:string]:JsonSchema } = {}, explicitThinkAllowedInside:readonly ArgPath[] = DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, choiceCount:ChoiceCount = { min: DEFAULT_MIN_CHOICES }):string {
	const choices = choiceRange(choiceCount);
	const rules = new Map<string, string>();
	const specs = catalog.list();
	const think = catalog.get('think');
	const rootOnly = specs.filter((spec) => spec.isRootOnly);
	/** Whether `think` may stand directly in the arc at `path`. */
	const thinksIn = (path:ArgPath):boolean => !!think && within(explicitThinkAllowedInside, path);
	/** Where each part of a block is written from: its path (the verb, the arc arg and the part's name) and the registry its own blocks find their parts in. */
	const partsAt = new Map<VerbSpec, { path:readonly string[]; verbs:VerbRegistry }>();
	/** Each rule's name by what it is a rule of, and every name given. */
	const names = new Map<string, string>();
	const taken = new Set<string>();

	/** The name of rule `kind` (`v` a step, `n` its args by name, …) of what `path` leads to (`quest`, `arc`, `step`): readable, and no other rule's. */
	const ruleName = (kind:string, path:readonly string[]):string => getOrAdd(names, JSON.stringify([kind, ...path]), () => {
		const base = `${kind}-${path.filter((part) => part !== 'arc').map(slug).join('-')}`;
		let name = base;
		for (let n = 2; taken.has(name); n++) {
			name = `${base}-${n}`;
		}
		taken.add(name);
		return name;
	});

	/** The statements a block of its own lists ({@link ArgConstraint.directSubverbs}, {@link ArgSpec.parts}) hold, by its rule; none for any other. */
	const partsSeq = (spec:VerbSpec, key:string, path:readonly string[], verbs:VerbRegistry):string | undefined => {
		const parts = spec.args[key]?.parts ?? {};
		const listed = constraintAt(spec, key).directSubverbs ?? (Object.keys(parts).length > 0 ? Object.keys(parts) : undefined);
		if (!listed) {
			return undefined;
		}
		const seq = ruleName('s', [...path, key]);
		if (!rules.has(seq)) {
			const stmt = ruleName('st', [...path, key]);
			// Named before it is written, so a part's block that holds this one again refers to it.
			rules.set(seq, `${stmt} (join ${stmt})*`);
			const inner = verbs.block(listed, parts);
			for (const name of Object.keys(parts)) {
				const part = inner.get(name)!;
				if (!partsAt.has(part)) {
					partsAt.set(part, { path: [...path, key, name], verbs: inner });
				}
			}
			const alts = listed.flatMap((verb) => inner.get(verb) ?? []).map((one) => {
				const at = partsAt.get(one);
				return at ? verbRule(one, at.path, at.verbs) : verbRule(one, [one.name], catalog);
			});
			rules.set(stmt, `let? (${alts.join(' | ')}) during* | bind`);
		}
		return seq;
	};

	/** The rule of the statements `spec`'s arc arg `key` holds, written in the verb `path` leads to. */
	const seqOf = (spec:VerbSpec, key:string, path:readonly string[], verbs:VerbRegistry):string => {
		if (spec.args[key]?.isProgram && rootOnly.length > 0) {
			return 'program';
		}
		return partsSeq(spec, key, path, verbs) ?? (thinksIn(`${spec.name}.${key}`) ? 'tseq' : 'seq');
	};

	/** The value of `spec`'s arg `key`, of kind `kind`. */
	const valueOf = (spec:VerbSpec, key:string, kind:string, path:readonly string[], verbs:VerbRegistry):string => {
		const base = argBase(kind);
		if (base === 'arc') {
			return `"(" sp ${seqOf(spec, key, path, verbs)} sp ")"`;
		}
		const { names: words } = constraintAt(spec, key);
		if (words?.length && WORD_KINDS.has(base)) {
			const rule = ruleName('w', [...path, key]);
			rules.set(rule, wordsOf(words));
			return rule;
		}
		return KIND_RULES[base] ?? 'text';
	};

	/** The rule of a step of `spec`, named after `path`, made once. */
	function verbRule(spec:VerbSpec, path:readonly string[], verbs:VerbRegistry):string {
		const rule = ruleName('v', path);
		if (rules.has(rule)) {
			return rule;
		}
		rules.set(rule, '');
		rules.set(rule, spec.name === IF_VERB ? ifRule() : spec.name === CHOOSE_VERB ? chooseRule() : spec.name === 'def' ? defRule(spec, path, verbs) : callRule(spec, path, verbs));
		return rule;
	}

	/** `if (cond) { … }`, then `else { … }` or `else if …`. */
	const ifRule = ():string => {
		const then = thinksIn(`${IF_VERB}.arc`) ? 'tseq' : 'seq';
		const otherwise = thinksIn(`${IF_VERB}.else`) ? 'tseq' : 'seq';
		return `"if" sp "(" inner ")" sp ${braced(then)} (gap "else" sp (${braced(otherwise)} | ${ruleName('v', [IF_VERB])}))?`;
	};

	/** `choose("goal") { name: step … }`: the game's fewest to most choices, a line each or `;` between, a name before each or none. */
	const chooseRule = ():string => {
		const isThought = thinksIn(`${CHOOSE_VERB}.arc`);
		const stmt = isThought ? 'tstmt' : 'stmt';
		const { min, max } = choices;
		// A server expands a bounded repeat rule by rule: past a handful, the validator holds the most.
		const more = max === undefined || max > 16 ? `{${min - 1},}` : `{${min - 1},${max - 1}}`;
		rules.set('choice', `(name ":" sp)? (${braced(isThought ? 'tseq' : 'seq')} | ${stmt} (sp ("&&" | "||") gap ${stmt})*)`);
		return `"choose" ("(" sp string sp ")")? sp "{" gap choice ((sp ";" gap | nl) choice)${more} gap "}"`;
	};

	/** `def fetch(item) { … }`, or `def threats = …`. */
	const defRule = (spec:VerbSpec, path:readonly string[], verbs:VerbRegistry):string => `"def " name ("(" sp (name (cm name)*)? sp ")")? (sp ${braced(seqOf(spec, 'arc', path, verbs))} | sp "=" sp expr)`;

	/**
	 * `verb(…)` for any other verb: its args up to its first arc in order, or each by name, then its first arc as its
	 * body; a verb with a {@link VerbDef.shorthandArg} may be called by any of its words instead.
	 */
	const callRule = (spec:VerbSpec, path:readonly string[], verbs:VerbRegistry):string => {
		const kinds = argKinds(spec);
		const keys = Object.keys(kinds).filter((key) => key !== WHILE_ARG);
		const body = keys.find((key) => argBase(kinds[key]) === 'arc');
		const own = Object.keys(spec.args);
		const firstArc = own.findIndex((key) => argBase(spec.args[key].kind) === 'arc');
		const positional = (firstArc < 0 ? own : own.slice(0, firstArc)).map((key) => valueOf(spec, key, kinds[key], path, verbs));
		const namedRule = ruleName('n', path);
		rules.set(namedRule, keys.filter((key) => key !== body).map((key) => `${lit(`${key}=`)} ${valueOf(spec, key, kinds[key], path, verbs)}`).join(' | '));
		const argsRule = ruleName('a', path);
		rules.set(argsRule, argList(positional, namedRule));
		const words = spec.shorthandArg ? (constraintAt(spec, spec.shorthandArg).names ?? []).filter((word) => CALLABLE.test(word) && word !== spec.name) : [];
		const open = words.length === 0 ? lit(`${spec.name}(`) : `(${[spec.name, ...words].map(lit).join(' | ')}) "("`;
		const call = `${open} ${argsRule}? ")"`;
		if (!body) {
			return call;
		}
		const block = braced(seqOf(spec, body, path, verbs));
		const bare = words.length === 0 ? lit(spec.name) : `(${[spec.name, ...words].map(lit).join(' | ')})`;
		return argBase(kinds[body]) === kinds[body]
			? `${bare} ("(" ${argsRule}? ")")? sp ${block}`
			: `${call} (sp ${block})? | ${bare} sp ${block}`;
	};

	/** `recall(query="Salt")`: its first required parameter may be written alone, ahead of the rest by name. */
	const toolRule = (name:string, { properties = {}, required = [] }:JsonSchema):string => {
		const rule = ruleName('t', [name]);
		const value = (schema:JsonSchema):string => (schema.enum ? `(${wordsOf(schema.enum.map(String))})` : TOOL_TYPES[String(schema.type)] ?? '(quoted | code)');
		const keys = Object.keys(properties);
		if (keys.length === 0) {
			rules.set(rule, lit(`${name}()`));
			return rule;
		}
		const first = required[0] ?? keys[0];
		const named = ruleName('ta', [name]);
		rules.set(named, keys.map((key) => `${lit(`${key}=`)} ${value(properties[key])}`).join(' | '));
		rules.set(rule, `${lit(`${name}(`)} (${argList([value(properties[first])], named)})? ")"`);
		return rule;
	};

	const steps = specs.filter((spec) => !spec.isRootOnly && spec !== think).map((spec) => verbRule(spec, [spec.name], catalog));
	const rootSteps = rootOnly.map((spec) => verbRule(spec, [spec.name], catalog));
	const thought = think && verbRule(think, [think.name], catalog);
	const calls = Object.entries(tools).map(([name, parameters]) => toolRule(name, parameters));
	const hasDef = specs.some((spec) => spec.name === 'def');
	const head = [
		`reply ::= ws (${[...calls.length > 0 ? ['tool'] : [], 'program'].join(' | ')}) ws`,
		...calls.length > 0 ? [`tool ::= ${calls.join(' | ')}`] : [],
		rootSteps.length > 0 ? 'program ::= rstmt (join rstmt)*' : 'program ::= seq',
		...rootSteps.length > 0 ? ['rstmt ::= let? (step | rootonly) during* | bind', `rootonly ::= ${rootSteps.join(' | ')}`] : [],
		'seq ::= stmt (join stmt)*',
		'stmt ::= let? step during* | bind',
		...thought ? ['tseq ::= tstmt (join tstmt)*', `tstmt ::= let? (step | ${thought}) during* | bind`] : [],
		`step ::= ${[...steps, 'group', 'test', ...hasDef ? ['macro'] : []].join(' | ')}`,
		...hasDef ? ['macro ::= name "(" inner ")"'] : [],
		`qname ::= ${[...QUERY_NAMES].map(lit).join(' | ')} | (${QUERY_PREFIXES.map(lit).join(' | ')}) [A-Z] [A-Za-z0-9_]{0,63}`,
	];
	const made = [...rules].map(([name, body]) => `${name} ::= ${body}`);
	return `${[...head, ...made, VALUE_RULES].join('\n')}\n`;
}
