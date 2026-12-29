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

export interface VerifierOptions<TEntity = unknown> extends JudgeOptions<TEntity> {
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

/** The criteria a Verifier holds a runner to, or the last ones it held it to. Names are kept as ids. */
interface Criteria {
	text:TextWithIDs;
	/** Oldest first: up to {@link REQUESTS_BEFORE} earlier requests, then the one these were written for, each as the mind heard it. */
	requests:readonly TextWithIDs[];
	/** The map's latest commit when these were written. Later ones are this task's: its judge sees and reverts only those. */
	since:number;
	/** Checks so far. */
	round:number;
	/** The runner did something since its last check. */
	isDue:boolean;
	/** Met, or let go after the last round. Kept so a later request can be read with these requests. */
	isSettled:boolean;
	/** Stops the check under way. */
	check?:AbortController;
}

/** Criteria as a save keeps them. */
interface CriteriaJSON {
	judge:string;
	runner:string;
	text:TextWithIDs;
	requests:readonly TextWithIDs[];
	since:number;
	round:number;
	isSettled:boolean;
}

const DEFAULT_ROUNDS = 5;
/** How many earlier requests a new one is read with. They say what "it", or a complaint, is about. */
const REQUESTS_BEFORE = 2;
/** How a Verifier is told to write criteria, for any request. */
const CRITERIA = 'set_criteria(text): what the world must be like once the request is done, naming each thing it is about. Say nothing of anything else there, not even that it stays: what was asked may need it changed or gone. A name, number or place nobody gave stays open. What is to happen when someone later does something is met once it is set to: it need not have happened.';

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
 * Verifiers (`addVerifier`): each holds a runner to the task it was asked last, round after round. It judges nothing
 * done for an earlier task: the whole of the work is for a {@link ReviewerFeature}. A reply to a new request waits
 * until it has written the criteria: what the world must be like once the request is done. Once the runner is at rest (running
 * nothing, neither thinking nor due to think but for a rethink) it checks the world against them: `approve_build()`, and
 * they are met (`Feature.criteriaVerified`); else each `fix_build(what, where?)` is told to the runner, waking it, and the next
 * round waits for it to rest again. A check with no verdict spends its round and comes again. Where the map keeps its history (`withWorldbuilding`), it is shown the commits made
 * since its criteria were written. `revert_build(commit, why)` takes back that commit and every one after it (the earliest,
 * where it names several), never one from before. Past its last round the criteria are let go and the runner told without waking. The criteria of a new request are written with the earlier requests in view, not their criteria, which a small model copies. So a request that corrects an earlier one (a change, a complaint, "it") is read with it, and one for something new stands alone. A check under way is dropped when
 * the runner starts a thought.
 */
export class VerifierFeature<TEntity = unknown> extends JudgeFeature<TEntity, VerifierOptions<TEntity>> {
	/** After a simulation, before the Guard, which reads the criteria. */
	public override readonly order = 92;
	public override readonly saveKey = 'verifier';
	/** By runner id, then by judge id. */
	private readonly _criteria = new Map<string, Map<string, Criteria>>();

	protected override get verdicts():readonly JudgeVerb[] {
		return ['approve_build', 'fix_build', 'revert_build', 'set_criteria'];
	}

	protected override get kind():string {
		return 'verifier';
	}

	protected override get purpose():string {
		return 'You check that the task at hand gets done, and only that: what was built for earlier tasks is not yours to judge. You only judge.';
	}

	public override getCriteria(runnerID:string):NamingText | undefined {
		const open = [...this._criteria.get(runnerID)?.values() ?? []].find((one) => !one.isSettled);
		return open && namingText(open.text);
	}

	/** What `mind`'s thought under way was asked, by its ids, unless judge `id`'s open criteria were written for it. */
	private newRequest(id:string, mind:Mind<TEntity>):TextWithIDs | undefined {
		const brief = mind.getBrief();
		const request = brief === undefined ? undefined : namedText(brief);
		const held = this._criteria.get(mind.voice.id)?.get(id);
		const asked = held?.isSettled ? undefined : held?.requests.at(-1);
		return request && (!asked || asked.join('\u0000') !== request.join('\u0000')) ? request : undefined;
	}

	/** A step of a verb it is on, in a reply to a request a judge has no criteria for yet: held until they are written. */
	public override isReviewed(mind:Mind<TEntity>, step:Step):boolean {
		return this.judges.some(([id, options]) => this.isOn(options, step) && this.isJudged(options, mind.voice) && this.newRequest(id, mind) !== undefined);
	}

	private isOn(options:VerifierOptions<TEntity>, step:Step):boolean {
		return (options.on ?? VERIFIED_VERBS).includes(step.verb);
	}

	/** Whether `arc`, its blocks too, has a step of a verb judge `options` is on. */
	private changesIn(options:VerifierOptions<TEntity>, runner:ArcRunner<TEntity>, arc:Arc):boolean {
		let isFound = false;
		eachStep(arc, runner.verbs, (step) => {
			isFound ||= this.isOn(options, step);
		});
		return isFound;
	}

	/** Writes the criteria of the request `reply` answers, the world as yet unchanged; it turns nothing down. */
	public override async review(reply:HeldReply<TEntity>):Promise<readonly Rejected[]> {
		const runner = reply.mind.voice;
		for (const [id, options] of this.judges) {
			const request = this.isJudged(options, runner) && this.changesIn(options, runner, reply.arc) ? this.newRequest(id, reply.mind) : undefined;
			if (!request || reply.signal?.aborted) {
				continue;
			}
			const ask = { runner, request: namingText(request) };
			const before = this._criteria.get(runner.id)?.get(id)?.requests.slice(-REQUESTS_BEFORE) ?? [];
			const verdict = await this.judge(id, options, {
				ask,
				verbs: ['set_criteria'],
				how: [
					CRITERIA,
					...before.length > 0 ? ['What was asked before is done with, and no criterion. Only where this request changes or corrects it ("move it closer") is it the same task: then write what was asked before, with that change. A line that only tells how something is now ("it is in the water") is a complaint, not a wish: what was asked before still stands, and what it complains of must be gone ("the Bench stands by the Well, none of it in water").'] : [],
				],
				lines: [
					...before.length > 0 ? ['Asked before, oldest first:', ...before.map((one) => indented(showTextWithIDs(one, (who) => runner.mind!.nameOf(who))))] : [],
					...this.requestLines(ask),
				],
				question: 'What are the criteria?',
				// What the request asks is not in the world yet: there is nothing more to look at.
				looksFurther: false,
				signal: reply.signal,
			});
			// Criteria written over several steps are one text.
			const text = this.said(verdict, 'set_criteria').map((step) => step.args.text).filter((part) => typeof part === 'string' && part.trim()).join(' ');
			if (text) {
				this.settle(runner.id, id);
				getOrAdd(this._criteria, runner.id, () => new Map()).set(id, { text: namedText(this.wordsOf(text, runner)), requests: [...before, request], since: this.director.getFeature(WorldbuildingFeature)?.getLastCommit() ?? 0, round: 0, isDue: true, isSettled: false });
				this.setFixes(id, runner.id, []);
			}
		}
		return [];
	}

	public override stepStarts(runner:ArcRunner<TEntity>, step:Step):void {
		this._criteria.get(runner.id)?.forEach((open) => {
			open.isDue = true;
		});
	}

	public override thoughtStarts(mind:Mind<TEntity>):void {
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
				if (runner && options && !open.isSettled && open.isDue && !open.check && this.isAtRest(runner)) {
					void this.check(id, options, runner, open);
				}
			}
		}
	}

	/** One round: whether the world meets `open`, and what comes of it. */
	private async check(id:string, options:VerifierOptions<TEntity>, runner:ArcRunner<TEntity>, open:Criteria):Promise<void> {
		open.isDue = false;
		const check = new AbortController();
		open.check = check;
		const round = open.round + 1;
		const rounds = options.rounds ?? DEFAULT_ROUNDS;
		const building = this.director.getFeature(WorldbuildingFeature);
		const history = building?.getHistory(open.since) ?? [];
		const urgency = (options.urgency ?? urgencyOf)(rounds - round + 1, rounds);
		const lens = runner.mind!;
		const ask = { runner, request: namingText(open.requests.at(-1)!), criteria: namingText(open.text), round, rounds };
		const verdict = await this.judge(id, options, {
			ask,
			verbs: history.length > 0 ? ['approve_build', 'fix_build', 'revert_build'] : ['approve_build', 'fix_build'],
			how: [
				`approve_build() if the world meets the criteria; else fix_build(what, where) for each thing this task still needs${history.length > 0 ? ', or revert_build(commit, why) to take back that commit of this task and every one after it when what they built is beyond repair' : ''}.`,
				...urgency ? [urgency] : [],
			],
			lines: [
				...this.requestLines(ask),
				`Criteria: ${showTextWithIDs(open.text, (one) => lens.nameOf(one))}`,
				...this.aroundLines(runner, namingText(open.text)),
				`Round ${round} of ${rounds}.`,
				...history.length > 0 ? ['Commits of this task, oldest first:', indented(history.join('\n'))] : [],
			],
			question: 'Are the criteria met now? Judge the world, not the plan.',
			signal: check.signal,
		});
		if (open.check === check) {
			open.check = undefined;
		}
		// A model reverts each commit it wants gone, and the earliest takes the later ones with it. A commit from before its task is ignored.
		const reverted = this.said(verdict, 'revert_build').map((step) => Number(step.args.commit)).filter((commit) => Number.isInteger(commit) && commit > open.since);
		const from = reverted.length > 0 ? Math.min(...reverted) : undefined;
		const why = this.said(verdict, 'revert_build').find((step) => Number(step.args.commit) === from)?.args.why;
		const fixes = this.fixesIn(verdict, runner);
		if (check.signal.aborted || this._criteria.get(runner.id)?.get(id) !== open) {
			return;
		}
		open.round = round;
		const isLast = round >= rounds;
		const isReverted = from !== undefined && building?.revert(from).ok === true;
		// A check with no verdict (a revert of a commit there is not counts as none) spends its round and comes again, so
		// criteria are never left unchecked while the runner rests.
		if (!isReverted && fixes.length === 0 && this.said(verdict, 'approve_build').length === 0) {
			if (isLast) {
				this.end(id, runner, { criteria: namingText(open.text), met: false, round });
			}
			else {
				open.isDue = true;
			}
			return;
		}
		if (!isReverted && fixes.length === 0) {
			this.end(id, runner, { criteria: namingText(open.text), met: true, round });
			return;
		}
		if (isReverted) {
			runner.tell({ kind: 'judge_revert', major: !isLast, text: namingText(joinTextWithIDs(`Commit ${from} and every one after it were taken back: `, namedText(this.wordsOf(why, runner)))) });
		}
		if (isLast) {
			this.end(id, runner, { criteria: namingText(open.text), met: false, round, ...fixes.length > 0 ? { missing: namingText(joinTextWithIDs(...fixes.flatMap((fix, i) => (i === 0 ? [namedText(fix.what)] : ['; ', namedText(fix.what)])))) } : {} });
			// Told after its open fixes are cleared, so this line is not forgotten with them.
			this.tellFixes(id, runner, fixes, 'Left undone', false);
			return;
		}
		this.setFixes(id, runner.id, fixes);
		this.tellFixes(id, runner, fixes, 'Still to do', true);
	}

	/** Lets judge `id`'s criteria for `runner` go, as `verdict` ruled, and tells every feature. */
	private end(id:string, runner:ArcRunner<TEntity>, verdict:CriteriaVerdict):void {
		this.settle(runner.id, id);
		this.setFixes(id, runner.id, []);
		internalsOf(this.director).features.forEach((feature) => feature.criteriaVerified(runner, verdict));
	}

	/** Marks judge `id`'s criteria for `runnerID` as settled, and stops the check under way. */
	private settle(runnerID:string, id:string):void {
		const criteria = this._criteria.get(runnerID)?.get(id);
		criteria?.check?.abort();
		if (criteria) {
			criteria.check = undefined;
			criteria.isSettled = true;
		}
	}

	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		super.runnerRemoved(runner);
		this._criteria.get(runner.id)?.forEach((open) => open.check?.abort());
		this._criteria.delete(runner.id);
	}

	public override toJSON():unknown {
		return [...this._criteria].flatMap(([runner, byJudge]) => [...byJudge].map(([judge, { text, requests, since, round, isSettled }]):CriteriaJSON => ({ judge, runner, text, requests, since, round, isSettled })));
	}

	public override load(json:JsonValue | undefined):void {
		this._criteria.forEach((byJudge) => byJudge.forEach((open) => open.check?.abort()));
		this._criteria.clear();
		for (const row of Array.isArray(json) ? json : []) {
			if (isRecord(row) && typeof row.judge === 'string' && typeof row.runner === 'string' && typeof row.round === 'number' && typeof row.since === 'number' && Array.isArray(row.requests) && row.requests.length > 0) {
				getOrAdd(this._criteria, row.runner, () => new Map()).set(row.judge, { text: readTextWithIDs(row.text), requests: row.requests.map(readTextWithIDs), since: row.since, round: row.round, isDue: true, isSettled: row.isSettled === true });
			}
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link VerifierFeature}: a verifier writes the criteria of each new request and checks the world against it once the
		 * runner is at rest, waking it with what is still to do, `rounds` times at most. Its `id` reconfigures the one it
		 * names; without one, another is added (`Verifier`, `Verifier2`).
		 */
		addVerifier(options?:VerifierOptions<TEntity>):this;
		getVerifiers():VerifierFeature<TEntity> | undefined;
	}
}
export function addVerifier<TEntity>(this:ArcDirector<TEntity>, options:VerifierOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(VerifierFeature<TEntity>, () => new VerifierFeature<TEntity>(), (verifiers) => verifiers.add(options));
}
