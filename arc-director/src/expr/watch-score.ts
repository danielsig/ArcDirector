import { clamp } from '../utils/numbers.js';
import { DEFAULT_TRUE_SCORE, isTruthy, ScoldReason, type ExprVal } from './expr-types.js';

export function clampTrueScore(n:number | undefined):number {
	if (n === undefined || !Number.isFinite(n) || n <= 0 || n > 1) {
		return DEFAULT_TRUE_SCORE;
	}
	return n;
}

export function watchScore(value:ExprVal, trueScore = DEFAULT_TRUE_SCORE):{ score:number; scold?:ScoldReason } {
	const ts = clampTrueScore(trueScore);
	if (value.kind === 'absent') {
		return { score: 0 };
	}
	if (value.kind === 'bool' || value.kind === 'entity') {
		return { score: isTruthy(value) ? ts : 0 };
	}
	if (value.kind === 'number') {
		if (!Number.isFinite(value.value)) {
			return { score: 0, scold: ScoldReason.TypeError };
		}
		if (value.value > 1) {
			return { score: 1, scold: ScoldReason.RawOverOne };
		}
		return { score: clamp(value.value, 0, 1) };
	}
	return { score: 0, scold: ScoldReason.TypeError };
}
