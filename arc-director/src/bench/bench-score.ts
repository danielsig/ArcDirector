import type { Sampling } from '../inference/provider.js';
import type { ArcFormat } from '../mind/mind-types.js';
import { avg, compact, range, sum, sumBy, uniq } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';

/** How hard a case is, 1 to 3. Each bench says what makes its cases harder. */
export type BenchLevel = 1 | 2 | 3;

/**
 * How a trial ended: `success` reached what it asked, `neutral` did not but left things no worse than doing nothing
 * would have, and `harmful` left them worse. A trial that throws (no answer, an invalid one) is harmful too, but for one
 * that throws a {@link ThinkCapError}, which is neutral.
 */
export type BenchOutcome = 'success' | 'neutral' | 'harmful';

/**
 * What a trial throws when one of its thoughts reasoned past the run's think cap ({@link BenchOpts.thinkCap}): it was
 * stopped there, and the trial failed, neither a success nor harm.
 */
export class ThinkCapError extends Error {
	constructor(public readonly cap:number) {
		super(`a thought reasoned past the think cap of ${cap} tokens`);
	}
}

/**
 * A trial's outcome with a rating of how well it did, 0 to 1, for a bench that gives partial credit, and how many times
 * the model's replies were sent back to be repaired, for a bench that counts them.
 */
export interface BenchRated { outcome:BenchOutcome; score:number; repairs?:number }

/**
 * Trials tallied: how many reached their goal, how many did harm (failed ones included), of how many. `mean` is the
 * share that reached it (or the mean rating, where trials rate how well they did), and `se` its standard error over the repeats: how far another run of the same model would
 * likely land from it. None with a single repeat, which cannot tell.
 */
export interface SkillScore { right:number; harmful:number; total:number; mean:number; se?:number }

export interface BenchScore {
	/** Outcomes per skill. */
	skills:{ [key:string]:SkillScore };
	/** Outcomes per {@link BenchLevel}. */
	levels:Record<BenchLevel, SkillScore>;
	/**
	 * Every trial, tallied: the bench's score. Its `mean` is the mean of the skills' means, one vote a skill however many
	 * cases it has, and its `se` comes from theirs. Doing nothing scores 0.
	 */
	total:SkillScore;
	/** Times each case ran. */
	repeats:number;
	/** Mean time the model took per trial, timed with {@link parallel} trials running at once. */
	msPerTrial:number;
	/** The whole run, warm-up included. */
	wallMs:number;
	/** Trials run at once. */
	parallel:number;
	/** Trials that threw: no answer at all. */
	failed:number;
	/** The last failed trial's error. */
	error?:string;
	/** How the model picked its tokens, as the bench ran it: results compare only at the same sampling. */
	sampling?:Sampling;
	/** The seed its cases were drawn at (`Draw`): results compare only at the same seed and repeats. */
	seed?:number;
	/** Mean repairs per trial, where its trials count them ({@link BenchRated.repairs}). */
	repairs?:number;
	/** The Arc format its minds' replies were held in, where the bench pins one: results compare only in the same format. */
	arcFormat?:ArcFormat;
	/** The think cap its thoughts ran under ({@link BenchOpts.thinkCap}): results compare only under the same cap. */
	thinkCap?:number;
	/** Every trial that ended, by case and repeat: what a stopped run resumes from ({@link BenchOpts.resume}). */
	ended:BenchTrialEnd[];
}

/**
 * How one run of a trial ended: its case's `name`, which `repeat`, its outcome and rating, the model's time, its repairs
 * where it counts them, and its error if it threw.
 */
export interface BenchTrialEnd { name:string; repeat:number; outcome:BenchOutcome; score:number; ms:number; repairs?:number; error?:string }

/** Times `work`, the part of a trial the model does, and hands back its result. */
export type Timer = <T>(work:Promise<T>)=>Promise<T>;

/**
 * One scored question. `run` answers how the model did on its `repeat`th run (0 first, and in a quick check), timing
 * the model's part with `time`; a throw is a failure. Trials of one `name` are repeats of one case.
 */
export interface BenchTrial { name:string; skill:string; level:BenchLevel; run:(time:Timer, repeat:number)=>Promise<BenchOutcome | BenchRated> }

export interface BenchOpts {
	/** Progress: `(0, total)` once the warm-up is over, then after each trial. */
	onTrial?:(done:number, total:number)=>void;
	/** Trials run at once, or what tells it once the warm-up is over (a model's slots, once it is loaded). Default 1. */
	parallel?:number | (()=>number);
	/** Times each trial runs. Default 1. */
	repeats?:number;
	/**
	 * A quick check instead of the whole bench: per skill, a trial of each level it plays ({@link quickLevels}), once,
	 * all in one wave as `parallel` allows; a skill with none of those levels plays its first. Each skill scores the
	 * mean of the trials it played. Repeats do not apply. Its scores do not compare with a full run's.
	 */
	quick?:boolean;
	/**
	 * Most tokens a thought may reason, its requests together: one that goes past it is stopped there, and its trial
	 * fails ({@link ThinkCapError}). Recorded in the score, and a run resumed only under the same cap. Default: none. The
	 * trials hold their thoughts to it (`benchArcs`); a bench whose model does not reason has none to hold.
	 */
	thinkCap?:number;
	/** Run once before any trial is timed, so a model that must load is timed like one already loaded. */
	warmUp?:()=>Promise<unknown>;
	/**
	 * Stops the run once it aborts: no trial starts after, and those running end at their next model wait, uncounted.
	 * The score is of the trials that ended.
	 */
	signal?:AbortSignal;
	/** A stopped run's score, run the same way: its trials that ended count again without running, and its time adds to this run's. */
	resume?:BenchScore;
}

/** One trial's run: which trial and repeat, how it ended, and its rating (1 for a success, 0 otherwise, unless it rated itself). */
type Ran = Omit<BenchTrialEnd, 'name'> & { trial:BenchTrial };

/**
 * The levels a quick check plays of each of `skills` skills on `slots` trials at once, as many as fill one wave: the
 * medium one, with the hard one too from twice as many slots as skills, and all three from three times as many. The
 * ArcMaster Bench's 4 skills on 8 slots play medium and hard, 8 trials at once.
 */
export function quickLevels(skills:number, slots:number):BenchLevel[] {
	if (slots >= 3 * skills) {
		return [1, 2, 3];
	}
	return slots >= 2 * skills ? [2, 3] : [2];
}

/** A quick check's trials of `skill` at `levels`: the first of each level it has, else its first trial. */
function quickTrials(trials:BenchTrial[], skill:string, levels:BenchLevel[]):BenchTrial[] {
	const own = trials.filter((t) => t.skill === skill);
	const played = compact(levels.map((level) => own.find((t) => t.level === level)));
	return played.length > 0 ? played : own.slice(0, 1);
}

/**
 * Every trial `repeats` times, `parallel` at a time, tallied per skill and level. Repeats run round after round, so a
 * run stopped early still covers every case alike. A `quick` check plays a few trials per skill once instead, in one
 * wave ({@link quickLevels}).
 */
export async function runBench(trials:BenchTrial[], { onTrial, parallel = 1, repeats = 1, warmUp, quick = false, signal, resume, thinkCap }:BenchOpts = {}):Promise<BenchScore> {
	const t0 = performance.now();
	const rounds = quick ? 1 : Math.max(1, Math.round(repeats));
	// Skills listed in trial order, however the trials finish.
	const names = uniq(trials.map((t) => t.skill));
	// A run under another cap scored other thoughts: it starts over.
	const kept = new Map(resume && resume.thinkCap === thinkCap ? resume.ended.map((end) => [`${end.name}#${end.repeat}`, end]) : []);
	await warmUp?.().catch(() => undefined);
	// Read once the warm-up is over: a model's slots are known only then.
	const slots = Math.max(1, typeof parallel === 'number' ? parallel : parallel());
	const levels = quickLevels(names.length, slots);
	const played = quick ? names.flatMap((skill) => quickTrials(trials, skill, levels)) : trials;
	const total = played.length * rounds;
	onTrial?.(0, total);
	const ran:Ran[] = [];
	/** Runs `trial`'s `repeat`th time, or counts its end from the run resumed; nothing once the run is stopped. */
	const attempt = async (trial:BenchTrial, repeat:number):Promise<void> => {
		const end = kept.get(`${trial.name}#${repeat}`) ?? await runTrial(trial, repeat, signal);
		if (end) {
			ran.push({ ...end, trial });
			onTrial?.(ran.length, total);
		}
	};
	const jobs = range(rounds).flatMap((repeat) => played.map((trial) => () => attempt(trial, repeat)));
	let next = 0;
	const worker = async ():Promise<void> => {
		while (next < jobs.length && !signal?.aborted) {
			await jobs[next++]();
		}
	};
	const workers = clamp(slots, 1, jobs.length);
	await Promise.all(range(workers).map(worker));
	const skills = Object.fromEntries(names.map((skill) => [skill, tally(ran.filter((r) => r.trial.skill === skill))]));
	const byLevel = { 1: tally([]), 2: tally([]), 3: tally([]) } as Record<BenchLevel, SkillScore>;
	for (const level of [1, 2, 3] as const) {
		byLevel[level] = tally(ran.filter((r) => r.trial.level === level));
	}
	const failed = ran.filter((r) => r.error !== undefined);
	const error = failed.at(-1)?.error;
	const counted = ran.filter((r) => r.repairs !== undefined);
	const repairs = counted.length > 0 ? sumBy(counted, (r) => r.repairs!) / counted.length : undefined;
	return {
		skills,
		levels: byLevel,
		total: bySkill(tally(ran), names.map((skill) => skills[skill])),
		repeats: rounds,
		msPerTrial: ran.length > 0 ? sumBy(ran, (r) => r.ms) / ran.length : 0,
		wallMs: performance.now() - t0 + (resume?.wallMs ?? 0),
		parallel: workers,
		failed: failed.length,
		...error ? { error } : {},
		...repairs === undefined ? {} : { repairs },
		...thinkCap === undefined ? {} : { thinkCap },
		ended: ran.map(({ trial, ...end }) => ({ ...end, name: trial.name })),
	};
}

/**
 * `trial`'s `repeat`th run, the model's part timed; a throw is a failure, rated harmful, or neutral for a
 * {@link ThinkCapError}. Once `signal` aborts, its next model wait throws, and it ends undefined: stopped, not failed.
 */
async function runTrial(trial:BenchTrial, repeat:number, signal:AbortSignal | undefined):Promise<BenchTrialEnd | undefined> {
	const stopped = signal && new Promise<never>((resolve, stop) => {
		const abort = ():void => stop(new Error('stopped'));
		if (signal.aborted) {
			abort();
		}
		signal.addEventListener('abort', abort, { once: true });
	});
	stopped?.catch(() => undefined);
	let ms = 0;
	const time:Timer = async (work) => {
		const start = performance.now();
		try {
			return await (stopped ? Promise.race([work, stopped]) : work);
		}
		finally {
			ms += performance.now() - start;
		}
	};
	try {
		const ended = await trial.run(time, repeat);
		return typeof ended === 'string'
			? { name: trial.name, repeat, outcome: ended, score: ended === 'success' ? 1 : 0, ms }
			: { name: trial.name, repeat, outcome: ended.outcome, score: ended.score, ms, ...ended.repairs === undefined ? {} : { repairs: ended.repairs } };
	}
	catch (err) {
		return signal?.aborted ? undefined : { name: trial.name, repeat, outcome: err instanceof ThinkCapError ? 'neutral' : 'harmful', score: 0, ms, error: err instanceof Error ? err.message : String(err) };
	}
}

/**
 * `ran` tallied. The standard error comes from how much each case's own outcome varied over its repeats: the noise
 * between runs of one model, not the spread between easy and hard cases, which every run shares.
 */
function tally(ran:Ran[]):SkillScore {
	const right = ran.filter((r) => r.outcome === 'success').length;
	const harmful = ran.filter((r) => r.outcome === 'harmful').length;
	const total = ran.length;
	const byCase = new Map<string, number[]>();
	for (const { trial, score } of ran) {
		byCase.set(trial.name, [...byCase.get(trial.name) ?? [], score]);
	}
	const runs = [...byCase.values()];
	// The variance of a mean of case means: each case's sample variance over its own runs, averaged in.
	const se = runs.length > 0 && runs.every((xs) => xs.length > 1)
		? Math.sqrt(sumBy(runs, (xs) => variance(xs) / xs.length)) / runs.length
		: undefined;
	const mean = avg(ran.map((r) => r.score)) ?? 0;
	return { right, harmful, total, mean, ...se === undefined ? {} : { se } };
}

/**
 * Every trial's counts, with the mean of the `skills`' means, one vote each, and the standard error of that mean from theirs
 * (none while one of them cannot tell its own).
 */
function bySkill({ right, harmful, total }:SkillScore, skills:SkillScore[]):SkillScore {
	const errors = skills.map((s) => s.se);
	const se = skills.length > 0 && errors.every((e) => e !== undefined) ? Math.sqrt(sumBy(errors, (e) => e! ** 2)) / skills.length : undefined;
	return { right, harmful, total, mean: avg(skills.map((s) => s.mean)) ?? 0, ...se === undefined ? {} : { se } };
}

/** Sample variance (n − 1). */
function variance(xs:number[]):number {
	const mean = sum(xs) / xs.length;
	return sumBy(xs, (x) => (x - mean) ** 2) / (xs.length - 1);
}
