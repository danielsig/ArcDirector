import type { ArcDirector } from '../director/ArcDirector.js';
import { durationSeconds } from '../expr/lex.js';
import { internalsOf } from '../internals.js';
import { MIND_DEFAULTS, type Mind } from '../mind/mind.js';
import { spanText } from '../mind/prompt.js';
import type { Dial } from './DialsFeature.js';

/** Fewest and most game seconds `rethink` takes: below, minds would think without pause; 0 is `never`. */
const LEAST = 3;
const MOST = 3600;

/** What `rethink` is set to: game seconds between rethinks, 0 for never, or `default`, the library's. */
export type RethinkPace = number | 'default';

/** The `rethink` dial, with its value for all as a save keeps it (`DialsFeature`'s part of a save). */
export interface RethinkDial extends Dial<RethinkPace> {
	/** The pace `set` gave for all; undefined while the game's own holds. */
	toJSON():RethinkPace | undefined;
	/** The pace for all a save held, set as `set` sets it; none puts the game's own back. */
	load(pace:RethinkPace | undefined):void;
}

/**
 * The library's `rethink` dial, beside the game's: game seconds between the rethinks that ask a mind, unasked, whether
 * to change what it does (`MindSettings.rethinkInterval`). For all, in the director's layer, every mind's own cleared
 * (its spec's and a spawned character's too), so every mind in play takes it; for one mind alone
 * (`for=` a character with one, a collective or one of its characters, or a gamemaster), in that mind's own settings,
 * which its save keeps.
 */
export function rethinkDial<TEntity>(director:ArcDirector<TEntity>):RethinkDial {
	const { runners } = internalsOf(director);
	/** The pace for all `set` gave, and the director's own from before it, which a save with none puts back. */
	let tuned:RethinkPace | undefined;
	let game:number | undefined;
	const setAll = (pace:RethinkPace | undefined):void => {
		if (tuned === undefined) {
			game = director.mindDefaults.rethinkInterval;
		}
		tuned = pace;
		director.withMind({ rethinkInterval: pace === undefined ? game : pace === 'default' ? undefined : pace });
	};
	const unit = ():string | undefined => director.mindDefaults.timeUnit;
	const show = (pace:RethinkPace):string => (pace === 0 ? 'never' : pace === 'default' ? 'default' : `every ${spanText(pace, unit())}`);
	const own = (mind:Mind<TEntity>, pace:RethinkPace | undefined):void => {
		if (pace === undefined || pace === 'default') {
			delete mind.settings.rethinkInterval;
		}
		else {
			mind.settings.rethinkInterval = pace;
		}
		runners.enqueue(mind);
	};
	/** What every mind's own pace and the pace for all are now, to be put back as they were. */
	const kept = ():(()=>void) => {
		const all = runners.minds().map((mind) => [mind, mind.settings.rethinkInterval] as const);
		const was = tuned;
		return () => {
			all.forEach(([mind, pace]) => own(mind, pace));
			setAll(was);
		};
	};
	return {
		get: () => director.mindDefaults.rethinkInterval ?? MIND_DEFAULTS.rethinkInterval,
		set: (pace) => {
			const undo = kept();
			runners.minds().forEach((mind) => own(mind, undefined));
			setAll(pace);
			return { ok: true, undo };
		},
		toJSON: () => tuned,
		load: setAll,
		setFor: (target, pace) => {
			const mind = director.character(target)?.mind ?? director.collective(target)?.mind ?? director.gamemaster(target)?.mind;
			if (!mind) {
				return { ok: false, reason: (name) => `${name(target)} has no mind` };
			}
			const was = mind.settings.rethinkInterval;
			own(mind, pace);
			return { ok: true, undo: () => own(mind, was) };
		},
		getEach: () => Object.fromEntries(runners.minds().flatMap((mind) => (mind.settings.rethinkInterval === undefined ? [] : [[mind.id, mind.settings.rethinkInterval]]))),
		parse: (to) => {
			const word = to.trim().toLowerCase();
			const seconds = word === 'never' ? 0 : word === 'default' ? 'default' : durationSeconds(word) ?? (/^\d+(\.\d+)?$/.test(word) ? Number(word) : undefined);
			return seconds === 0 || seconds === 'default' || (seconds !== undefined && seconds >= LEAST && seconds <= MOST) ? seconds : undefined;
		},
		show,
		takes: `${spanText(LEAST, unit())} to ${spanText(MOST, unit())}, never or default`,
		help: 'how often minds rethink what they do with nothing to wake them',
	};
}
