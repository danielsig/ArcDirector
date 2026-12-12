import { eachStep, type Arc, type Step } from '../arc/arc-types.js';
import type { Rejected } from '../arc/compile.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { joinTextWithIDs, namedText, namingText, readTextWithIDs, showTextWithIDs, type NamingText, type TextWithIDs } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { HeldReply } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import { isRecord, type JsonValue } from '../json.js';
import { LAND_VERBS } from '../land/LandSurvey.js';
import type { Mind } from '../mind/mind.js';
import { indented } from '../text.js';
import { getOrAdd, uniq } from '../utils/collections.js';
import { WORLDBUILDING_VERB_DEFS, WorldbuildingFeature } from '../world/WorldbuildingFeature.js';
import { JudgeFeature } from './JudgeFeature.js';
import type { CriteriaVerdict, JudgeOptions } from './judge-types.js';
import { GUARDED_VERBS, type JudgeVerb } from './judge-verbs.js';

export interface VerifierOptions<TCtx = unknown> extends JudgeOptions<TCtx> {
	/**
	 * The verbs that change what it checks: a reply to a new request has its criteria written before the first of their
	 * steps starts, and a reply with none of them (a rule kept, a question answered) has none. Default {@link VERIFIED_VERBS}.
	 */
	on?:readonly string[];
	/** Checks of one set of criteria: past the last, they are let go. Default 5. */
	rounds?:number;
	/**
	 * A line added to its system prompt for a check with `left` rounds of `total` to go, this one among them; none adds
	 * nothing. Default: from half the rounds on, to keep fixes short, and on the last, to name only the one that matters most.
	 */
	urgency?:(left:number, total:number)=>string | undefined;
}

/** Criteria a Verifier holds a runner to, in ids. */
interface OpenCriteria {
	text:TextWithIDs;
	/** The request it was written for, as its mind heard it. */
	request:TextWithIDs;
	/** Checks so far. */
	round:number;
	/** The runner did something since its last check. */
	isDue:boolean;
	/** Stops the check under way. */
	check?:AbortController;
}

/** Criteria as a save keeps them. */
interface CriteriaJSON {
	judge:string;
	runner:string;
	text:TextWithIDs;
	request:TextWithIDs;
	round:number;
}

const DEFAULT_ROUNDS = 5;

/** The verbs a Verifier is on unless set: world-building's, and those a Guard is on. */
export const VERIFIED_VERBS:readonly string[] = uniq([...Object.keys(WORLDBUILDING_VERB_DEFS), ...LAND_VERBS, ...GUARDED_VERBS]);

/** The default urgency: from half the rounds on, then the last round. */
function urgencyOf(left:number, total:number):string | undefined {
	if (left <= 1) {
		return 'This is the last round. Name only the one fix that matters most.';
	}
	return left <= total / 2 ? `${left} rounds are left. Keep each fix short and tell the builder to hurry.` : undefined;
}

/**
 * Verifiers (`addVerifier`): each holds a runner to what it was asked, round after round. A reply to a new request waits
 * until it has written the criteria: what the world must be like once the request is done. Once the runner is at rest (running
 * nothing, neither thinking nor due to think but for a rethink) it checks the world against them: `approve()`, and
 * they are met (`Feature.criteriaVerified`); else each `fix(what, where?)` is told to the runner, waking it, and the next
 * round waits for it to rest again, and a check with no verdict spends its round and comes again; where the map keeps its history (`withWorldbuilding`), `revert(commit, why)` takes back
 * that commit and every one after it (the earliest, where it names several). Past its last round the criteria are let go and the runner told without waking. A check under way is dropped when
 * the runner starts a thought.
 */
export class VerifierFeature<TCtx = unknown> extends JudgeFeature<TCtx, VerifierOptions<TCtx>> {
	/** After a simulation, before the Guard, which reads the criteria. */
	public override readonly order = 92;
	public override readonly saveKey = 'verifier';
	/** By runner id, then by judge id. */
	private readonly _criteria = new Map<string, Map<string, OpenCriteria>>();

	protected override get verdicts():readonly JudgeVerb[] {
		return ['approve', 'fix', 'revert', 'criteria'];
	}

	protected override get kind():string {
		return 'verifier';
	}

	protected override get purpose():string {
		return 'You check that what was asked gets done. You only judge.';
	}

	public override getCriteria(runnerID:string):NamingText | undefined {
		const open = [...this._criteria.get(runnerID)?.values() ?? []][0];
		return open && namingText(open.text);
	}

	/** What `mind`'s thought under way was asked, by its ids, unless judge `id`'s criteria were written for it. */
	private newRequest(id:string, mind:Mind<TCtx>):TextWithIDs | undefined {
		const brief = mind.getBrief();
		const request = brief === undefined ? undefined : namedText(brief);
		const asked = this._criteria.get(mind.voice.id)?.get(id)?.request;
		return request && (!asked || asked.join('\u0000') !== request.join('\u0000')) ? request : undefined;
	}

	/** A step of a verb it is on, in a reply to a request a judge has no criteria for yet: held until they are written. */
	public override isReviewed(mind:Mind<TCtx>, step:Step):boolean {
		return this.judges.some(([id, options]) => this.isOn(options, step) && this.isJudged(options, mind.voice) && this.newRequest(id, mind) !== undefined);
	}

	private isOn(options:VerifierOptions<TCtx>, step:Step):boolean {
		return (options.on ?? VERIFIED_VERBS).includes(step.verb);
	}

	/** Whether `arc`, its blocks too, has a step of a verb judge `options` is on. */
	private changesIn(options:VerifierOptions<TCtx>, runner:ArcRunner<TCtx>, arc:Arc):boolean {
		let isFound = false;
		eachStep(arc, runner.verbs, (step) => {
			isFound ||= this.isOn(options, step);
		});
		return isFound;
	}

	/** Writes the criteria of the request `reply` answers, the world as yet unchanged; it turns nothing down. */
	public override async review(reply:HeldReply<TCtx>):Promise<readonly Rejected[]> {
		const runner = reply.mind.voice;
		for (const [id, options] of this.judges) {
			const request = this.isJudged(options, runner) && this.changesIn(options, runner, reply.arc) ? this.newRequest(id, reply.mind) : undefined;
			if (!request || reply.signal?.aborted) {
				continue;
			}
			const ask = { runner, request: namingText(request) };
			const verdict = await this.judge(id, options, {
				ask,
				verbs: ['criteria'],
				how: ['criteria(text): what the world must be like once the request is done, naming each thing it is about. Only what the request asks: a name, number or place it leaves open stays open.'],
				lines: this.requestLines(ask),
				question: 'What are the criteria?',
				// What the request asks is not in the world yet: there is nothing more to look at.
				looksFurther: false,
				signal: reply.signal,
			});
			// Criteria written over several steps are one text.
			const text = this.said(verdict, 'criteria').map((step) => step.args.text).filter((part) => typeof part === 'string' && part.trim()).join(' ');
			if (text) {
				this.stop(runner.id, id);
				getOrAdd(this._criteria, runner.id, () => new Map()).set(id, { text: namedText(this.wordsOf(text, runner)), request, round: 0, isDue: true });
				this.setFixes(id, runner.id, []);
			}
		}
		return [];
	}

	public override stepStarts(runner:ArcRunner<TCtx>, step:Step):void {
		this._criteria.get(runner.id)?.forEach((open) => {
			open.isDue = true;
		});
	}

	public override thoughtStarts(mind:Mind<TCtx>):void {
		this._criteria.get(mind.voice.id)?.forEach((open) => {
			open.check?.abort();
			open.check = undefined;
			open.isDue = true;
		});
	}

	public override afterMoves():void {
		for (const [runnerID, byJudge] of this._criteria) {
			const runner = this.runnerOf(runnerID);
			for (const [id, open] of byJudge) {
				const options = this.getJudge(id);
				if (runner && options && open.isDue && !open.check && this.isAtRest(runner)) {
					void this.check(id, options, runner, open);
				}
			}
		}
	}

	/** One round: whether the world meets `open`, and what comes of it. */
	private async check(id:string, options:VerifierOptions<TCtx>, runner:ArcRunner<TCtx>, open:OpenCriteria):Promise<void> {
		open.isDue = false;
		const check = new AbortController();
		open.check = check;
		const round = open.round + 1;
		const rounds = options.rounds ?? DEFAULT_ROUNDS;
		const building = this.director.getFeature(WorldbuildingFeature);
		const history = building?.getHistory() ?? [];
		const urgency = (options.urgency ?? urgencyOf)(rounds - round + 1, rounds);
		const lens = runner.mind!;
		const ask = { runner, request: namingText(open.request), criteria: namingText(open.text), round, rounds };
		const verdict = await this.judge(id, options, {
			ask,
			verbs: history.length > 0 ? ['approve', 'fix', 'revert'] : ['approve', 'fix'],
			how: [
				`approve() if the world meets the criteria; else fix(what, where) for each thing still to do${history.length > 0 ? ', or revert(commit, why) to take back that commit and every one after it when what they built is beyond repair' : ''}.`,
				...urgency ? [urgency] : [],
			],
			lines: [
				...this.requestLines(ask),
				`Criteria: ${showTextWithIDs(open.text, (one) => lens.nameOf(one))}`,
				...this.aroundLines(runner, namingText(open.text)),
				`Round ${round} of ${rounds}.`,
				...history.length > 0 ? ['Commits, oldest first:', indented(history.join('\n'))] : [],
			],
			question: 'Are the criteria met now? Judge the world, not the plan.',
			signal: check.signal,
		});
		if (open.check === check) {
			open.check = undefined;
		}
		// Each commit a model reverts is one it wants gone: the earliest takes the rest with it.
		const reverted = this.said(verdict, 'revert').map((step) => Number(step.args.commit)).filter(Number.isInteger);
		const from = reverted.length > 0 ? Math.min(...reverted) : undefined;
		const why = this.said(verdict, 'revert').find((step) => Number(step.args.commit) === from)?.args.why;
		const fixes = this.fixesIn(verdict, runner);
		if (check.signal.aborted || this._criteria.get(runner.id)?.get(id) !== open) {
			return;
		}
		open.round = round;
		const isLast = round >= rounds;
		// A check with no verdict spends its round and comes again, so criteria are never left unchecked while the runner rests.
		if (from === undefined && fixes.length === 0 && this.said(verdict, 'approve').length === 0) {
			if (isLast) {
				this.end(id, runner, { criteria: namingText(open.text), met: false, round });
			}
			else {
				open.isDue = true;
			}
			return;
		}
		if (from === undefined && fixes.length === 0) {
			this.end(id, runner, { criteria: namingText(open.text), met: true, round });
			return;
		}
		const reset = from === undefined ? undefined : building?.revert(from);
		if (reset?.ok) {
			runner.tell({ kind: 'judge_revert', major: !isLast, text: namingText(joinTextWithIDs(`Commit ${from} and every one after it were taken back: `, namedText(this.wordsOf(why, runner)))) });
		}
		if (isLast) {
			this.tellFixes(runner, fixes, 'Left undone', false);
			this.end(id, runner, { criteria: namingText(open.text), met: false, round, ...fixes.length > 0 ? { missing: namingText(joinTextWithIDs(...fixes.flatMap((fix, i) => (i === 0 ? [namedText(fix.what)] : ['; ', namedText(fix.what)])))) } : {} });
			return;
		}
		this.setFixes(id, runner.id, fixes);
		this.tellFixes(runner, fixes, 'Still to do', true);
	}

	/** Lets judge `id`'s criteria for `runner` go, as `verdict` ruled, and tells every feature. */
	private end(id:string, runner:ArcRunner<TCtx>, verdict:CriteriaVerdict):void {
		this.stop(runner.id, id);
		this.setFixes(id, runner.id, []);
		internalsOf(this.director).features.forEach((feature) => feature.criteriaVerified(runner, verdict));
	}

	/** Drops judge `id`'s criteria for `runnerID`, and its check under way. */
	private stop(runnerID:string, id:string):void {
		const byJudge = this._criteria.get(runnerID);
		byJudge?.get(id)?.check?.abort();
		byJudge?.delete(id);
	}

	public override runnerRemoved(runner:ArcRunner<TCtx>):void {
		super.runnerRemoved(runner);
		this._criteria.get(runner.id)?.forEach((open) => open.check?.abort());
		this._criteria.delete(runner.id);
	}

	public override toJSON():unknown {
		return [...this._criteria].flatMap(([runner, byJudge]) => [...byJudge].map(([judge, { text, request, round }]) => ({ judge, runner, text, request, round })));
	}

	public override load(json:JsonValue | undefined):void {
		this._criteria.forEach((byJudge) => byJudge.forEach((open) => open.check?.abort()));
		this._criteria.clear();
		for (const row of Array.isArray(json) ? json : []) {
			if (isRecord(row) && typeof row.judge === 'string' && typeof row.runner === 'string' && typeof row.round === 'number') {
				getOrAdd(this._criteria, row.runner, () => new Map()).set(row.judge, { text: readTextWithIDs(row.text), request: readTextWithIDs(row.request), round: row.round, isDue: true });
			}
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/**
		 * {@link VerifierFeature}: a verifier writes the criteria of each new request and checks the world against it once the
		 * runner is at rest, waking it with what is still to do, `rounds` times at most. Its `id` reconfigures the one it
		 * names; without one, another is added (`Verifier`, `Verifier2`).
		 */
		addVerifier(options?:VerifierOptions<TCtx>):this;
		getVerifiers():VerifierFeature<TCtx> | undefined;
	}
}
export function addVerifier<TCtx>(this:ArcDirector<TCtx>, options:VerifierOptions<TCtx> = {}):ArcDirector<TCtx> {
	return this.configureFeature(VerifierFeature<TCtx>, () => new VerifierFeature<TCtx>(), (verifiers) => verifiers.add(options));
}
