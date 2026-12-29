import { ReplyReader } from '../arc/compile.js';
import type { Arc } from '../arc/arc-types.js';
import { verdictSchema } from '../arc/schema.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import { GAMEMASTER_PRECEDENCE } from '../character/Gamemaster.js';
import type { ModelChat, ModelRun } from '../director/ModelSlots.js';
import type { ChatContentPart, ChatMessage, ChatResponse, ToolDef } from '../inference/provider.js';
import { internalsOf } from '../internals.js';
import { extractJson, isRecord, type JsonValue } from '../json.js';
import { idsOf } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { ArcFormat, type Judging, type ThoughtEvent } from '../mind/mind-types.js';
import { reasoningCutHint, toolAnswer } from '../mind/prompt.js';
import { ShownAnswer } from '../mind/ShownAnswer.js';
import { toolFirstArgs, writtenToolCalls } from '../mind/tool-text.js';
import { indented } from '../text.js';
import { partition } from '../utils/collections.js';
import type { JudgeAsk, JudgeToolCalls, JudgeToolSpec } from './judge-types.js';

/** What a case is: whom it looks through, what it asks, and what its judge may answer and call. */
export interface JudgeCaseDeps<TEntity> {
	/** The judged runner's mind: its names, how it shows Arcs, and the world its tools look from. */
	lens:Mind<TEntity>;
	ask:JudgeAsk<TEntity>;
	system:string;
	/** The case's lines before what was looked up. */
	body:readonly string[];
	/** Its last line. */
	question:string;
	/** The verdicts it may write. */
	verbs:VerbRegistry;
	tools:{ readonly [name:string]:JudgeToolSpec<TEntity> };
	/** Calls made before it is asked, their answers under `Looked up for you`. */
	always?:(tools:JudgeToolCalls)=>void;
	toolRounds:number;
	/** Most tokens it reasons before each answer; 0 for none. */
	reasoningBudget:number;
	/** How many tokens it reasons before it is told to wrap up, under `reasoningBudget`. Undefined: it is never told. */
	reasoningWrapUpAt?:number;
	/** The line it is told when it must wrap up its reasoning. */
	reasoningWrapUpLine?:string;
	format:ArcFormat;
	run:ModelRun;
	priority:number;
	signal?:AbortSignal;
	/** The judge, its kind and the runner it judges, as its requests and thoughts are logged. */
	judging:Judging;
	/** Hears its thought as it goes, as a mind's watcher does (`ArcDirector.onThought`). */
	watch?:(event:ThoughtEvent)=>void;
}

/** A tool called, by name, with its args. */
interface Call {
	name:string;
	args:unknown;
}

/** What a judge's tools answered: a line each, and what they showed beside their words. */
interface Answers {
	lines:string[];
	shown:ChatContentPart[];
}

/**
 * How far a case stands above its lens's precedence and a gamemaster's, whichever is higher: the runner it judges, and
 * every thought held for a verdict, waits on it, so it takes its model's next slot.
 */
const ABOVE_THOUGHTS = 1;

/** The turn after a reply that is no verdict. */
const NO_VERDICT = 'That is no verdict. Reply with only your verdict.';

/**
 * One question to a judge: a short conversation on a model lease, through the judged runner's mind as its lens. The
 * lens names everyone and shows each Arc, the judge's tools look from where it does, and the verdict's words are read
 * back to ids with its names; the lens's own prompt, memory and thread are never touched.
 */
export class JudgeCase<TEntity = unknown> {
	constructor(private readonly _deps:JudgeCaseDeps<TEntity>) {}

	/**
	 * Its verdict as steps in ids, once the judge gives one that reads; none when it gives none, or `isAsked` turns down
	 * the case as it reads with its lookups (the same case as last time).
	 */
	public async decide(isAsked:(user:string)=>boolean = () => true):Promise<Arc | undefined> {
		const { run, priority, signal, lens } = this._deps;
		const precedence = Math.max(GAMEMASTER_PRECEDENCE, lens.setting('precedence') ?? 0) + ABOVE_THOUGHTS;
		return run(priority, async (chat) => {
			this.tell({ kind: 'start', who: this.who, why: this._deps.question, judging: this._deps.judging });
			const looked = await this.lookedUp(chat);
			const user = [...this._deps.body, this._deps.lens.getSenses(), ...looked.lines.length > 0 ? ['Looked up for you:', indented(looked.lines.join('\n'))] : [], this._deps.question].filter(Boolean).join('\n');
			if (!isAsked(user)) {
				this.tell({ kind: 'end', who: this.who, skipped: true });
				return undefined;
			}
			try {
				const verdict = await this.converse((req) => chat({ ...req, thread: this.who }), user, looked.shown);
				this.tell({ kind: 'end', who: this.who, ...verdict ? { arc: verdict } : { error: 'no verdict' } });
				return verdict;
			}
			catch (err) {
				this.tell({ kind: 'end', who: this.who, error: err instanceof Error ? err.message : String(err) });
				throw err;
			}
		}, signal, { precedence });
	}

	/** Who its requests and thoughts are logged as: the judge, with its kind and the runner it judges (`Guard (guard of Keeper)`). */
	private get who():string {
		const { judge, kind, runner } = this._deps.judging;
		return `${judge} (${kind} of ${runner})`;
	}

	private tell(event:ThoughtEvent):void {
		this._deps.watch?.(event);
	}

	/** What the `always` calls answered. */
	private async lookedUp(chat:ModelChat):Promise<Answers> {
		const calls:Call[] = [];
		const offered = new Set(this.offeredTools());
		// A tool not offered to the lens (a map to a model that does not see) is called as nothing.
		const tools:JudgeToolCalls = Object.fromEntries(Object.keys(this._deps.tools).map((name) => [name, (args?:{ readonly [arg:string]:JsonValue }) => {
			if (offered.has(name)) {
				calls.push({ name, args: args ?? {} });
			}
			return tools;
		}]));
		this._deps.always?.(tools);
		return this.answer(calls, chat);
	}

	/** The conversation, from `user` on, to its verdict. */
	private async converse(chat:ModelChat, user:string, shown:readonly ChatContentPart[]):Promise<Arc | undefined> {
		const { lens, verbs, format, signal } = this._deps;
		const defs = this.toolDefs();
		const messages:ChatMessage[] = [
			{ role: 'system', content: format === ArcFormat.Unconstrained || this._deps.toolRounds === 0 ? this._deps.system : [this._deps.system, ...defs.map(toolLine)].join('\n') },
			{ role: 'user', content: shown.length > 0 ? paragraphs([{ type: 'text', text: user }, ...shown]) : user },
		];
		const reader = new ReplyReader({ verbs, ids: idsOf(lens.persona.names), minChoices: lens.setting('minChoices'), explicitThinkAllowedInside: [], repairs: true });
		let toolsLeft = defs.length > 0 ? this._deps.toolRounds : 0;
		let repairs = 1;
		let reasons = this._deps.reasoningBudget > 0;
		while (!signal?.aborted) {
			const offered = toolsLeft > 0 ? defs : [];
			const res = await chat({
				messages,
				responseFormat: format === ArcFormat.ArcJSON ? { name: 'reply', schema: verdictSchema(verbs, Object.fromEntries(offered.map((def) => [def.name, def.parameters]))), strict: true } : undefined,
				tools: format !== ArcFormat.Unconstrained || offered.length === 0 ? undefined : offered,
				toolChoice: format !== ArcFormat.Unconstrained || offered.length === 0 ? undefined : 'auto',
				enableReasoning: reasons,
				...reasons ? { reasoningBudget: this._deps.reasoningBudget, reasoningWrapUpAt: this._deps.reasoningWrapUpAt, reasoningWrapUpLine: this._deps.reasoningWrapUpLine } : {},
				signal,
			});
			// The reasoning budget cut its reasoning short: it answers from it, without reasoning again.
			if (res.truncated && !res.content && res.reasoning && reasons) {
				reasons = false;
				messages.push({ role: 'assistant', content: res.reasoning }, { role: 'user', content: reasoningCutHint(format, 'verdict') });
				continue;
			}
			const calls = this.callsIn(res, offered);
			if (calls.length > 0 && toolsLeft > 0) {
				toolsLeft -= 1;
				const answers = await this.answer(calls, chat);
				messages.push({ role: 'assistant', content: res.content, ...res.toolCalls.length > 0 ? { toolCalls: res.toolCalls } : {} });
				if (res.toolCalls.length > 0) {
					messages.push(...res.toolCalls.map((call, i) => ({ role: 'tool' as const, content: answers.lines[i], toolCallID: call.id })));
				}
				const text = res.toolCalls.length > 0 ? '' : answers.lines.join('\n');
				const told = toolsLeft > 0 ? text : [text, 'Reply with your verdict now.'].filter(Boolean).join('\n');
				if (told || answers.shown.length > 0) {
					messages.push({ role: 'user', content: answers.shown.length > 0 ? paragraphs([...told ? [{ type: 'text' as const, text: told }] : [], ...answers.shown]) : told });
				}
				continue;
			}
			const arc = reader.tryRead(this.verdictIn(res.content ?? '', defs));
			this.tell({ kind: 'reply', who: this.who, reasoning: res.reasoning ?? '', arc: arc ? lens.shownSteps(arc, verbs, ArcFormat.ArcText) : '' });
			if (arc || repairs <= 0) {
				return arc;
			}
			this.tell({ kind: 'retry', who: this.who, reason: 'no verdict' });
			repairs -= 1;
			messages.push({ role: 'assistant', content: res.content ?? '' }, { role: 'user', content: NO_VERDICT });
		}
		return undefined;
	}

	/**
	 * The tools `res` calls: natively or written as text, or as the steps of a reply in JSON. None when the reply holds a
	 * verdict beside them, since the verdict is what was asked.
	 */
	private callsIn(res:ChatResponse, offered:readonly ToolDef[]):Call[] {
		if (res.toolCalls.length > 0) {
			return res.toolCalls.map((call) => ({ name: call.name, args: parsed(call.arguments) }));
		}
		const content = res.content ?? '';
		if (this._deps.format !== ArcFormat.Unconstrained) {
			const read = toolSteps(content, offered.map((def) => def.name));
			return read?.verdict.length === 0 ? read.calls : [];
		}
		const written = offered.length > 0 ? writtenToolCalls(content, toolFirstArgs(offered)) : undefined;
		return written && !written.rest.trim() ? written.calls : [];
	}

	/** The verdict `content` holds, without the tool steps beside it. */
	private verdictIn(content:string, defs:readonly ToolDef[]):string {
		return this._deps.format === ArcFormat.Unconstrained ? content : toolSteps(content, defs.map((def) => def.name))?.reply ?? content;
	}

	/** Each of `calls` answered in turn, as the lens's own tools would answer it. */
	private async answer(calls:readonly Call[], chat:ModelChat):Promise<Answers> {
		const { lens, ask, tools } = this._deps;
		const body = internalsOf(lens).worldBody();
		const answers:Answers = { lines: [], shown: [] };
		for (const { name, args } of calls) {
			this.tell({ kind: 'tool', who: this.who, tool: name, args: JSON.stringify(args) });
			const spec = tools[name];
			let result:JsonValue | ShownAnswer;
			try {
				result = !spec ? { error: `unknown tool '${name}'` } : body === undefined ? { error: 'nothing to look from' } : await spec.handler(body, args, lens, chat, ask);
			}
			catch (err) {
				result = { error: err instanceof Error ? err.message : String(err) };
			}
			const value = result instanceof ShownAnswer ? result.answer : result;
			if (result instanceof ShownAnswer) {
				answers.shown.push(...result.content);
			}
			answers.lines.push(toolAnswer(name, typeof value === 'string' ? value : JSON.stringify(value)));
		}
		return answers;
	}

	/** The names of its tools the lens is offered, as its own thoughts would be. */
	private offeredTools():string[] {
		const { lens, tools } = this._deps;
		return Object.keys(tools).filter((name) => tools[name]!.offered?.(lens) ?? true);
	}

	private toolDefs():ToolDef[] {
		const { lens, tools } = this._deps;
		return this.offeredTools().map((name) => {
			const { description, parameters } = tools[name]!;
			return {
				name,
				description: typeof description === 'string' ? description : description(lens),
				parameters: typeof parameters === 'function' ? parameters(lens) : parameters,
			};
		});
	}
}

/** A tool's help line beside the verdicts: `screenshot(at, from): A picture of the world…`. */
function toolLine({ name, description, parameters }:ToolDef):string {
	return `${name}(${Object.keys(parameters.properties ?? {}).join(', ')}): ${description}`;
}

/** What the JSON reply `content` holds: its steps that call one of `tools`, and the verdict beside them as a reply of its own; none where it does not read. */
function toolSteps(content:string, tools:readonly string[]):{ calls:Call[]; verdict:readonly unknown[]; reply:string } | undefined {
	let raw:unknown;
	try {
		raw = extractJson(content.trim());
	}
	catch {
		return undefined;
	}
	if (!isRecord(raw) || !Array.isArray(raw.steps)) {
		return undefined;
	}
	const [calls, verdict] = partition(raw.steps, (step) => isRecord(step) && typeof step.verb === 'string' && tools.includes(step.verb));
	return {
		calls: calls.filter(isRecord).map(({ verb, ...args }) => ({ name: String(verb), args })),
		verdict,
		reply: JSON.stringify({ ...raw, steps: verdict }),
	};
}

/** A tool call's args as JSON, or none where they do not read. */
function parsed(text:string):unknown {
	try {
		return text.trim() ? JSON.parse(text) as unknown : {};
	}
	catch {
		return {};
	}
}

/** `parts` with each text after the first set off as a paragraph of its own: a chat template runs the texts of one message together. */
function paragraphs(parts:readonly ChatContentPart[]):ChatContentPart[] {
	return parts.map((part, i) => (i > 0 && part.type === 'text' ? { ...part, text: `\n\n${part.text}` } : part));
}
