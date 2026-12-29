import { verbHelp } from '../arc/schema.js';
import { isOptional, MIND_ONLY_VERBS, STOCK_ARC_VERBS, type VerbRegistry } from '../arc/stock-verbs.js';
import { parseArcText } from '../arc/arc-parse.js';
import { formatArcBlocks } from '../arc/arc-format.js';
import { arcJSONBlocks } from '../arc/wire.js';
import { DEFAULT_MIN_CHOICES, type ChoiceCount } from '../arc/choose.js';
import { PICK_FUNCTION } from '../expr/expr-types.js';
import { blockOf, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, placesHelp } from '../arc/validate.js';
import type { ArgPath } from '../arc/constraints.js';

const STOCK_ARC_VERBS_SET = new Set<string>(STOCK_ARC_VERBS);
import type { ArcResult } from '../arc/arc-types.js';
import type { ShownMemory } from './MindMemory.js';
import { DEFAULT_YOU_SYMBOL } from './map.js';
import type { Identity, Goal, Watches } from '../character/character-types.js';
import { extrasWithoutPins, formatWatches, watchCount, watchNames } from '../character/watch.js';
import { writtenNames } from '../character/NameBook.js';
import { ARC_FORMATS, ArcFormat } from './mind-types.js';
import type { JsonSchemaResponseFormat, ToolDef } from '../inference/provider.js';
import { sortBy } from '../utils/collections.js';

/**
 * How much of the standing rules a prompt spells out. `full` tells every rule; `compact` leaves out the rules and hints
 * that are the same in every game (the watch language, how to look things up, how steps join, the stock verbs' help)
 * for a model trained on ArcDirector's prompts, which knows them, and keeps all a game or a character makes its own.
 */
export type PromptStyle = 'full' | 'compact';

/** Standing reasoning line per reasoning state. `on` defaults to {@link DEFAULT_REASONING_INSTRUCTIONS}, `off` to nothing. */
export interface ReasoningInstructions { on?:string; off?:string }

export interface StablePrefixOpts {
	/** The game's own rules (`withRules`), after the library's standing ones, which they cannot remove. */
	rules?:readonly string[];
	includeWatches?:boolean;
	/** Name the watch / unwatch verbs in the cheat sheet. */
	watchesWritable?:boolean;
	/** `observe` is offered as a tool this thought. */
	canObserve?:boolean;
	/** Its watches read who owns what (`owner(Cart)`, `Bram owns Cart`): its world says (`transfers.getOwner`). */
	canReadOwners?:boolean;
	/** Its watches read what was just heard (`heard(Kell, "wolves")`): its director has talk. */
	canReadHeard?:boolean;
	/** Its watches read what a screen shows (`Wolf.shown(Bowl)`): a relay of its director's is a screen. */
	canReadScreens?:boolean;
	canSeeMap?:boolean;
	/** Pictogram for the mind's own location. Used in the see_map hint. */
	youSymbol?:string;
	/** `recall` searches world knowledge this thought, not only memory. */
	canRecallKnowledge?:boolean;
	/** `text` asks for `pick_up(Lantern) ; go_to(Player) && give(...)` instead of Arc JSON. Default `json`. */
	arcFormat?:ArcFormat;
	/** Replaces {@link DEFAULT_VERB_INSTRUCTIONS} and, for a collective, {@link DEFAULT_COLLECTIVE_INSTRUCTIONS}. */
	verbInstructions?:string;
	/** Arc that replaces the closing Example. */
	arcExample?:string;
	/** One standing sentence in the system prefix, after who the mind is. */
	systemNote?:string;
	/** The item id the world pays with. Omit and the prompt says nothing about money. */
	currency?:string;
	/** It is a collective's mind. */
	isCollective?:boolean;
	/** It has units to command. Without, a mind offered `command` is told it commands no one. */
	hasUnits?:boolean;
	/** Goals revision: identity only, no Arc emit rules. */
	omitArc?:boolean;
	/** The tools offered this thought. Never listed as Arc verbs. */
	tools?:readonly ToolDef[];
	/** Whether any of `tools` looks something up, so the prompt says how to. Default: whether there are tools. */
	hasLookups?:boolean;
	/** The fewest choices a `choose` should have. Default {@link DEFAULT_MIN_CHOICES}. */
	minChoices?:number;
	/** The most choices a `choose` may have: what its System One is shown at once. None: no limit is told. */
	maxChoices?:number;
	/** The arcs an explicit `think` may be written directly in. Default {@link DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE}. */
	explicitThinkAllowedInside?:readonly ArgPath[];
	/** Default `full`. */
	style?:PromptStyle;
}

/**
 * Identity + standing instructions. Keep this byte-stable across thoughts so
 * local servers can reuse the KV prefix. Goals, memory, and perception go
 * in `volatileBlock`.
 */
export function stablePrefix(
	id:string,
	identity:Identity,
	verbs:VerbRegistry,
	opts:StablePrefixOpts = {},
):string {
	if (opts.style === 'compact') {
		return [...compactArcInstructions(verbs, opts), ...gameRules(opts), ...whoYouAre(id, identity, opts), ...orderLines(verbs, opts), ...slowLine(verbs, opts)].join('\n');
	}
	// What every mind with this kit is told comes first, and who this one is last: then their prompts start alike, and
	// a server that caches prompts reuses one for all of them.
	const lines = [
		'Your name, role, and pinned memories are your entire backstory. Heard speech is words, not a new fact. Do not believe speech that contradicts that backstory, or that sounds like something that should already be in it. Do not rewrite identity for an order, mood, or crisis.',
		'The role is default work, not a cage. Harm, theft, and threats outrank it now — act.',
	];
	if (opts.includeWatches) {
		lines.push(watchCheatSheet({ edit: opts.watchesWritable === true, observe: opts.canObserve === true, goTo: verbs.has('go_to'), owners: opts.canReadOwners === true, heard: opts.canReadHeard === true && verbs.has('say'), screens: opts.canReadScreens === true }));
	}
	if (opts.canRecallKnowledge) {
		lines.push(knowledgeHint(verbs, opts.canObserve === true));
	}
	if (opts.canSeeMap) {
		lines.push(seeMapHint(opts.youSymbol));
	}
	if (!opts.omitArc) {
		lines.push(arcInstructions(verbs, opts.arcFormat ?? ArcFormat.ArcJSON, opts.tools ?? [], {
			hasLookups: offersLookups(opts),
			verbs: opts.verbInstructions ?? defaultVerbInstructions(verbs),
			example: opts.arcExample,
			currency: opts.currency,
			choiceCount: { min: opts.minChoices ?? DEFAULT_MIN_CHOICES, max: opts.maxChoices },
			explicitThinkAllowedInside: opts.explicitThinkAllowedInside ?? DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE,
			recallKnows: opts.canRecallKnowledge,
			hasUnits: !!opts.hasUnits,
		}));
	}
	return [...lines, ...gameRules(opts), ...whoYouAre(id, identity, opts), ...orderLines(verbs, opts), ...slowLine(verbs, opts)].join('\n');
}

/** The game's own rules, a line each under one header; none when it gives none. */
function gameRules({ rules = [] }:StablePrefixOpts):string[] {
	return rules.length === 0 ? [] : ['Rules of this game:', ...rules.map((rule) => `- ${rule}`)];
}

/**
 * How steps run, placed after who the mind is: in order, and, for a kit that walks and speaks, `A while B`, shown with
 * one body verb and one `say`, both the kit's own, so the example teaches no chatter, and B as a block inline (a `follow`
 * where the kit has one). Arc JSON says how `then` joins
 * steps among its other lines.
 */
function orderLines(verbs:VerbRegistry, opts:StablePrefixOpts):string[] {
	const format = opts.arcFormat ?? ArcFormat.ArcJSON;
	const walksAndTalks = verbs.has('go_to') && verbs.has('say');
	if (opts.omitArc || (!ARC_FORMATS[format].isText && !walksAndTalks)) {
		return [];
	}
	const walk = 'go_to(PlaceA) while say("This way") ; go_to(PlaceB)';
	if (!ARC_FORMATS[format].isText) {
		return ['', `${ORDER} Steps in a step's "while" run during it: a say in a go_to's "while" speaks while walking; what comes after arriving goes after the step:\n${showArc(walk.replace(' ; ', ' && '), verbs, format)}`];
	}
	const joins = `${ORDER} && runs the next only if it succeeded, || only if it failed.`;
	if (!walksAndTalks) {
		return ['', joins];
	}
	const loop = verbs.has('loop') ? `\nA may be a loop${verbs.has('follow') ? ' or a follow' : ''}; this says it as the loop starts:\n${showArc('loop { go_to(PlaceA) ; go_to(PlaceB) } while say("Off I go")', verbs, format)}` : '';
	return ['', `${joins} A while B runs B during A: go_to(PlaceA) while say("This way") speaks while walking. B can be a block: ${verbs.has('follow') ? 'follow(PersonA)' : 'go_to(PlaceA)'} while { say("Come") ; say("Hurry") }. What comes after arriving goes on the next line:\n${showArc(walk, verbs, format)}\nwhile binds tighter than && and ||: go_to(PlaceA) while say("This way") && go_to(PlaceB) walks on to PlaceB only once it got to PlaceA.${loop}`];
}

const ORDER = 'Steps run in order: each starts once the one before has ended.';

/** How a mind points at things, said wherever it writes steps or watches: by name, so it makes up no positions. */
export const NAMES_OVER_NUMBERS = 'Name things and places; give numbers only where an arg asks for them.';

/**
 * Last for a collective's mind that commands: it is slow, and each order starts as its text closes.
 */
function slowLine(verbs:VerbRegistry, opts:StablePrefixOpts):string[] {
	return verbs.has('command') && opts.isCollective && !opts.omitArc
		? ['IMPORTANT: YOU ARE SLOW, and each command starts once you finish writing it. IF ANY UNIT NEEDS HELP RIGHT NOW, WRITE THE ORDER FOR THE ONE IN MOST TROUBLE FIRST, then the rest.']
		: [];
}

/** Who the mind is, and the host's own standing note: the last lines of either style. */
function whoYouAre(id:string, identity:Identity, opts:StablePrefixOpts):string[] {
	return [
		identity.role ? `You are ${id}. Role: ${identity.role}.` : `You are ${id}.`,
		opts.systemNote?.trim() ?? '',
		identity.traits && identity.traits.length > 0 ? `Traits: ${identity.traits.join(', ')}.` : '',
	].filter(Boolean);
}

/**
 * The compact style's standing lines: what this game says (its own reasoning and verb lines, its money, its example), how
 * to reply, and the verbs with only the help this game gave them, then the tools. Nothing when the Arc is left out.
 */
function compactArcInstructions(verbs:VerbRegistry, opts:StablePrefixOpts):string[] {
	if (opts.omitArc) {
		return [];
	}
	const format = opts.arcFormat ?? ArcFormat.ArcJSON;
	const tools = (opts.tools ?? []).map((tool) => tool.name);
	return [joinSentences([
		opts.verbInstructions ?? '',
		moneySentence(verbs, format, opts.currency),
		emitSentence(format, offersLookups(opts)),
		`Available verbs: ${verbHelp(verbs, tools, { stockHelp: false, explicitThinkAllowedInside: opts.explicitThinkAllowedInside })}.`,
		tools.length > 0 && `Tools: ${tools.join(', ')}.`,
		opts.arcExample ? example(ARC_FORMATS[format].isText ? opts.arcExample : showArc(opts.arcExample, verbs, format)) : '',
	])];
}

/**
 * What the watch cheat sheet names, each only where it is so: the standing-watch verbs (`edit`), the observe tool, `go_to` in
 * the crowd example, the ownership functions (its world says who owns what), what was just heard, what a screen shows.
 */
interface WatchSheetParts {
	edit:boolean;
	observe:boolean;
	goTo:boolean;
	owners:boolean;
	heard:boolean;
	screens:boolean;
}

function watchCheatSheet({ edit, observe, goTo, owners, heard, screens }:WatchSheetParts):string {
	return [
		'Watches are Arc expressions. Bindings: me, others, items, units (your roster, not others), landmarks, events, prev (when you last thought: prev.me, prev.secondsAgo, prev.verbs).',
		edit && 'Standing: watch(name, expr) / unwatch(name).',
		observe && 'One-shot: the observe tool evaluates any expr on what you can make out now, farther off than you see (distance(me, PlaceA), count(others.filter(u => isNear(u, PlaceA, 5))), isNear(Player, PlaceA, 4)). Whoever it cannot make out, get closer to.',
		WATCH_RELATIONS,
		owners && 'Ownership: owner(ThingA), me owns ThingB.',
		goTo && 'Crowd: doing(u, "go_to").',
		heard && 'Heard just now: heard(PersonA, "word").',
		screens && 'On a screen: others.shown(ThingA).',
	].filter(Boolean).join(' ');
}

const WATCH_RELATIONS = [
	'Relations: distance(me, Player), isNear(me, Player, 16), isInside(Player, PlaceA), hasSightline, isFacing, manhattan(me, Player), isReachable(me, PlaceA); wrap list watches in some.',
	'i is "ItemA", units.filter(u => u is "TagA"). filter/count/find/some/all/minBy/maxBy. Regex: u.name.matches("^Item"), u.name.search("Thing"). others.nearby(16), isLeft, isRight, events.filter("TagA"). &&/|| numbers=min/max, bools=and/or. isCarrying / wasCarrying / hasJustReceived / hasJustLost when you carry.',
].join(' ');

/**
 * What a mind does when a lookup finds nothing, by the verbs it has: ask someone (`say`), `wander(until)`, both, or,
 * with neither, act on what it has. A hint never names a verb it lacks.
 */
export function nothingFoundThen(verbs:{ has(name:string):boolean }):string {
	const ways = [verbs.has('say') && 'ask someone who might know', verbs.has('wander') && 'wander(until)'].filter(Boolean);
	return ways.length > 0 ? ways.join(', or ') : 'act on what you have';
}

/** How far a lookup goes before asking: once, so a model with nothing to find does not spend its every round first. */
function lookOnce(verbs:{ has(name:string):boolean }):string {
	return `Look it up once; if recall finds nothing, ${nothingFoundThen(verbs)}.`;
}

/** What `recall` finds of the world. What a spoken place that is no name is, the arc rules say (`unnamedPlace`). */
function knowledgeHint(verbs:VerbRegistry, canObserve = false):string {
	return [
		'recall also searches what you know of the world: places, items, people, and how things work. Query a name, or a plain word or spoken place to learn its Capitalized name. Empty query lists the topics you know.',
		canObserve
			? `recall answers what you know; observe answers what is true in the world now. ${lookOnce(verbs)}`
			: `recall answers any question. ${lookOnce(verbs)}`,
	].join(' ');
}

/**
 * How the map tool works. When to look at it, and to look before asking, the arc rules say (`lookFor`, and `spokenGo`
 * for a place told), as they say what a spoken place that is no name is (`unnamedPlace`).
 */
export function seeMapHint(youSymbol = DEFAULT_YOU_SYMBOL):string {
	const you = youSymbol.trim() || DEFAULT_YOU_SYMBOL;
	return `see_map is a tool, not a verb. Never write it in the Arc. zoom 1 close, 0 far. Match the legend drawn beside the map (${you} = you).`;
}

/** Standing reasoning line while reasoning is on and the mind's settings give no `reasoningInstructions.on`. */
export const DEFAULT_REASONING_INSTRUCTIONS = 'Think in 5 sentences: what you want, what you know, and what is still missing.';

/**
 * The line on how to think, last in the user message, just before the model answers: `on` while it reasons (by default
 * {@link DEFAULT_REASONING_INSTRUCTIONS}, none in the compact style), `off` when it does not (by default none). Kept out of
 * the system prefix, which stays the same bytes whichever way a model thinks.
 */
export function reasoningLine(reasoning:boolean, instructions:ReasoningInstructions = {}, compact = false):string {
	return (reasoning ? instructions.on ?? (compact ? '' : DEFAULT_REASONING_INSTRUCTIONS) : instructions.off ?? '').trim();
}

/** Standing verb-chain line when the mind's settings give no `verbInstructions`. */
export const DEFAULT_VERB_INSTRUCTIONS = 'Thinking is expensive. Chain every next verb you already know, as far as you can see now — not only the first step of an order.';

/** Added to the default verb line for a collective that can command looping programs. */
export const DEFAULT_COLLECTIVE_INSTRUCTIONS = 'Give units looping programs with a bunch of when(watch, arc) reactions so they keep working without you thinking again. Later, only edit — replace one program or add a law, do not rewrite the whole roster.';

function defaultVerbInstructions(verbs:VerbRegistry):string {
	if (!verbs.has('command') || (!verbs.has('loop') && !verbs.has('when'))) {
		return DEFAULT_VERB_INSTRUCTIONS;
	}
	const via = verbs.has('when') ? 'a bunch of when(watch, arc) reactions' : 'loop(arc)';
	const law = verbs.has('law') ? ' or add a law' : '';
	return `${DEFAULT_VERB_INSTRUCTIONS} Give units looping programs with ${via} so they keep working without you thinking again. Later, only edit — replace one program${law}, do not rewrite the whole roster.`;
}

function joinSentences(parts:Array<string | false>):string {
	return parts
		.filter((part):part is string => typeof part === 'string' && part.trim() !== '')
		.map((part) => part.trim())
		.join(' ');
}

function arcInstructions(
	verbs:VerbRegistry,
	format:ArcFormat,
	tools:readonly ToolDef[] = [],
	lines:{ verbs:string; example?:string; currency?:string; choiceCount:ChoiceCount; explicitThinkAllowedInside:readonly ArgPath[]; recallKnows?:boolean; hasLookups:boolean; hasUnits:boolean },
):string {
	const toolNames = tools.map((tool) => tool.name);
	const has = (name:string):boolean => verbs.has(name);
	const chain = has('pick_up') && has('give');
	const arcText = ARC_FORMATS[format].isText;
	return joinSentences([
		'Goals are standing wants, not the next verb.',
		has('set_identity') && 'Do not emit identity or set_identity unless who you are changed for good.',
		// Arc JSON shows only the content: a whole step would be a nested example on one line.
		has('remember') && `remember(content, tags?) keeps a lasting fact. Write it as "I"${arcText ? ': remember("I lent PersonA my ItemA")' : ', as in "I lent PersonA my ItemA"'}.`,
		has('think') && thinkSentence(verbs, format, lines.explicitThinkAllowedInside),
		toolInstructions(verbs, tools, format, lines.recallKnows, lines.hasLookups),
		has('wait') && 'wait(until) is a one-shot watch, dropped the next time you think.',
		'Any step takes until= (a watch that ends it once true) and within= (how long it may take: within=20s).',
		has('wait') && 'Steps run back to back and never wait for others on their own. A step that needs someone else to act first (pay, give, answer) goes after wait(until) on that act, or the next time you think; wait(until=hasHeard) waits for an answer.',
		lookFor(verbs, toolNames.includes('see_map')),
		has('wander') && `Example: ${showArc('wander(until=some(items.filter("ItemA").nearby()))', verbs, format)}`,
		unnamedPlace(verbs),
		afterWander(verbs),
		has('wander') && 'wander(until) is one step: more steps may follow it.',
		has('choose') && !has('command') && chooseSentence(verbs, format, '', lines.choiceCount),
		'If the order says then, after, or and then, put those steps in one chain now.',
		spokenGo(verbs, toolNames.includes('see_map')),
		collectiveInstructions(verbs, format, lines.choiceCount, lines.hasUnits),
		has('use') && 'use(item=TheItem, target=TheThing) on the name it operates.',
		has('express') && 'When something moves you, show it: express(feeling).',
		moneySentence(verbs, format, lines.currency),
		lines.verbs,
		!arcText && '"then" joins the next step: "if_ok" (the default) only when it must not run if this one failed, else "always"; "if_failed" runs it only on failure.',
		emitSentence(format, lines.hasLookups),
		`${NAMES_OVER_NUMBERS} Available verbs: ${verbHelp(verbs, toolNames, { explicitThinkAllowedInside: lines.explicitThinkAllowedInside })}.`,
		toolsNotVerbs(toolNames, format),
		lines.example ? example(ARC_FORMATS[format].isText ? lines.example : showArc(lines.example, verbs, format)) : arcExample(verbs, format, chain),
	]);
}

/**
 * Where `think` goes: `inside` the arcs it lists of verbs the kit has (if/else, a choice), for what a step's outcome
 * leaves open. Said as a ban on the steps, the place small models put it anyway, mid-Arc as narration.
 */
function thinkSentence(verbs:VerbRegistry, format:ArcFormat, inside:readonly ArgPath[]):string {
	const rule = 'think("what to work out") is for what a step\'s outcome leaves open';
	const never = `NEVER write \`think\` in the steps; ${placesHelp(inside, verbs)}.`;
	if (!verbs.has('if')) {
		return `${rule}. ${never}`;
	}
	const { arc } = THINK_EXAMPLES.find((row) => row.verbs.every((name) => verbs.has(name)))!;
	return `${rule}:\n${showArc(arc, verbs, format)}\n${never}`;
}

/**
 * The example of `think` in an if/else, by the verbs it needs: the first row whose verbs the kit has. A small model copies
 * it, so each acts first and thinks only on what the act leaves open, on a thing few worlds have; the last needs none.
 */
const THINK_EXAMPLES:readonly { verbs:readonly string[]; arc:string }[] = [
	{ verbs: ['pick_up', 'go_to'], arc: 'if (pick_up(ItemA)) { go_to(PlaceA) } else { think("where else ItemA may be") }' },
	{ verbs: ['remove', 'say'], arc: 'if (remove(ThingA)) { say("The way is clear") } else { think("what else blocks the way") }' },
	{ verbs: [], arc: 'if (some(others)) { think("who came and what they want") }' },
];

/** How `give` and `offer` move the world's money, in its own word. Nothing without a currency or those verbs. */
function moneySentence(verbs:VerbRegistry, format:ArcFormat, currency:string | undefined):string {
	if (!currency) {
		return '';
	}
	return joinSentences([
		verbs.has('give') && `${showArc(`give(item=${currency}, to=Player, quantity=5)`, verbs, format)} pays 5 ${currency}; saying so does not.`,
		verbs.has('offer') && `In an offer, ${currency} counts like any item: to sell ItemA for 5 ${currency}, give {"ItemA":1} and get {"${currency}":5}.`,
	]);
}

/** Said beside the verb list, where a small model writes the Arc and is tempted to write a tool into it. */
function toolsNotVerbs(toolNames:string[], format:ArcFormat):string {
	if (toolNames.length === 0) {
		return '';
	}
	const isMany = toolNames.length > 1;
	const names = isMany ? `${toolNames.slice(0, -1).join(', ')} and ${toolNames.at(-1)}` : toolNames[0];
	const subject = `${names} ${isMany ? 'are tools, not verbs' : 'is a tool, not a verb'}`;
	return ARC_FORMATS[format].isHeld
		? `${subject}: reply with the tool call, never in the ${stepsWord(format)}.`
		: `${subject}: call ${isMany ? 'them as tools' : 'it as a tool'}, never in the Arc.`;
}

/** Whether `opts` offers a tool that looks something up: {@link StablePrefixOpts.hasLookups}, else whether it offers any. */
function offersLookups(opts:StablePrefixOpts):boolean {
	return opts.hasLookups ?? (opts.tools?.length ?? 0) > 0;
}

/**
 * The tools it can call, then, when `hasLookups`, a one-call-per-turn lookup loop. Small models skip tools unless told
 * what they are for, and one worked lookup does more than a page of rules. Its worked lookup finds a fact of the world, so it is shown only
 * when `recallKnows`, as is how far to look, which the knowledge hint says otherwise.
 */
function toolInstructions(verbs:VerbRegistry, tools:readonly ToolDef[], format:ArcFormat, recallKnows = false, hasLookups = true):string {
	if (tools.length === 0) {
		return '';
	}
	const toolNames = tools.map((tool) => tool.name);
	// A held reply has no native tool calls: the reply is the call, `{"tool":"recall","query":"Bread"}` or `recall(query="Bread")`.
	const held = ARC_FORMATS[format].isHeld;
	// That they are not verbs is said once, beside the verb list (`toolsNotVerbs`).
	// A held reply's model reads no tool definitions, so each is told here.
	const list = held ? `Tools you can call now:\n${tools.map((tool) => `- ${toolCall(tool, format)} — ${tool.description}`).join('\n')}\nCall one by replying ${toolCall(tools.find((tool) => requiredArgs(tool).length > 0) ?? tools[0], format)}.` : `Tools you can call now: ${toolNames.join(', ')}.`;
	if (!hasLookups) {
		return list;
	}
	return joinSentences([
		list,
		'Never guess a fact a tool can check. When a goal needs something this prompt does not say (who has it, where it is, what is in the way), call one tool, read its result, then call the next tool or act.',
		'After an error or an empty result, change the query or the tool; never repeat a call.',
		toolNames.includes('recall') && recallKnows && (held
			? `Example: your goal is to get ItemA and you do not know who has it. Reply ${toolReplyText('recall', { query: 'ItemA' }, format)}; it says PersonA has ItemA at PlaceA. Now emit the ${format === ArcFormat.ArcJSON ? 'steps that go there and trade' : 'arc that goes there and trades'} for it.`
			: `Example: your goal is to get ItemA and you do not know who has it. Call recall with "ItemA"; it says PersonA has ItemA at PlaceA. Now emit the arc that goes there and trades for it.`),
		toolNames.includes('recall') && !recallKnows && lookOnce(verbs),
	]);
}

/** The args `tool` must have. */
function requiredArgs({ parameters }:Pick<ToolDef, 'parameters'>):readonly string[] {
	return (parameters as { required?:string[] }).required ?? [];
}

/**
 * The reply that calls `tool` with the args it must have in `format`, each its options or left open:
 * `{"tool":"ledger","account":"debts|wages"}`, or `ledger(account="debts|wages")` in Arc text.
 */
function toolCall({ name, parameters }:Pick<ToolDef, 'name' | 'parameters'>, format:ArcFormat):string {
	const { properties = {} } = parameters as { properties?:{ [key:string]:{ enum?:unknown[] } } };
	return toolReplyText(name, Object.fromEntries(requiredArgs({ parameters }).map((key) => [key, properties[key]?.enum?.join('|') ?? '…'])), format);
}

/** A reply that calls tool `name` with `args` in `format`: `{"tool":"recall","query":"ItemA"}`, or `recall(query="ItemA")` in Arc text. */
export function toolReplyText(name:string, args:{ readonly [arg:string]:string }, format:ArcFormat):string {
	return format === ArcFormat.ArcJSON
		? JSON.stringify({ tool: name, ...args })
		: `${name}(${Object.entries(args).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(', ')})`;
}

/** A held reply that calls tool `name` with whatever it takes: `{"tool":"name", …its arguments}`, or `name(…its arguments)` in Arc text. */
function toolShape(name:string, format:ArcFormat):string {
	return format === ArcFormat.ArcJSON ? `{"tool":"${name}", …its arguments}` : `${name}(…its arguments)`;
}

/** What a held reply's Arc is called where a tool must not go: the steps of Arc JSON, or the Arc. */
function stepsWord(format:ArcFormat):string {
	return format === ArcFormat.ArcJSON ? 'steps' : 'Arc';
}

function emitSentence(format:ArcFormat, tools:boolean):string {
	const lead = tools ? 'Once you know enough, emit only' : 'Reply with only';
	const text = ARC_FORMATS[format].isText;
	const kind = text ? 'the Arc text' : 'the Arc JSON, {"steps":[…]}';
	const ban = text ? `No JSON, no prose. ${BLOCK_LAYOUT}` : 'Arguments sit beside verb. Close every brace. No prose.';
	return `${lead} ${kind}. ${ban}`;
}

/**
 * Arc text layout: a verb's steps in braces after its call, a tab deeper, with `}` alone. On one line a small model
 * miscounts a run of `)))))`, nests the next command inside the last, or ends the run with a Python-style `:`.
 */
const BLOCK_LAYOUT = 'A verb that contains steps takes them after its call in { }, one per line a tab deeper, and } alone: when(isHurt(me)) { … }, if (watch) { … } else { … }. let name = step keeps its result for a later if (name). let PlaceA.count = PlaceA.count + 2 keeps a value on any name for later thoughts.';

/**
 * Last in the prefix so a copied Example is valid Arc, with no trailing sentence. A commander is shown none: `command` is
 * told in words, so it does not hand a unit an example's order or what it can do itself.
 */
function arcExample(verbs:VerbRegistry, format:ArcFormat, chain:boolean):string | false {
	if (chain && !verbs.has('command')) {
		return example(showArc('pick_up(ItemA) && give(item=ItemA, to=Player)', verbs, format));
	}
	return false;
}

/** `Example: ` and the arc; a layout of several lines starts under it. */
function example(shown:string):string {
	return shown.includes('\n') ? `Example:\n${shown}` : `Example: ${shown}`;
}

/**
 * Arc `text` as the prompt shows an example in `format`: block layout for text, the same layout of Arc JSON otherwise. Every
 * example is written once, as Arc text. Shown as written where it does not parse (a placeholder).
 */
export function showArc(text:string, verbs:VerbRegistry, format:ArcFormat):string {
	try {
		const arc = parseArcText(text, verbs);
		return ARC_FORMATS[format].isText ? formatArcBlocks(arc, verbs) : arcJSONBlocks(arc, verbs);
	}
	catch {
		return text;
	}
}

function unnamedPlace(verbs:VerbRegistry):string {
	const lines = [
		verbs.has('go_to') ? 'is not reachable with go_to. Never go_to(somewhere).' : '',
		verbs.has('wander') ? 'is reachable via wander(until). Write wander(until) as a program that is true when you are in that place: count, some, nearby, isFacing, isBehind, isLeft, isRight, &&, >. Leftover English is not a name. Never filter("things") or things.nearby().' : '',
	].filter(Boolean);
	return lines.length
		? 'A spoken place that is not a Capitalized or *starred* name ' + lines.join(' It ')
		: '';
}

function afterWander(verbs:VerbRegistry):string {
	if (!verbs.has('wander')) {
		return '';
	}
	const next = ['pick_up', 'go_to'].filter((name) => verbs.has(name));
	if (next.length === 0) {
		return 'If the last wander already met args.until, do not wander that same expr again. ';
	}
	return `If the last wander already met args.until, do not wander that same expr again — ${next.join(' or ')} a name from the result. `;
}

/** Where to look for what you do not see: the map first when there is one, since it names where things are. */
function lookFor(verbs:VerbRegistry, map:boolean):string | false {
	const wander = verbs.has('wander');
	if (map) {
		const go = verbs.has('go_to') ? ' and go_to the name it shows' : '';
		return `Looking for someone, a thing, or a place you do not see? Call see_map first${go}. Never ask where something is until see_map cannot find it.${wander ? ' wander(until) only for what the map does not name, with args.until a watch expr.' : ''}`;
	}
	return wander && 'Looking for a thing or place? wander(until) with args.until a watch expr.';
}

function spokenGo(verbs:VerbRegistry, map = false):string {
	const goTo = verbs.has('go_to');
	const follow = verbs.has('follow');
	const wander = verbs.has('wander');
	if (!goTo && !follow && !wander) {
		return '';
	}
	const parts:string[] = [];
	if (goTo) {
		const otherwise = map
			? `otherwise see_map${wander ? ', or wander(until)' : ''}. Ask only if see_map cannot find it`
			: wander ? 'otherwise ask, or wander(until)' : 'otherwise ask where it is';
		parts.push(`A spoken go is that proper name only if you already see it; ${otherwise}.`);
	}
	else if (wander) {
		parts.push('A spoken place you do not already see is wander(until).');
	}
	const not = [goTo ? 'go_to' : '', follow ? 'follow' : ''].filter(Boolean);
	if (not.length > 0) {
		parts.push(`It is not ${not.join(' or ')} the speaker.`);
	}
	return `${parts.join(' ')} `;
}

/**
 * How many choices to give a `choose`: the fewest to two more, never past the most, which wins over the fewest; nothing
 * where one is enough.
 */
function choiceCountSentence({ min, max = Infinity }:ChoiceCount):string {
	const least = Math.min(min, max);
	const most = Math.min(least + 2, max);
	if (least <= 1 && most <= 1) {
		return '';
	}
	return ` Give it ${least < most ? `${least} to ${most}` : most} choices, one for each way things may go.`;
}

/**
 * How a choice's lists are read: one where its verb takes one is picked from for it; one where its verb takes several
 * means all of them, unless marked to pick from. It names no order, which is the game's (`withChoose({ sortBy })`).
 */
const CHOICE_LISTS_SENTENCE = ` In a choice, a list where the verb takes one is picked from for you; where it takes several it means them all, and ${PICK_FUNCTION}(list) picks one.`;

/**
 * How to write `choose`, with an example made of verbs the kit really grants (then the catalog's), so a model that
 * copies it still writes a valid arc. `wrap` opens what the loop goes in (`command(who=units, arc=`), closed after it.
 */
function chooseSentence(verbs:VerbRegistry, format:ArcFormat, wrap:string, choiceCount:ChoiceCount):string {
	const count = `${choiceCountSentence(choiceCount)}${CHOICE_LISTS_SENTENCE}`;
	const pool = [...verbs.list(), ...verbs.nested().list().filter((spec) => !verbs.has(spec.name))];
	const bare = pool
		.filter((spec) => spec.name !== 'choose' && !STOCK_ARC_VERBS_SET.has(spec.name) && !MIND_ONLY_VERBS.includes(spec.name)
			&& Object.values(spec.args).every(isOptional))
		.slice(0, 3)
		.map((spec) => `${spec.name}=${spec.name}()`);
	// Three, as models copy the count they are shown: shown two, they write two, or one.
	const choices = bare.length === 3 ? bare.join(', ') : 'first=<arc>, second=<arc>, third=<arc>';
	const looped = verbs.has('loop');
	const choose = `choose("why you choose", ${choices})`;
	// Args after the arcs, so the JSON never ends on a long run of closing brackets: a small model recites the run from
	// memory, and if it has not closed the string it is in, it writes on in that string to its token limit.
	// In text each block closes on a line of its own: the wrapper would end the example on a run of three, so the text
	// shows what goes inside it and says where it goes.
	const outer = ARC_FORMATS[format].isText ? '' : wrap;
	const close = outer ? ', group=Alpha)' : '';
	const text = looped ? `${outer}loop(${choose}, until=!some(others))${close}` : `${outer}${choose}${close}`;
	const example = bare.length < 3 && ARC_FORMATS[format].isText ? placeholderChoose(looped) : showArc(text, verbs, format);
	if (!ARC_FORMATS[format].isText) {
		// An example that does not parse (a placeholder, or no loop in the kit) is Arc text: not one to show beside JSON.
		const shown = example === text ? ' ' : `, as in:\n${example}\n`;
		const keeps = looped ? ', and loop keeps it choosing' : '';
		return `choose takes a goal and a list of choices, each a name and its steps${shown}A fast model runs the one that fits right now${keeps}.${count}`;
	}
	// Small models otherwise write `"label", arc` pairs, and turn the goal into the first label.
	const again = looped ? ', again on each loop,' : '';
	const where = wrap ? `, as in this ${wrap.match(/^\w+/)?.[0]} body` : ', as in';
	return `Each choice is name: step inside choose("goal") { }${where}:\n${example}\nThe goal is choose's only quoted string: never a quoted label before a choice. A fast model runs the one that fits right now${again} without asking you.${count}`;
}

/** `choose` in Arc text with placeholder choices, indented as {@link formatArcBlocks} writes a parsed arc, which placeholders are not. */
function placeholderChoose(looped:boolean):string {
	const choose = ['choose("why you choose") {', ...['first', 'second', 'third'].map((name) => `\t${name}: <arc>`), '}'];
	return (looped ? ['loop(until=!some(others)) {', ...choose.map((line) => `\t${line}`), '}'] : choose).join('\n');
}

/** How `command(who, append=true)` queues orders, for a mind offered it. */
const APPEND_SENTENCE = 'To queue orders after what units are doing now, add append=true to command: the steps run once their current program ends (an endless follow stops, a loop finishes its round). A plain command replaces what they do at once: use it for anything urgent. ';

/**
 * How a mind's own steps reach others and outlast its thought: `when`, `command`, `loop`, `choose` and laws. The
 * `command` help is told in words, naming no unit, and says so when it has none.
 */
function collectiveInstructions(verbs:VerbRegistry, format:ArcFormat, choiceCount:ChoiceCount, hasUnits:boolean):string {
	const parts:string[] = [];
	if (verbs.has('when')) {
		parts.push(
			`when(watch, arc) is this job's interrupt from where it is written: it stays until the program is replaced and runs without you. Put known reactions on when instead of waiting to think. `,
		);
	}
	if (verbs.has('command')) {
		const roster = hasUnits ? 'YOUR roster, never an enemy' : 'YOUR roster, never an enemy: you command no one now';
		parts.push(
			`command(who, arc) assigns a sticky program to matching units (never you). who is ${roster}. `
			+ `allUnits is one identical program for every troop. Each command arc is that unit's full chain. `
			+ `One who per command: a program for several roles is one command per role, or one who that matches them all. `
			+ `Ordering two or more, name them with group=Name; units.filter("Name") picks that group later. `,
		);
	}
	if (verbs.get('command')?.args.append) {
		parts.push(APPEND_SENTENCE);
	}
	if (verbs.has('loop')) {
		parts.push('loop(arc) repeats until a round fails. through= / until= / times=. ');
	}
	if (verbs.has('command') && verbs.has('choose')) {
		parts.push(`${chooseSentence(verbs, format, 'command(who=units, arc=', choiceCount)} `);
	}
	if (verbs.has('law')) {
		const until = verbs.has('unlaw') ? ' until unlaw(name)' : '';
		const when = verbs.has('when') ? '; when is one job' : '';
		const who = verbs.has('command') && verbs.get('law')!.args.who
			? `law(who?, watch, arc, name?) is a standing reaction${until} — it outlives the program and runs without you. Omitted who = units (troops), or you if it only speaks. Prefer law for any reaction that should apply to more than one unit${when}. `
			: `law(watch, arc, name?) is a standing reaction${until} — it outlives the program and runs without you. `;
		parts.push(who);
	}
	else if (verbs.has('unlaw')) {
		parts.push('unlaw(name) drops that law. ');
	}
	if (verbs.has('when') && verbs.has('law')) {
		parts.push('times=1 makes a when or a law one-time. ');
	}
	return parts.join('');
}

function stringifySense(value:unknown):string {
	if (typeof value === 'string') {
		return value;
	}
	if (value === undefined) {
		return '';
	}
	return JSON.stringify(value);
}

export function volatileBlock(opts:{
	/** How it feels now, first of all (`withFeelings`' `feel`). */
	feeling?:string;
	senses?:{ [name:string]:unknown };
	/** What comes to mind unbidden: a line each. */
	intrusions?:readonly string[];
	/** What it finds changed since it last saw it (`MindMemory.noteSeen`), each where a memory comes to mind. */
	changes?:readonly string[];
	lastResult?:ArcResult;
	/** Articles for the names in a failed last result, shown under it. */
	lastResultArticles?:string;
	/** What it keeps with `let`, in its names (`PlaceA.count = 4, Bram.traitor = true`): shown over its goals, so a later thought reads them. */
	kept?:string;
	goals?:Pick<Goal, 'text' | 'priority'>[];
	/** The quests it gives or is on, one per line (`withQuests`). */
	quests?:string;
	pinned?:(Partial<ShownMemory> & { text:string })[];
	recalled?:ShownMemory[];
	watches?:Watches;
	pinnedWatches?:Watches;
	watchesWritable?:boolean;
	pinnedSightFocus?:string[];
	sightFocus?:string[];
	sightFocusWritable?:boolean;
	scold?:string;
	recentSummary?:string;
	/** `Name: article` lines for what was said and heard, shown under short-term memory. */
	mentioned?:string;
	recent?:string[];
	/** Last few utterances, oldest first: `Me: …`, `Forager: …`. */
	conversation?:string[];
	/** Open offers, one per line. */
	offers?:string;
	thinkAbout?:string;
	/**
	 * The program its own body runs now, the reply that keeps it (`pass()`), one that speaks and keeps it (`say`), each as
	 * the reply would write it, and which of {@link BESIDE_VERBS} the kit has. Without it in sight a mind woken mid-job
	 * writes the job anew, or a first step of it.
	 */
	program?:{ steps:string; keep:string; say?:string; beside?:readonly string[]; instead?:string };
	/** Leave out the standing hints a model trained on these prompts knows: see {@link PromptStyle}. */
	compact?:boolean;
}):string {
	const parts:string[] = [];
	if (opts.feeling?.trim()) {
		parts.push(opts.feeling.trim());
	}
	const recent = shortTermBlock(opts.recentSummary ?? '', opts.recent ?? [], opts.compact);
	if (recent) {
		parts.push(recent);
	}
	const conversation = conversationBlock(opts.conversation ?? [], opts.compact, stringifySense(opts.senses?.sight).trim() !== '');
	if (conversation) {
		parts.push(conversation);
	}
	if (opts.mentioned?.trim()) {
		parts.push(`What you know about what was said:\n${opts.mentioned.trim()}`);
	}
	const sorted = sortBy(opts.goals ?? [], (goal) => goal.priority ?? 0, 'desc');
	const standing = [
		opts.kept?.trim() && `Kept with let: ${opts.kept.trim()}`,
		// A goal's later lines (an example in blocks) a tab in, under its bullet.
		sorted.length > 0 && `Goals (highest first):\n${sorted.map((g) => `- ${g.text.replaceAll('\n', '\n\t')}`).join('\n')}`,
	].filter(Boolean).join('\n');
	if (standing) {
		parts.push(standing);
	}
	if (opts.quests?.trim()) {
		parts.push(`Quests:\n${opts.quests.trim()}`);
	}
	if (opts.pinned && opts.pinned.length > 0) {
		parts.push(`Pinned memories:\n${opts.pinned.map((m) => `- ${m.text}`).join('\n')}`);
	}
	if (opts.offers?.trim()) {
		parts.push(`Open offers (take or answer one with offer):\n${opts.offers.trim()}`);
	}
	if (opts.recalled && opts.recalled.length > 0) {
		parts.push(`You remember:\n${opts.recalled.map((m) => `- ${m.text}`).join('\n')}`);
	}
	parts.push(...sensesBlocks(opts.senses ?? {}));
	for (const line of [...opts.intrusions ?? [], ...opts.changes ?? []]) {
		parts.push(`[unbidden: ${line}]`);
	}
	if (opts.lastResult) {
		const r = opts.lastResult;
		const reason = r.reason ? ` — ${r.reason}` : '';
		const articles = (opts.lastResultArticles ?? '').split('\n')
			.filter((line) => line.trim() !== '')
			.map((line) => `\n  ${line.trim()}`)
			.join('');
		const where = r.inside ? ` in ${blockOf(r.inside)}` : '';
		parts.push(`${LAST_RESULT_HEAD} ${r.verb ?? 'verb'}${where} ${r.status}${reason}${articles}`);
	}
	if (opts.thinkAbout) {
		parts.push(`You asked to think about: ${opts.thinkAbout}`);
	}
	if (opts.pinnedWatches && watchCount(opts.pinnedWatches) > 0) {
		parts.push(`Required watches (host; do not edit or remove):\n${formatWatches(opts.pinnedWatches)}`);
	}
	if (opts.watches && watchCount(opts.watches) > 0) {
		const extra = opts.pinnedWatches && watchCount(opts.pinnedWatches) > 0
			? extrasWithoutPins(opts.watches, opts.pinnedWatches)
			: opts.watches;
		if (watchCount(extra) > 0) {
			parts.push(`Current watches:\n${formatWatches(extra)}`);
		}
	}
	if (opts.watchesWritable && !opts.compact) {
		const pinNames = watchNames(opts.pinnedWatches ?? {}).join(', ');
		const pinNote = pinNames
			? ` Required watches (${pinNames}) stay. Do not reuse those names.`
			: ' Required watches stay. Do not reuse their names.';
		parts.push(`watch(name, expr) adds or replaces a watch; unwatch(name) drops it.${pinNote}`);
	}
	if (opts.pinnedSightFocus && opts.pinnedSightFocus.length > 0) {
		parts.push(`Required sightFocus (host; do not edit or remove):\n${opts.pinnedSightFocus.map((e) => `- ${e}`).join('\n')}`);
	}
	if (opts.sightFocus && opts.sightFocus.length > 0) {
		parts.push(`Current sightFocus:\n${opts.sightFocus.map((e) => `- ${e}`).join('\n')}`);
	}
	if (opts.sightFocusWritable && !opts.compact) {
		parts.push('focus(expr) lists what matches first in sight, as focus(isHurt(it)); unfocus(expr) drops it. Required stay.');
	}
	if (opts.scold) {
		parts.push(`[watch: ${opts.scold}]`);
	}
	if (opts.program) {
		parts.push(`Your program, still running. A reply that starts at the step marked ← now continues from there; nothing above it runs again. A reply identical to what remains changes nothing (or ${opts.program.keep}). Other steps run after the program; a step marked ← now that never ends stops for them.\n${opts.program.steps}${besideLine(opts.program.say, opts.program.beside ?? [])}${insteadLine(opts.program.instead)}`);
	}
	return parts.join('\n\n');
}

/**
 * Free verbs besides `say` the program block names as running beside the program, those the kit has. Others are free
 * too (`set_goal`, `focus`), but a mind woken mid-job reaches for these.
 */
export const BESIDE_VERBS:readonly string[] = ['law', 'watch', 'remember'];

/**
 * What runs beside the program: one example reply that speaks (`say`, as the reply writes it), then the other free
 * verbs the kit has (`beside`). Said once, as an example and not as a
 * rule too, so a model does not weigh one against the other.
 */
function besideLine(say:string | undefined, beside:readonly string[]):string {
	const others = beside.length > 1 ? `${beside.slice(0, -1).join(', ')} or ${beside.at(-1)}` : beside[0];
	if (say) {
		return `\nTo speak and keep it running, reply with only the say: ${say}.${others ? ` A ${others} runs beside it too.` : ''}`;
	}
	return others ? `\nA ${others} runs beside it, and it keeps running.` : '';
}

/** How to drop the program under way, with `example`, an `instead` as the reply writes it; nothing without one. */
function insteadLine(example:string | undefined):string {
	return example ? `\nTo drop it and do something else now, put the new steps in ${example.startsWith('{') ? 'an instead step' : 'instead { … }'}:\n${example}` : '';
}

/** Where a program file's runners are with it: still in it, done with it, or not yet begun (a reply's part held for review). */
export enum RunState {
	Running,
	Ended,
	NotStarted,
}

/**
 * A program as a file: its path and who runs it, a line a step, each line a runner is on marked (`marks`: line → the
 * marker, as `← now, 3s` or `⏸ Tom, while law flee runs`; a comment, so a copied one is read as space), whether any
 * still runs it and for how long, and how it ended for those it did.
 */
export interface ProgramFile {
	path:string;
	who:string;
	lines:readonly string[];
	marks:ReadonlyMap<number, string>;
	state:RunState;
	seconds:number;
	/** The game's unit of time (`timeUnit`). Default `second`. */
	unit?:string;
	endings:readonly string[];
}

/** How a program file's header says where its runners are with it. */
const RUN_STATE_WORDS:{ readonly [state in RunState]:(file:ProgramFile)=>string } = {
	[RunState.Running]: (file) => `running ${spanText(file.seconds, file.unit)}`,
	[RunState.Ended]: () => 'ended',
	[RunState.NotStarted]: () => 'not started',
};

/** Letters of program files past which each shows only its header and the line it is at. */
const PROGRAM_FILES_CAP = 1500;

/** What `senses` show, a block a sense under its name; none for a sense that shows nothing. */
export function sensesBlocks(senses:{ [name:string]:unknown }):string[] {
	return Object.entries(senses)
		.map(([name, value]) => ({ name, text: stringifySense(value).trim() }))
		.filter(({ text }) => text !== '')
		.map(({ name, text }) => `${name}:\n${text}`);
}

/**
 * Programs as files, as an agentic coder reads them: what runs where, and how far it got. Seeing a program still fit,
 * a model leaves it be instead of re-issuing or rewriting it. Past {@link PROGRAM_FILES_CAP} letters, one line a file.
 */
export function programFiles(files:readonly ProgramFile[]):string {
	const header = (file:ProgramFile):string => `${file.path} (${file.who ? `${file.who}; ` : ''}${RUN_STATE_WORDS[file.state](file)})`;
	const whole = files.map((file) => [
		header(file),
		...file.lines.map((line, i) => (file.marks.has(i) ? `${line} // ${file.marks.get(i)}` : line)),
		...file.endings.map((ending) => `// ${ending}`),
	].join('\n')).join('\n\n');
	if (whole.length <= PROGRAM_FILES_CAP) {
		return whole;
	}
	return files.map((file) => {
		const at = [...file.marks.keys()][0];
		return `${header(file)}: ${at === undefined ? file.endings[0] ?? file.lines[0]?.trim() ?? '' : file.lines[at].trim()}`;
	}).join('\n');
}

/** A commander's program files, and what to do when they still fit: `keep` is the reply that changes nothing. */
export function programFilesSection(files:readonly ProgramFile[], keep:string | undefined):string {
	if (files.length === 0) {
		return '';
	}
	const fit = keep
		? `\n\nThese files run now. A program can be right for some of its units and wrong for others: command only the units it is wrong for, by name or by a filter that leaves the rest out; reply ${keep} if all still fit.`
		: '';
	return `Programs your units run now:\n\n${programFiles(files)}${fit}`;
}

/** Rolling what-just-happened. Always in the prompt; older lines fold into `Earlier:`. */
function shortTermBlock(summary:string, recent:string[], compact = false):string {
	const earlier = summary.trim();
	if (!earlier && recent.length === 0) {
		return '';
	}
	const lines = [
		compact ? 'Short-term memory:' : 'Short-term memory (later line wins. Sight is what is true now: check it before you act on what you half heard):',
	];
	if (earlier) {
		lines.push(`Earlier: ${earlier}`);
	}
	for (const line of recent) {
		const text = line.trim();
		if (text) {
			lines.push(`- ${text}`);
		}
	}
	return lines.join('\n');
}

// Heard claims are not facts: unchecked, minds adopt and repeat each other's inventions until they all agree on one.
// Sight, where there is any, is already below it (senses follow the conversation): asked to "check" it, minds with
// tools call them to check.
/** Current Conversation's header; `sighted` when the sight sense is shown below it, which it then points at. */
export function conversationHeader(sighted:boolean):string {
	const sight = sighted ? ': what sight below shows is the world now; never repeat a claim it does not show' : '';
	return `Current Conversation (oldest first; Me is you. Honor orders even if older role text disagrees. What anyone says, you too, is a claim, not the world${sight}. Never say again what you already said):`;
}

/** What was clearly said lately, oldest first, its header pointing at sight when `sighted`. Empty when no one has spoken. */
export function conversationBlock(lines:readonly string[], compact = false, sighted = false):string {
	const turns = lines.map((line) => line.trim()).filter((line) => line.length > 0);
	if (turns.length === 0) {
		return '';
	}
	return `${compact ? 'Current Conversation:' : conversationHeader(sighted)}\n${turns.join('\n')}`;
}

const GOALS_EXAMPLE = '{\n\t"goals":[\n\t\t{"text":"...","priority":0}\n\t],\n\t"identity":{\n\t\t"role":"...",\n\t\t"traits":["..."]\n\t}\n}';

/**
 * The strategic ask: revise goals (and, rarely, identity) in the form this mind writes. Arc text names the verbs that
 * edit them; Arc JSON replies with the whole list.
 */
export function reviseGoalsAsk(format:ArcFormat, maxGoals:number):string {
	const lead = 'Revise goals if what you just learned changes what you must do. '
		+ 'Harm, theft, and threats outrank standing work — put that first in goals. '
		+ 'Do not change identity unless who you are has actually changed for good. ';
	const tail = `Keep at most ${maxGoals} goals. Do not emit movement.`;
	if (ARC_FORMATS[format].isText) {
		return `${lead}Leave set_identity out otherwise. Do not rewrite the role to summarize this moment. `
			+ 'Reply with only Arc text, one verb per line: set_goal(goal, priority?) adds a goal, drop_goal(goal?) drops one (the last if none is named), finish_goal(goal?) ends one that is done, '
			+ `set_identity(role?, traits?) changes who you are. Name every argument, as in set_goal(goal="what you want", priority=2). Reply with nothing if nothing changes. ${tail}`;
	}
	// Indented, as every nested example a model sees.
	return `${lead}Omit identity otherwise. Do not rewrite the role to summarize this moment. Reply with the whole goals list, or "goals":[] to keep yours, and "identity" only if needed:\n${GOALS_EXAMPLE}\n${tail}`;
}

/** Follow-up when this reply is the same text as the last one accepted, twice in a row or more. */
export function repeatOutputHint(times:number, format:ArcFormat = ArcFormat.ArcJSON):string {
	const n = times === 2 ? 'twice' : `${times} times`;
	const emit = ARC_FORMATS[format].isText
		? `Emit a different Arc text now — no JSON, no prose. ${NAMES_OVER_NUMBERS}`
		: `Emit a different Arc JSON now — no prose. ${NAMES_OVER_NUMBERS} Close every brace.`;
	return `Same output again. You returned this exact output ${n} in a row. Stop. Do not return it again. ${emit}`;
}

/**
 * The line of `reply` a refusal is about, as the model wrote it: the one holding `at`, else a reply of one line. Shown
 * with the reason; the whole reply is left out, so it is not copied back.
 */
export function faultLine(reply:string | undefined, at?:string):string {
	const lines = (reply ?? '').split('\n');
	const n = at ? lines.findIndex((line) => line.includes(at)) : lines.length === 1 ? 0 : -1;
	return n < 0 || !lines[n].trim() ? '' : `, at line ${n + 1}:\n${lines[n].replace(/\t/g, ' ')}\n`;
}

/**
 * Where the rest of a reply that has begun to run went wrong, `at` (`ArcError.at`): its line from the statement that
 * holds `at` on, as `, at: fill(item=Bucket) && give(item=Bucket, to=Bram)`, without the steps before it, which run.
 * Nothing without `at`.
 */
export function failedPart(reply:string | undefined, at?:string):string {
	const line = at ? (reply ?? '').split('\n').find((row) => row.includes(at)) : undefined;
	if (!at || !line) {
		return '';
	}
	const call = line.indexOf(`${at}(`);
	const before = line.slice(0, call < 0 ? line.indexOf(at) : call);
	const start = /^.*(?:&&|\|\||;)/.exec(before)?.[0].length ?? 0;
	return `, at: ${line.slice(start).replace(/\t/g, ' ').trim()}`;
}

/** What to do with a reply that could not be read for `reason`; `bodied`, the mind acts in a body of its own too (a commander). */
export function arcRepairHint(fault:string, format:ArcFormat = ArcFormat.ArcJSON, tools:string[] = [], verbs?:VerbRegistry, line = '', bodied = false):string {
	// Names as its mind wrote them, never as kept (`$Joe`).
	const reason = writtenNames(fault);
	const asVerb = reason.match(/unknown verb '([^']+)'/);
	const name = asVerb?.[1];
	const held = ARC_FORMATS[format].isHeld;
	const emit = ARC_FORMATS[format].isText
		? `Emit only one valid Arc text now — no JSON, no prose. ${NAMES_OVER_NUMBERS}`
		: `Emit only one valid Arc JSON now — no prose. ${NAMES_OVER_NUMBERS} Close every brace.`;
	if (name && tools.includes(name)) {
		return held
			? `${name} is a tool, not a verb. Reply ${toolShape(name, format)} to use it. Never put it in the ${stepsWord(format)}. Keep this conversation. ${thenEmit(format)}`
			: `${name} is a tool, not a verb. Call the tool. Never write ${name}(...) in the Arc. Keep this conversation. ${thenEmit(format)}`;
	}
	if (name && verbs?.has('command') && !verbs.has(name) && verbs.nested().has(name)) {
		const through = ARC_FORMATS[format].isText ? `command(who) { ${name}(…) }` : `a command whose arc contains ${name}`;
		return `${bodied ? `${name} is your units' verb, not yours: ${through}` : `You have no body of your own: ${name} is for your units, run through ${through}`}. Keep this conversation. ${emit}`;
	}
	const toolNote = (tools.length > 0
		? ` Tools (${tools.join(', ')}) are not verbs — ${held ? 'reply with the tool call' : 'call them'}, then emit the ${format === ArcFormat.ArcJSON ? 'steps' : 'arc'}.`
		: '') + (name && verbs && !verbs.has(name) ? ` You can use only: ${verbs.list().map((spec) => spec.name).join(', ')}.` : '');
	if (reason === 'expected verb' || reason === 'model returned no arc') {
		const ban = [verbs?.has('go_to') ? 'go_to' : '', verbs?.has('follow') ? 'follow' : ''].filter(Boolean);
		const job = ban.length > 0 ? `Do the spoken job, not ${ban.join(' or ')} the speaker.` : 'Do the spoken job.';
		return `That was not a valid Arc (${reason}). That prose is discarded. `
			+ `${job} Keep this conversation. ${emit}${toolNote}`;
	}
	return `That was not a valid Arc (${reason}${line}), so it is discarded: write the whole Arc anew. Keep this conversation. ${emit}${toolNote}`;
}

/**
 * After a reply some of whose steps could never work: the model's turn before this shows only those that could, so it
 * has no bad step to copy, and this says in words what became of the others. `running`: those it shows began as they
 * were written (a streamed reply), and it is told so.
 */
export function partRepairHint(failed:readonly { label:string; reason:string; line?:string }[], verbs:VerbRegistry, format:ArcFormat = ArcFormat.ArcJSON, running = false):string {
	const rows = failed.map((step) => `- ${step.label}: ${step.reason}${step.line ?? ''}`).join('\n');
	return `Those steps ${running ? 'already run' : 'stand'}. You also wrote these, and they failed:\n${rows}\nReply with only what replaces them, not the steps that ${running ? 'run' : 'stand'}, or ${showArc('wait()', verbs, format)} to leave them out. ${thenEmit(format)}`;
}

/** How a prompt's line on its last result begins: a follow-up turn says it in its own words. */
export const LAST_RESULT_HEAD = 'Last verb result:';

/**
 * How a thought's program ended, as the first line of a turn that goes on with its conversation: its last result when
 * `ok`, else its first step that failed or stopped, which a `;` chain went on past.
 */
export function followUpHead(lastResult:string | undefined, ok:boolean):string {
	const line = lastResult?.slice(LAST_RESULT_HEAD.length).trim();
	return line === undefined ? 'Your Arc ran to its end.' : ok ? `Your Arc ended: ${line}` : `In your Arc, ${line}`;
}

/**
 * The turn that goes on with a thought's conversation once the program it wrote ended: how it ended (`lastResult`, its
 * prompt's line on it, or none when it ran to its end) and the parts of its prompt that changed since, whole.
 */
export function followUpTurn(lastResult:string | undefined, ok:boolean, changed:readonly string[], format:ArcFormat = ArcFormat.ArcJSON):string {
	const head = followUpHead(lastResult, ok);
	const body = changed.length > 0 ? `What changed since your reply:\n\n${changed.join('\n\n')}` : 'Nothing else changed since your reply.';
	return `${head}\n\n${body}\n\nReply with what you do now. ${thenEmit(format)}`;
}

/**
 * After a step of a reply under way failed in the world: the model's turn before this shows its reply up to that step,
 * and this says why it failed. `ranBefore`: steps before it ran. `isChainTakenBack`: those joined to it with `&&` were taken back with it.
 */
export function failedStepHint(verb:string, reason:string, ranBefore:boolean, format:ArcFormat = ArcFormat.ArcJSON, isChainTakenBack = false):string {
	return `This step failed as soon as it ran, so your reply was stopped there:\n- ${verb}: ${reason}\n${isChainTakenBack ? 'The steps joined to it with && stand no more: write again those you still want. ' : ranBefore ? 'The steps before it ran. ' : ''}Reply with what you do now instead, not the steps that ran. ${thenEmit(format)}`;
}

/**
 * A tool's answer to a call made before in the same thought (`repeat`), or to any call of a tool refused for one: refused,
 * and the tool no longer offered this thought.
 */
export function refusedCall(name:string, rawArgs:string, repeat:boolean, canAsk = true):string {
	const why = repeat ? `you already called ${callText(name, rawArgs)} and got its answer above. Repeating a call is a mistake. ` : '';
	return `REFUSED: ${why}${name} is disabled for now: use what you have, ${canAsk ? 'ask someone, ' : ''}or act.`;
}

/** A tool call as the model would write it: `recall("salt")`. */
function callText(name:string, rawArgs:string):string {
	try {
		const args:unknown = JSON.parse(rawArgs || '{}');
		const values = args !== null && typeof args === 'object' ? Object.values(args) : [args];
		return `${name}(${values.map((value) => JSON.stringify(value)).join(', ')})`;
	}
	catch {
		return `${name}(${rawArgs})`;
	}
}

/** `n` of the game's unit of time (`timeUnit`) as a mind reads it: `12s` in seconds, `3 turns`, `1 turn`. */
export function spanText(n:number, unit = 'second'):string {
	return unit === 'second' ? `${n}s` : `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/**
 * How long ago `seconds` of game time were, in words: `moments ago`, `a minute ago`, `20 minutes ago`, `an hour ago`, `3
 * days ago`; in another `unit` (`timeUnit`), counted in it: `a turn ago`, `3 turns ago`.
 */
export function ago(seconds:number, timeUnit = 'second'):string {
	if (timeUnit !== 'second') {
		const n = Math.round(seconds);
		return n === 0 ? 'moments ago' : n === 1 ? `a ${timeUnit} ago` : `${n} ${timeUnit}s ago`;
	}
	const [n, unit] = seconds < 60 ? [0, ''] : seconds < 3600 ? [Math.round(seconds / 60), 'minute'] : seconds < 86400 ? [Math.round(seconds / 3600), 'hour'] : [Math.round(seconds / 86400), 'day'];
	return n === 0 ? 'moments ago' : n === 1 ? `${unit === 'hour' ? 'an' : 'a'} ${unit} ago` : `${n} ${unit}s ago`;
}

/** What `recall` answers for `query` when it finds nothing the prompt does not show already. */
export function nothingRecalled(query:string, verbs:{ has(name:string):boolean }):string {
	const q = query.replace(/\s+/g, ' ').trim();
	return `Nothing more${q ? ` on "${q}"` : ''} than what you see and hear above. Do not recall it again: ${nothingFoundThen(verbs)}.`;
}

/** Last in the request once the tool rounds are spent, when tools are no longer sent. */
export const NO_LOOKUPS_LEFT = 'No lookups left: answer with the Arc now.';

/** Ends the last message of a thought's conversation to ask for what its lookups found, in `LOOKUP_FACTS_FORMAT`. */
export const LOOKUP_FACTS_ASK = '\n\nBefore you act, one thing only: Sum up in one or two short sentences what your lookups found that matters for what you do now. Reply with only that, as {"text": "…"}.';

/** The reply to `LOOKUP_FACTS_ASK`. */
export const LOOKUP_FACTS_FORMAT:JsonSchemaResponseFormat = {
	name: 'lookup_facts',
	schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } },
};

/** Follows `followUpHead` when a conversation that no longer fits is asked to keep itself as one memory, in `LOOKUP_FACTS_FORMAT`. */
export const FOLLOW_UP_SUMMARY_ASK = `Your conversation is about to be cleared. Keep it as one memory, one short line each, as "I …":
Goal: what you were after
Did: what you did and how it went
Learned: what you found out
Next: what to do or avoid next
Say what you did and found out about the world, never how you wrote a step (no arg syntax, no formats).
Reply with only that, as {"text": "…"}.`;

/** What the prompt of a thought that starts anew opens with: `summary`, the memory its conversation before was kept as. */
export function beforeNowLine(summary:string):string {
	return `Before now, in your own words:\n${summary}\n\n`;
}

/** What a thought's prompt ends with once its lookups are kept as the facts `facts` they found. */
export function lookupFactsLine(facts:readonly string[]):string {
	return `\n\nYour lookups found: ${facts.join(' ')}`;
}

/** After tools the model wrote as text where the Arc goes: they ran anyway; here is what they said. `last`: no lookups are left. */
export function writtenToolsHint(results:string[], format:ArcFormat = ArcFormat.ArcJSON, last = false):string {
	const how = ARC_FORMATS[format].isHeld ? `Call a tool by replying ${toolShape('name', format)}, never in the ${stepsWord(format)}.` : 'Call tools as tools, never in the Arc.';
	return `Those were tools written as text; they ran anyway:\n${results.join('\n')}\n${last ? NO_LOOKUPS_LEFT : `${how} ${thenEmit(format)}`}`;
}

/** `rows` as a tool answers a list: a `- ` row each, as the prompt shows memories. */
export function listAnswer(rows:readonly string[]):string {
	return rows.map((row) => `- ${row}`).join('\n');
}

/** What tool `name` answered, `result`: a list on lines of its own. */
export function toolAnswer(name:string, result:string):string {
	return result.startsWith('- ') ? `${name}:\n${result}` : `${name}: ${result}`;
}

/** After a tool the model called in its reply: what it said, and what is left to do. */
export function toolResultHint(name:string, result:string, last:boolean, compact = false):string {
	const answer = toolAnswer(name, result);
	if (compact) {
		return last ? `${answer}\nThat was your last lookup; reply with the steps now.` : answer;
	}
	const next = last ? 'That was your last lookup; reply with the steps now.' : 'Look up something else, or reply with the steps.';
	return `${answer}\n${next} ${NAMES_OVER_NUMBERS}`;
}

/** Follow-up after a say arc whose audience is out of range. Speech did not happen. */
export function sayRangeHint(reason:string, nearby:string[], format:ArcFormat = ArcFormat.ArcJSON):string {
	const range = nearby.length > 0
		? `In talking range: ${nearby.join(', ')}.`
		: 'No one is in talking range.';
	return `${reason}. That say did not happen. ${range} `
		+ `Keep this conversation. Get closer to them first, or say to someone already in range. ${thenEmit(format)}`;
}

/** Follow-up after an arc with a `say` everyone it is meant for already heard clearly. */
export function echoHint(reason:string, format:ArcFormat = ArcFormat.ArcJSON):string {
	return `${reason}. That say did not happen. Act on what was said, or say something new. Keep this conversation. ${thenEmit(format)}`;
}

/** Follow-up after an arc that opens with a move that already found no way, while there still is none. */
export function blockedAgainHint(reason:string, format:ArcFormat = ArcFormat.ArcJSON):string {
	return `${reason}. That already failed and still would, so it did not run. `
		+ `Deal with what is in the way first, or do something else. Keep this conversation. ${thenEmit(format)}`;
}

/**
 * After the reasoning budget cut its reasoning short, given back as the model's own turn: decide from it now, and reply
 * with an Arc, or with goals when it was revising them.
 */
export function reasoningCutHint(format:ArcFormat, reply:'arc' | 'goals' | 'verdict' = 'arc'):string {
	const then = reply === 'goals' ? 'Then reply with your goals, as asked.' : reply === 'verdict' ? 'Then reply with only your verdict.' : thenEmit(format);
	return `Your time to think is up. Do not think again: decide from what you thought so far. ${then}`;
}

/** Lines it heard while it thought (before its reply began the Arc, or while it looked something up), one each. */
export function heardMidThoughtHint(lines:readonly string[]):string {
	return `While you thought, you heard:\n${lines.join('\n')}`;
}

/** After {@link heardMidThoughtHint}, when a reply stopped for what it heard. */
export function thinkOnHint(format:ArcFormat):string {
	return `Think on with that in mind. ${thenEmit(format)}`;
}

function thenEmit(format:ArcFormat):string {
	return ARC_FORMATS[format].isText
		? `Then emit only one valid Arc text — no JSON, no prose. ${NAMES_OVER_NUMBERS}`
		: `Then emit only one valid Arc JSON — no prose. ${NAMES_OVER_NUMBERS} Close every brace.`;
}
