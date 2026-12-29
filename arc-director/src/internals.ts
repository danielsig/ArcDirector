import type { AcquaintanceFeature, AcquaintanceFields } from './character/AcquaintanceFeature.js';
import type { ArcRunner, RunnerFields } from './character/arc-runner.js';
import type { Character, CharacterFields } from './character/Character.js';
import type { Collective, CollectiveFields } from './collective/Collective.js';
import type { ArcDirector, DirectorFields } from './director/ArcDirector.js';
import type { Feature, FeatureFields } from './director/Feature.js';
import type { MemoryFields, MemoryPool, MemoryPoolFields, MemoryStore } from './memory/store.js';
import type { Mind, MindFields } from './mind/mind.js';
import type { QuestsFeature, QuestsFields } from './character/QuestsFeature.js';
import type { MindMemory, MindMemoryFields } from './mind/MindMemory.js';
import type { TalkFeature, TalkFields } from './mind/TalkFeature.js';
import type { HearingFeature, HearingFields } from './perception/HearingFeature.js';
import type { RelaysFeature, RelaysFields } from './perception/RelaysFeature.js';
import type { STTFeature, STTFields } from './speech/STTFeature.js';
import type { TTSFeature, TTSFields } from './speech/TTSFeature.js';

/**
 * What each library class's constructor handed the director, and the director its parts: closures over its private
 * state, and nothing else, so that state never shows in JSON or as a field in a debugger. `index.ts` does not export this module, and
 * `package.json`'s `exports` blocks a deep import, so only the library reaches it.
 */
const handed = new WeakMap<object, unknown>();

/** Called in a constructor: `hand(this, { … })`. A subclass's joins what its base class handed. */
export function hand(owner:object, internals:object):void {
	handed.set(owner, { ...handed.get(owner) as object, ...internals });
}

/** What `owner`'s constructor handed over. */
export function internalsOf<TEntity>(owner:Character<TEntity>):CharacterFields<TEntity>;
export function internalsOf<TEntity>(owner:Collective<TEntity>):CollectiveFields<TEntity>;
export function internalsOf<TEntity>(owner:ArcRunner<TEntity>):RunnerFields<TEntity>;
export function internalsOf<TEntity>(owner:Mind<TEntity>):MindFields<TEntity>;
export function internalsOf<TEntity>(owner:TalkFeature<TEntity>):TalkFields<TEntity>;
export function internalsOf<TEntity>(owner:RelaysFeature<TEntity>):RelaysFields<TEntity>;
export function internalsOf<TEntity>(owner:HearingFeature<TEntity>):HearingFields<TEntity>;
export function internalsOf<TEntity>(owner:STTFeature<TEntity>):STTFields<TEntity>;
export function internalsOf<TEntity>(owner:TTSFeature<TEntity>):TTSFields<TEntity>;
export function internalsOf<TEntity>(owner:AcquaintanceFeature<TEntity>):AcquaintanceFields<TEntity>;
export function internalsOf<TEntity>(owner:QuestsFeature<TEntity>):QuestsFields<TEntity>;
export function internalsOf<TEntity>(owner:Feature<TEntity>):FeatureFields<TEntity>;
export function internalsOf<TEntity>(owner:ArcDirector<TEntity>):DirectorFields<TEntity>;
export function internalsOf(owner:MemoryStore):MemoryFields;
export function internalsOf(owner:MemoryPool):MemoryPoolFields;
export function internalsOf<TEntity>(owner:MindMemory<TEntity>):MindMemoryFields<TEntity>;
export function internalsOf(owner:object):unknown {
	const internals = handed.get(owner);
	if (!internals) {
		throw new Error('ArcDirector: not a library-made object');
	}
	return internals;
}
