import type { ArcDirector } from '../director/ArcDirector.js';
import { inLineOfSight } from '../world/lookup.js';
import { SightFeature } from './SightFeature.js';

/**
 * Whether character `toID` makes out what `fromID` says, as they stand now: in talk's range and clear of what stops words
 * (`withTalk`), else by hearing's measure (`withHearing`); with neither, whether it sees `fromID` (`withSight`), else
 * whether light passes between them.
 */
export function makesOut<TEntity>(director:ArcDirector<TEntity>, fromID:string, toID:string):boolean {
	const talk = director.getTalk();
	if (talk) {
		return talk.sense.inRange(fromID, toID) && talk.clear(fromID, toID);
	}
	const hearing = director.getHearing();
	if (hearing) {
		return hearing.speech(fromID, toID) === 'words';
	}
	return director.getFeature(SightFeature)?.sees(fromID, toID) ?? inLineOfSight(director.world, fromID, toID);
}
