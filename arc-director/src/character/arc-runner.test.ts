import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { isFree, VerbRegistry } from '../arc/stock-verbs.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { sleep } from '../turn.js';
import { Character } from './Character.js';
import type { Kit } from './character-types.js';

/** A character `A` with kit `kit`, granted `grants` beside it. */
function withKit(kit:Kit, grants:readonly Partial<Kit>[]):Character {
	return new Character<unknown>({ id: 'A', verbs: new VerbRegistry(), body: () => ({}), kit, grantedKits: () => grants });
}

describe('ArcRunner kits', () => {
	it('widens the kinds a kit may spawn to every kind where a granted spawn names none', () => {
		assert.equal(withKit({ verbs: ['spawn'], kinds: ['Wolf'] }, [{ verbs: ['spawn'] }]).refreshKit().kinds, undefined);
	});

	it('joins the kinds of a granted spawn to those of the kit', () => {
		assert.deepEqual(withKit({ verbs: ['spawn'], kinds: ['Wolf'] }, [{ verbs: ['spawn'], kinds: ['Bear'] }]).refreshKit().kinds, ['Wolf', 'Bear']);
		assert.deepEqual(withKit({ verbs: ['go_to'] }, [{ verbs: ['spawn'], kinds: ['Bear'] }]).refreshKit().kinds, ['Bear']);
	});
});

describe('ArcRunner channels', () => {
	it('reads a verb whose channels test needs the body as one that is not free', () => {
		const verbs = new VerbRegistry()
			.add('pour', { args: { item: 'id' }, channels: (c) => c.hands && c.body })
			.add('wave', { args: { item: 'id' }, channels: (c) => c.leftHand || c.rightHand });
		assert.deepEqual([isFree(verbs, 'pour'), isFree(verbs, 'wave')], [false, true]);
	});

	it('marks each step of A while B on the channel it took, two of one verb on either hand', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.add('hold', { args: { item: 'id' }, channels: (c) => c.leftHand || c.rightHand }))
			.withDefaultKit({ verbs: ['hold', 'wait'] })
			.onVerb(() => new Promise<ArcResult>(() => undefined))
			.withWorld({ find: (id) => ({ id }) })
			.addCharacter('Ann')
			.connect();
		const ann = director.character('Ann')!;
		void ann.enact(parseArcText('hold(Torch) while hold(Shield)', ann.verbs));
		await sleep(10);
		assert.deepEqual(ann.programState()!.marks.map((mark) => `${String(mark.step.args.item)} ${mark.channel}`).sort(), ['Shield rightHand', 'Torch leftHand']);
		director.dispose();
	});
});
