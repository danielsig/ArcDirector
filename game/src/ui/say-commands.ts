/** Player slash commands in the say box. Names only — no coordinates. */

import { EmoteKind, NO_EMOTE, sameWords, wordKey } from 'arc-director';
import { EMOTES, type EmoteRow } from '../characters/emote-rows';

export const SAY_COMMANDS = [
	{ verb: 'give', usage: '/give [amount] <item|gold> [to] <person>', hint: 'Hand over an item, or gold from your purse', needsBody: false },
	{ verb: 'offer', usage: '/offer <person> <item|gold|nothing> for <item|gold|nothing>', hint: 'Trade; it happens once they offer the reverse', needsBody: false },
	{ verb: 'emote', usage: '/emote <gesture> [person or thing] [how long]', hint: 'A gesture or a pose; /emote none ends it', needsBody: true },
	{ verb: 'clear', usage: '/clear', hint: 'Clear say history', needsBody: false },
] as const;

/** Whether a command is done with a body: a camera player trades from its purse without one, and makes no gesture. */
export function needsBody(verb:(typeof SAY_COMMANDS)[number]['verb']):boolean {
	return SAY_COMMANDS.find((command) => command.verb === verb)!.needsBody;
}

/** How a command is written, as its list shows it. */
function usageOf(verb:(typeof SAY_COMMANDS)[number]['verb']):string {
	return SAY_COMMANDS.find((command) => command.verb === verb)!.usage;
}

const SKIP = new Set(['to', 'from', 'with']);

export interface SayCatalog {
	peers:string[];
	items:string[];
	gold:number;
	/** What each person offers the player, by lowercase name: what they give, and what they want for it. */
	offers:{ [name:string]:{ give:{ [name:string]:number }; get:{ [name:string]:number } } };
	/** What a good offered is, by its name, where the name says too little: a quest's text. */
	notes:{ [name:string]:string };
}

/** What a word of a draft is. An `amount` is stepped, and a `word` (`for`, `and`) is only completed. */
export type SayKind = 'verb' | 'person' | 'item' | 'gold' | 'gesture' | 'duration' | 'amount' | 'word';

export interface SayChoice {
	label:string;
	kind:SayKind;
	hint:string;
	/** What completing it writes: `label`, or with its amount. */
	insert:string;
}

/** A word of a draft, and what may stand there now. */
export interface SaySlot {
	start:number;
	end:number;
	word:string;
	kind:SayKind;
	choices:readonly SayChoice[];
	/** The word is one of the choices. */
	isEligible:boolean;
	/** The most an amount may be. */
	max?:number;
}

/** A command the player's character runs as an arc. */
export type ParsedSlash =
	| { ok:true; verb:'give' | 'offer' | 'emote'; arc:string }
	| { ok:false; reason:string };

function isAmount(raw:string):boolean {
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 && /^\d+(\.\d+)?$/.test(raw);
}

function prefixMatch(name:string, partial:string):boolean {
	return wordKey(name).startsWith(wordKey(partial));
}

function skipOptional(words:string[]):string[] {
	return words.filter((word) => !SKIP.has(word.toLowerCase()));
}

function splitLine(line:string):string[] {
	return line.trim().split(/\s+/).filter(Boolean);
}

export function parseSlash(line:string):ParsedSlash | null {
	const raw = line.trim();
	if (!raw.startsWith('/')) {
		return null;
	}
	const words = splitLine(raw.slice(1));
	if (words.length === 0) {
		return { ok: false, reason: 'which command?' };
	}
	const verb = words[0].toLowerCase();
	const args = skipOptional(words.slice(1));
	if (verb === 'give') {
		return parseGive(args);
	}
	if (verb === 'offer') {
		return parseOffer(args);
	}
	if (verb === 'emote') {
		return parseEmote(words.slice(1));
	}
	return { ok: false, reason: `unknown /${verb}` };
}

/** `5 gold Baker`, `gold 5 Baker`, `2 Loaf Baker`, `Loaf Baker`: one good, then whom. */
function parseGive(args:string[]):ParsedSlash {
	if (args.length < 2) {
		return { ok: false, reason: `give what to whom?  ${usageOf('give')}` };
	}
	const bundle = phrase(args.slice(0, -1).join(' '));
	if (typeof bundle === 'string') {
		return { ok: false, reason: bundle };
	}
	const goods = Object.entries(bundle);
	if (goods.length !== 1) {
		return { ok: false, reason: 'give one thing at a time' };
	}
	const [[item, quantity]] = goods;
	return { ok: true, verb: 'give', arc: `give(item=${item}, to=${args.at(-1)}, quantity=${quantity})` };
}

/** Words before whom or what an emote is for. */
const EMOTE_SKIP = new Set(['to', 'at', 'by', 'for', 'with', 'before', 'on']);

function emoteNamed(name:string | undefined):EmoteRow | undefined {
	return name !== undefined && Object.hasOwn(EMOTES, name) ? EMOTES[name] : undefined;
}

/** `wave`, `bow to King`, `dance for Mira long`, `none`. */
function parseEmote(args:string[]):ParsedSlash {
	const action = args[0]?.toLowerCase();
	if (action === NO_EMOTE) {
		return { ok: true, verb: 'emote', arc: `emote(${NO_EMOTE})` };
	}
	const row = emoteNamed(action);
	if (!row) {
		return { ok: false, reason: action ? `no gesture called ${action}` : `which gesture?  ${usageOf('emote')}` };
	}
	const rest = args.slice(1).filter((word) => !EMOTE_SKIP.has(word.toLowerCase()));
	const durations = Object.keys(row.durations ?? {});
	const duration = rest.find((word) => durations.includes(word.toLowerCase()))?.toLowerCase();
	const others = rest.filter((word) => !durations.includes(word.toLowerCase()));
	if (others.length > 1 || others.some((word) => !/^[A-Za-z]\w*$/.test(word))) {
		return { ok: false, reason: `cannot read "${others.join(' ')}"` };
	}
	if (others.length === 0 && row.seen === undefined) {
		return { ok: false, reason: `${action} to whom?` };
	}
	return { ok: true, verb: 'emote', arc: `emote(${[action, ...others, ...duration ? [`duration=${duration}`] : []].join(', ')})` };
}

/** `5`, `5 gold`, `gold 5`, `12 Egg and Milk 3`, `Loaf`, or `nothing`. */
function phrase(text:string):{ [name:string]:number } | string {
	const bundle:{ [name:string]:number } = {};
	if (/^nothing$/i.test(text.trim())) {
		return bundle;
	}
	for (const bit of text.split(/\s+and\s+/i)) {
		const part = bit.trim();
		if (!part) {
			continue;
		}
		const gold = /^(?:(\d+)\s+gold|gold(?:\s+(\d+))?)$/i.exec(part);
		if (gold || /^\d+$/.test(part)) {
			const n = Math.floor(Number(gold ? (gold[1] || gold[2] || 0) : part));
			if (n <= 0) {
				return 'how much gold?';
			}
			bundle.gold = (bundle.gold ?? 0) + n;
			continue;
		}
		const counted = /^(\d+)\s+([A-Za-z]\w*)$/.exec(part);
		const after = /^([A-Za-z]\w*)\s+(\d+)$/.exec(part);
		const [name, count] = counted ? [counted[2], counted[1]] : after ? [after[1], after[2]] : [];
		if (name) {
			bundle[name] = (bundle[name] ?? 0) + Math.floor(Number(count));
			continue;
		}
		if (/^[A-Za-z][\w]*$/.test(part) && !/^gold$/i.test(part)) {
			bundle[part] = (bundle[part] ?? 0) + 1;
			continue;
		}
		return `cannot read "${part}"`;
	}
	return Object.keys(bundle).length > 0 ? bundle : 'what, or nothing?';
}

function parseOffer(args:string[]):ParsedSlash {
	const person = args[0] ?? '';
	if (!person) {
		return { ok: false, reason: `offer to whom?  ${usageOf('offer')}` };
	}
	const forAt = args.findIndex((word) => word.toLowerCase() === 'for');
	if (forAt < 0) {
		return { ok: false, reason: `for what?  ${usageOf('offer')}` };
	}
	const give = phrase(args.slice(1, forAt).join(' '));
	if (typeof give === 'string') {
		return { ok: false, reason: give };
	}
	const get = phrase(args.slice(forAt + 1).join(' '));
	if (typeof get === 'string') {
		return { ok: false, reason: get };
	}
	return { ok: true, verb: 'offer', arc: `offer(to=${person}, give=${JSON.stringify(give)}, get=${JSON.stringify(get)})` };
}

/** Choices of one kind. `amounts`: each is written with its amount (`4 gold`), else 1. `isOpen`: other words do as well. */
interface SayGroup {
	kind:SayKind;
	labels:readonly string[];
	hint:string;
	amounts?:{ [name:string]:number };
	isOpen?:boolean;
}

function isGood(kind:SayKind):boolean {
	return kind === 'item' || kind === 'gold';
}

/** The words of `draft` that have choices, and the place a slash command's next word would take. Speech has its `@Name`s. */
export function saySlots(draft:string, catalog:SayCatalog):SaySlot[] {
	const isSlash = draft.startsWith('/');
	const found = [...draft.matchAll(isSlash ? /\S+|(?<=\s)$/g : /(?<=^|\s)@\w*/g)];
	const words = found.map(([word]) => word);
	return found.map(({ 0: word, index: start }, i):SaySlot => {
		const before = words.slice(0, i);
		const groups = isSlash ? groupsAfter(before, catalog) : [people(catalog.peers.map((name) => `@${name}`))];
		const choices = groups.flatMap(({ kind, labels, hint, amounts }) => labels.map((label):SayChoice => ({ label, kind, hint, insert: amounts ? `${countOf(amounts, label)} ${label}` : label })));
		const chosen = choices.find(({ label }) => sameWords(label, word));
		const slot = { start, end: start + word.length, word, choices, isEligible: !!chosen };
		if (isAmount(word)) {
			const isCount = groups.some(({ kind }) => kind === 'amount' || isGood(kind));
			const isSpent = [words[i + 1], words[i - 1]].some((near = '') => sameWords(near, 'gold')) && !before.some((one) => sameWords(one, 'for'));
			return { ...slot, kind: isCount ? 'amount' : 'word', max: isSpent && catalog.gold > 0 ? catalog.gold : Infinity };
		}
		// A word that is no choice now takes the kind most likely meant: gold with an empty purse, or someone gone.
		const meant = groups.find(({ kind }) => kind === (sameWords(word, 'gold') ? 'gold' : 'person')) ?? groups.find(({ kind, isOpen }) => kind !== 'amount' && kind !== 'word' && !isOpen);
		const isWritten = /\w/.test(word) && !(i > 0 && (sameWords(words[0], 'emote') ? EMOTE_SKIP : SKIP).has(word.toLowerCase()));
		return { ...slot, kind: isWritten ? (chosen ?? meant)?.kind ?? 'word' : 'word' };
	});
}

/** Whether the word of a slot can be chosen again from a list. */
export function isChip({ kind }:SaySlot):boolean {
	return kind !== 'amount' && kind !== 'word';
}

/** What may stand in place of a slot's word, which is among them as it is even when it is no choice now. */
export function slotOptions({ word, kind, choices, isEligible }:SaySlot):SayChoice[] {
	const options = choices.filter((choice) => choice.kind === kind || (isGood(choice.kind) && isGood(kind)));
	return isEligible ? options : [{ label: word, kind, hint: 'as written', insert: word }, ...options];
}

/** Completions of the word before `caret`. Amid the draft, only of a word that is no choice yet. */
export function suggestSay(draft:string, catalog:SayCatalog, caret = draft.length):SayChoice[] {
	const slot = slotAt(saySlots(draft, catalog), caret);
	return !slot || (caret < draft.length && slot.isEligible) ? [] : slot.choices.filter(({ label }) => prefixMatch(label, draft.slice(slot.start, caret)));
}

export function slotAt(slots:readonly SaySlot[], caret:number):SaySlot | undefined {
	return slots.find(({ start, end }) => caret >= start && caret <= end);
}

/** The amount the arrow keys step from `at`: the one there, or the one of the good there. */
export function steppedAmount(slots:readonly SaySlot[], at:number):SaySlot | undefined {
	const slot = slotAt(slots, at);
	const before = slot && slots[slots.indexOf(slot) - 1];
	return [slot, slot && isGood(slot.kind) ? before : undefined].find((one) => one?.kind === 'amount');
}

/** In the say field, a space after a chip, between two and before one: as wide as their ends need (the field's `Gap` font). */
const GAP = { after: ' ', between: ' ', before: ' ' };
const GAP_LETTERS = new RegExp(`[${Object.values(GAP).join('')}]`, 'g');

/** `draft` with a gap for each space beside `chips`, each letter where it was. */
export function gapped(draft:string, chips:readonly SaySlot[]):string {
	const letters = draft.split('');
	chips.forEach(({ start, end }) => {
		letters[start - 1] = letters[start - 1] === GAP.after ? GAP.between : letters[start - 1] === ' ' ? GAP.before : letters[start - 1]!;
		letters[end] = letters[end] === ' ' ? GAP.after : letters[end]!;
	});
	return letters.join('');
}

/** The draft that {@link gapped} `text` shows. */
export function ungapped(text:string):string {
	return text.replace(GAP_LETTERS, ' ');
}

/**
 * The words of `draft` with a chip or a stepper over them, each after the field's text before it. A word that is no choice has its
 * chip once `caret` leaves it, or while its list is open (`open`, the word's start).
 */
export function sayPieces(draft:string, slots:readonly SaySlot[], caret:number, open?:number):{ slot:SaySlot; lead:string }[] {
	const shown = slots.filter((slot) => slot.kind === 'amount'
		|| (isChip(slot) && (slot.isEligible || slot.start === open || !slotAt([slot], caret))));
	const text = gapped(draft, shown);
	return shown.map((slot, i) => ({ slot, lead: text.slice(shown[i - 1]?.end ?? 0, slot.start) }));
}

/** The draft with `text` for the word of a slot, and where that leaves the caret. */
export function replaceWord(draft:string, { start, end }:Pick<SaySlot, 'start' | 'end'>, text:string, caret:number):{ draft:string; caret:number } {
	const past = start + text.length;
	return {
		draft: draft.slice(0, start) + text + draft.slice(end),
		caret: caret >= end ? caret - end + past : Math.min(caret, past),
	};
}

function people(labels:string[]):SayGroup {
	return { kind: 'person', labels, hint: 'person' };
}

function countOf(amounts:{ [name:string]:number }, name:string):number {
	return Object.entries(amounts).find(([key]) => sameWords(key, name))?.[1] ?? 1;
}

function goods(items:string[], hasGold:boolean, more:Pick<SayGroup, 'amounts' | 'isOpen'> = {}, hint = 'item'):SayGroup[] {
	return [{ kind: 'item', labels: items, hint, ...more }, { kind: 'gold', labels: hasGold ? ['gold'] : [], hint: 'gold', ...more }];
}

/** All the gold there is, as the amount after `gold`. */
function purse(gold:number):SayGroup[] {
	return [{ kind: 'amount', labels: gold > 0 ? [String(gold)] : [], hint: 'gold' }];
}

/** What may follow the words of a slash command. */
function groupsAfter([command, ...args]:string[], catalog:SayCatalog):SayGroup[] {
	switch (command?.toLowerCase()) {
		case undefined: return SAY_COMMANDS.map(({ verb, hint }) => ({ kind: 'verb', labels: [`/${verb}`], hint }));
		case '/give': return giveGroups(skipOptional(args), catalog);
		case '/offer': return offerGroups(skipOptional(args), catalog);
		case '/emote': return emoteGroups(args, catalog);
		default: return [];
	}
}

/** The gesture, then whom it is for and how long, in either order. */
function emoteGroups(args:string[], catalog:SayCatalog):SayGroup[] {
	const row = emoteNamed(args[0]?.toLowerCase());
	if (!row) {
		return args.length > 0 ? [] : [
			...Object.entries(EMOTES).map(([name, { seen, seenTo }]):SayGroup => ({ kind: 'gesture', labels: [name], hint: seen ?? seenTo ?? '' })),
			{ kind: 'gesture', labels: [NO_EMOTE], hint: 'end it' },
		];
	}
	const said = args.slice(1).filter((word) => !EMOTE_SKIP.has(word.toLowerCase()));
	const durations = Object.keys(row.durations ?? {});
	const hasDuration = said.some((word) => durations.includes(word.toLowerCase()));
	const hasTarget = said.some((word) => !durations.includes(word.toLowerCase()));
	return [
		...hasTarget || (row.kind ?? EmoteKind.Alone) === EmoteKind.Alone ? [] : [people(catalog.peers)],
		...hasDuration || durations.length === 0 ? [] : [{ kind: 'duration' as const, labels: durations, hint: 'how long' }],
	];
}

/** One good, then whom. */
function giveGroups(args:string[], { gold, items, peers }:SayCatalog):SayGroup[] {
	if (args.length === 0) {
		return goods(items, gold > 0, { amounts: {} });
	}
	if (args.length === 1 && sameWords(args[0], 'gold')) {
		return purse(gold);
	}
	return [
		...args.length === 1 && isAmount(args[0]) ? goods(items, gold > 0) : [],
		...typeof phrase(args.join(' ')) === 'string' ? [] : [people(peers)],
	];
}

/** Whom, then each side: goods, gold or nothing, joined by `and`, and `for` between the sides. */
function offerGroups(args:string[], { peers, offers, notes, items, gold }:SayCatalog):SayGroup[] {
	if (args.length === 0) {
		return [people(peers)];
	}
	const forAt = args.findIndex((word) => word.toLowerCase() === 'for');
	const isWanted = forAt >= 0;
	const side = args.slice(isWanted ? forAt + 1 : 1);
	const last = side.at(-1)?.toLowerCase();
	// Their price and their goods are the amounts written by default.
	const theirs = offers[args[0].toLowerCase()] ?? { give: {}, get: {} };
	/** The player may want what no one offers. */
	const wares = Object.keys(theirs.give).filter((name) => !sameWords(name, 'gold'));
	/** A good with a note shows it: a quest by its text. */
	const noted = (amounts?:{ [name:string]:number }):SayGroup[] => wares.filter((name) => notes[name]).map((name) => ({ kind: 'item', labels: [name], hint: notes[name], amounts, isOpen: true }));
	const pick = (amounts?:{ [name:string]:number }):SayGroup[] => (isWanted
		? [...goods(wares.filter((name) => !notes[name]), true, { amounts, isOpen: true }, 'offered'), ...noted(amounts)]
		: goods(items, gold > 0, { amounts }));
	if (last === undefined || last === 'and') {
		return [
			...pick(isWanted ? theirs.give : theirs.get),
			...last === 'and' ? [] : [{ kind: 'item' as const, labels: ['nothing'], hint: 'nothing', isOpen: isWanted }],
		];
	}
	if (last === 'gold' && !isAmount(side.at(-2) ?? '')) {
		return purse(isWanted ? 0 : gold);
	}
	return [
		...isWanted ? [] : [{ kind: 'word' as const, labels: ['for'], hint: 'in return' }],
		...isAmount(last) ? pick() : [],
		...last === 'nothing' ? [] : [{ kind: 'word' as const, labels: ['and'], hint: 'also' }],
	];
}
