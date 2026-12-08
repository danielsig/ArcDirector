/**
 * `arc-director/utils`: the small list, object, number and text helpers the library is written with, for a game to use
 * the same way. Plain functions, so each ports as it is.
 */
export { avg, compact, countBy, defined, getOrAdd, groupBy, isEqual, mapValues, maxBy, minBy, partition, pickBy, range, sortBy, sum, sumBy, toMap, uniq, uniqBy } from './collections.js';
export { clamp, round } from './numbers.js';
export { lowerFirst, upperFirst } from '../text.js';
