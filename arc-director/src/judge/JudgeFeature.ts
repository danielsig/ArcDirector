import { arcSteps, type Arc } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { idsIn, joinTextWithIDs, namedText, namingText, parseTextWithIDs, showNamingText, type NamingText } from '../character/text-with-ids.js';
import { Feature } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import { SightFeature } from '../perception/SightFeature.js';
import { indented, upperFirst } from '../text.js';
import { compact, defined, getOrAdd, range, uniq } from '../utils/collections.js';
import { JudgeCase } from './JudgeCase.js';
import type { JudgeAsk, JudgeOptions, JudgeToolSpec } from './judge-types.js';
import { judgeVerbs, type JudgeVerb } from './judge-verbs.js';
import { ThoughtReason } from '../think/scheduler.js';
import { ArcFormat } from '../mind/mind-types.js';

/** One thing a judge asked a runner to do, not yet seen done: what, and where. */
export interface OpenFix {
	what:NamingText;
	/** Where, in the judge's words: a thing by name, or a place described. */
	where?:NamingText;
}

/** What one case asks, as a kind of judge puts it. */
export interface CaseQuestion<TEntity> {
	ask:JudgeAsk<TEntity>;
	/** The verdicts it may write. */
	verbs:readonly JudgeVerb[];
	/** The last lines of its system prompt: how to answer, and anything more this case needs said. */
	how:readonly string[];
	/** The case, before what was looked up. */
	lines:readonly string[];
	question:string;
	signal?:AbortSignal;
	/** Whether the case is asked, as it reads with its lookups; default always. */
	isAsked?:(user:string)=>boolean;
	/** Whether its judge may call tools as it answers, beyond what `always` looked up first; default true. */
	looksFurther?:boolean;
}

/** Tools a judge has unless its options say. */
const DEFAULT_TOOLS:readonly string[] = [];
const DEFAULT_TOOL_ROUNDS = 3;
const DEFAULT_REASONING_BUDGET = 256;
/** How many tokens a judge reasons before it is told to wrap up, unless its options say. */
const DEFAULT_REASONING_WRAP_UP_AT = 200;
/** The line a judge is told when it must wrap up its reasoning, unless its options say. */
const DEFAULT_REASONING_WRAP_UP_LINE = 'Time is up: finish your thought in a few words, then give your verdict.';
/** The judged runner's memories a case shows unless its options say. */
const DEFAULT_MEMORIES = 3;
/** How many of the things nearest each named thing a case tells from it. */
const AROUND_COUNT = 4;
/** The model a case asks at, among the thoughts unless a kind says. */
const CASE_PRIORITY = 1;

/** The case under way for each runner: the judges of one runner take turns, whichever kind they are. */
const TURNS = new WeakMap<object, Promise<unknown>>();

/**
 * A kind of judge (`GuardFeature`, `VerifierFeature`, `ReviewerFeature`), holding each judge of that kind by id. A judge
 * is no runner and no mind: each question is a {@link JudgeCase}, asked through the judged runner's mind, and answered
 * with verdict verbs of its own that no runner has. What its verdicts still ask a runner to do is held here, for every
 * judge's case to read.
 */
export abstract class JudgeFeature<TEntity = unknown, TOptions extends JudgeOptions<TEntity> = JudgeOptions<TEntity>> extends Feature<TEntity> {
	private readonly _judges = new Map<string, TOptions>();
	/** By runner id, then by judge id. */
	private readonly _fixes = new Map<string, Map<string, readonly OpenFix[]>>();

	/** Every verdict its kind writes. */
	protected abstract get verdicts():readonly JudgeVerb[];
	/** Its first line unless a judge's options set one. */
	protected abstract get purpose():string;
	/** What kind of judge it holds, in one lowercase word, as its thoughts and requests are logged (`guard`). */
	protected abstract get kind():string;

	/** At what priority its cases ask the model. */
	protected get priority():number {
		return CASE_PRIORITY;
	}

	/** A judge of `options`, by its `id` made or reconfigured, else made under the first free one of its kind's name. */
	public add(options:TOptions):this {
		const name = upperFirst(this.kind);
		const id = options.id ?? [name, ...range(2, this._judges.size + 2).map((n) => `${name}${n}`)].find((free) => !this._judges.has(free))!;
		return this.configure(id, options);
	}

	/** Judge `id`, made or reconfigured: `options` merge over what it had. */
	public configure(id:string, options:TOptions):this {
		this._judges.set(id, { ...this._judges.get(id), ...defined(options) } as TOptions);
		return this;
	}

	/** Judge `id`'s options. */
	public getJudge(id:string):Readonly<TOptions> | undefined {
		return this._judges.get(id);
	}

	/** Every judge it holds, by id. */
	protected get judges():[string, TOptions][] {
		return [...this._judges];
	}

	/** The criteria a judge of this kind holds `runnerID` to now. */
	public getCriteria(runnerID:string):NamingText | undefined {
		return undefined;
	}

	/** What its judges asked `runnerID` to do that is not seen done yet. */
	public getFixes(runnerID:string):readonly OpenFix[] {
		return [...this._fixes.get(runnerID)?.values() ?? []].flat();
	}

	/** Sets judge `id`'s open fixes for `runnerID` in place of the old ones, which the runner's mind forgets being told. */
	protected setFixes(id:string, runnerID:string, fixes:readonly OpenFix[]):void {
		this.runnerOf(runnerID)?.mind?.forgetRestingOn({ asked: id });
		const all = getOrAdd(this._fixes, runnerID, () => new Map<string, readonly OpenFix[]>());
		if (fixes.length > 0) {
			all.set(id, fixes);
		}
		else {
			all.delete(id);
		}
	}

	public override install():void {
		this.checkVerbs();
	}

	public override verbsChanged():void {
		this.checkVerbs();
	}

	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		this._fixes.delete(runner.id);
	}

	/** Its verdicts are words of its own: a runner's verb of the same name would read as one. */
	private checkVerbs():void {
		const clash = this.verdicts.find((verb) => this.director.verbs.has(verb));
		if (clash) {
			throw new Error(`ArcDirector: '${clash}' is a judge's verdict; a verb of the director may not have its name`);
		}
	}

	/** Whether `options`' judge judges `runner`'s work: it has a mind, and is one its `for` names (default: a gamemaster). */
	protected isJudged(options:TOptions, runner:ArcRunner<TEntity>):boolean {
		return runner.mind !== undefined && (options.for ?? ((one) => this.director.gamemaster(one.id) === one))(runner);
	}

	/** The runner `id`, of any kind. */
	protected runnerOf(id:string):ArcRunner<TEntity> | undefined {
		return this.director.gamemaster(id) ?? this.director.character(id) ?? this.director.collective(id);
	}

	/** Whether `runner` is at rest: running nothing, and neither thinking nor due to think but for a rethink. */
	protected isAtRest(runner:ArcRunner<TEntity>):boolean {
		const mindID = runner.mind?.id ?? runner.id;
		return !runner.busy && !this.director.queue.isThinking(mindID) && !internalsOf(this.director).thoughtDue(mindID, ThoughtReason.Rethink);
	}

	/** All the director's judge features, of every kind. */
	private allJudges():JudgeFeature<TEntity>[] {
		return internalsOf(this.director).features.filter((feature) => feature instanceof JudgeFeature) as JudgeFeature<TEntity>[];
	}

	/** What the runner was asked, for a case's first lines. */
	protected requestLines(ask:JudgeAsk<TEntity>):string[] {
		const lens = ask.runner.mind!;
		return ask.request ? [`${lens.nameOf(ask.runner.voice.id)} was asked:`, indented(showNamingText(ask.request, (id) => lens.nameOf(id)))] : [];
	}

	/** The open criteria that a judge, of any kind, holds `runnerID` to. */
	protected criteriaOf(runnerID:string):NamingText | undefined {
		return this.allJudges().map((judge) => judge.getCriteria(runnerID)).find((one) => one !== undefined);
	}

	/** The criteria and the open fixes every judge holds `runner` to, for a case that judges work toward them. */
	protected openLines(runner:ArcRunner<TEntity>):string[] {
		const lens = runner.mind!;
		const criteria = this.criteriaOf(runner.id);
		const fixes = this.allJudges().flatMap((judge) => judge.getFixes(runner.id)).map((fix) => this.fixLine(fix, runner));
		return [
			...criteria === undefined ? [] : [`Criteria: ${showNamingText(criteria, (id) => lens.nameOf(id))}`],
			...fixes.length > 0 ? ['Asked to fix:', ...fixes.map((line) => `- ${line}`)] : [],
		];
	}

	/**
	 * What stands nearest each thing `text` names, told from it, as the runner sees it (`withSight`): what a check of
	 * where things are needs, since the runner's own sight tells each thing only from where it looks from.
	 */
	protected aroundLines(runner:ArcRunner<TEntity>, text:NamingText):string[] {
		const sight = this.director.getFeature(SightFeature<TEntity>);
		const lens = runner.mind!;
		const body = internalsOf(lens).worldBody();
		const ids = uniq(idsIn(namedText(text)));
		const lines = sight && body !== undefined ? ids.flatMap((id) => {
			const around = sight.around(lens, body, id, AROUND_COUNT);
			return around ? [`- ${lens.nameOf(id) || id}: ${around}`] : [];
		}) : [];
		return lines.length > 0 ? ['Nearest each thing named, from it:', ...lines] : [];
	}

	/** What the runner remembers of what it was asked and is held to, as `options.memories` say, for a case's last lines. */
	private async rememberedLines(ask:JudgeAsk<TEntity>, options:TOptions):Promise<string[]> {
		const about = [ask.request, ask.criteria].flatMap((text) => (text === undefined ? [] : [namedText(text), ' ']));
		const found = await ask.runner.mind!.memory.recalledFor(namingText(joinTextWithIDs(...about)), options.memories?.k ?? DEFAULT_MEMORIES, options.memories?.which);
		return found.length > 0 ? ['Remembered:', ...found.map((line) => `- ${line}`)] : [];
	}

	/** `fix` in `runner`'s names. */
	protected fixLine(fix:OpenFix, runner:ArcRunner<TEntity>):string {
		const lens = runner.mind!;
		const name = (id:string):string => lens.nameOf(id);
		const what = showNamingText(fix.what, name);
		return fix.where === undefined ? what : `${what} (${showNamingText(fix.where, name)})`;
	}

	/** Judge `id`'s verdict on the case `question` asks: steps of its verdict verbs, in ids, or none. */
	protected async judge(id:string, options:TOptions, question:CaseQuestion<TEntity>):Promise<Arc | undefined> {
		const { ask } = question;
		const lens = ask.runner.mind;
		const run = options.model === undefined ? lens?.thinksWith.run : this.director.getModel(options.model)?.run;
		if (!lens || !run) {
			return undefined;
		}
		const tools:{ [name:string]:JudgeToolSpec<TEntity> } = { ...Object.fromEntries((options.tools ?? DEFAULT_TOOLS).flatMap((name) => {
			const spec = this.director.tools.get(name);
			return spec ? [[name, spec]] : [];
		})), ...options.ownTools };
		const judgeCase = new JudgeCase<TEntity>({
			lens,
			ask,
			system: [
				options.purpose ?? this.purpose,
				...compact([this.director.world?.geometry?.tiling]),
				...options.constraints?.length ? ['Rules:', ...options.constraints.map((rule) => `- ${rule}`)] : [],
				...options.instructions ?? [],
				...question.how,
			].join('\n'),
			body: [...question.lines, ...await this.rememberedLines(ask, options)],
			question: question.question,
			verbs: judgeVerbs(question.verbs),
			tools,
			always: options.always && ((calls) => options.always!({ ...ask, tools: calls })),
			toolRounds: question.looksFurther === false ? 0 : options.toolRounds ?? DEFAULT_TOOL_ROUNDS,
			reasoningBudget: options.reasoningBudget ?? DEFAULT_REASONING_BUDGET,
			reasoningWrapUpAt: options.reasoningWrapUpAt ?? DEFAULT_REASONING_WRAP_UP_AT,
			reasoningWrapUpLine: options.reasoningWrapUpLine ?? DEFAULT_REASONING_WRAP_UP_LINE,
			format: options.arcFormat === ArcFormat.Unconstrained ? ArcFormat.Unconstrained : ArcFormat.ArcJSON,
			run,
			priority: this.priority,
			signal: question.signal,
			judging: { judge: id, kind: this.kind, runner: ask.runner.id },
			watch: internalsOf(this.director).listeners.onThought.length > 0 ? (event) => internalsOf(this.director).tell('onThought', event) : undefined,
		});
		const turn = (TURNS.get(ask.runner) ?? Promise.resolve()).then(() => (question.signal?.aborted ? undefined : judgeCase.decide(question.isAsked)));
		TURNS.set(ask.runner, turn.catch(() => undefined));
		try {
			return await turn;
		}
		catch (err) {
			if (!question.signal?.aborted) {
				this.director.log({ name: id, message: `no verdict: ${err instanceof Error ? err.message : String(err)}`, error: true });
			}
			return undefined;
		}
	}

	/** The steps of `verb` in `verdict`. */
	protected said(verdict:Arc | undefined, verb:JudgeVerb):Arc {
		return arcSteps(verdict ?? []).filter((step) => step.verb === verb);
	}

	/** `text` a judge wrote through `runner`'s mind, read into ids with its names. */
	protected wordsOf(text:unknown, runner:ArcRunner<TEntity>):NamingText {
		const names = runner.mind!.persona.names;
		return namingText(parseTextWithIDs(String(text ?? '').trim(), (word) => names.idOf(word)));
	}

	/** The `fix_build` steps of `verdict`, as open fixes. */
	protected fixesIn(verdict:Arc | undefined, runner:ArcRunner<TEntity>):OpenFix[] {
		return this.said(verdict, 'fix_build').map((step) => ({
			what: this.wordsOf(step.args.what, runner),
			...typeof step.args.where === 'string' && step.args.where.trim() ? { where: this.wordsOf(step.args.where, runner) } : {},
		}));
	}

	/** Tells `runner` each of judge `id`'s `fixes`, marked important: `head`, the fix, then where. With `major`, the news wakes it. */
	protected tellFixes(id:string, runner:ArcRunner<TEntity>, fixes:readonly OpenFix[], head:string, major:boolean):void {
		fixes.forEach((fix, i) => {
			const where = fix.where === undefined ? undefined : namedText(fix.where);
			const who = where === undefined ? [] : uniq(idsIn(where));
			runner.tell({
				kind: 'judge_fix',
				key: `judge_fix ${id} ${i}`,
				major,
				restsOn: { asked: id },
				text: namingText(joinTextWithIDs(`IMPORTANT! ${head}: `, namedText(fix.what), ...where === undefined ? [] : [' (', where, ')'])),
				...who.length > 0 ? { who } : {},
			});
		});
	}
}
