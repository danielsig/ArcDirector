import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Channel } from '../arc/Channel.js';
import { ArcDirector } from './ArcDirector.js';
import './shortcuts.js';

type Body = { id:string };
type Sword = { name:string; level:number };

function forge():{ director:ArcDirector<Body>; forged:string[] } {
	const forged:string[] = [];
	const director = new ArcDirector<Body>()
		.withVerbs((v) => v.addStock()
			.add('forge', {
				args: { name: 'string', level: 'number' },
				makes: (call):Sword => ({ name: call.args.name as string, level: call.args.level as number }),
				handler: (call) => {
					forged.push(call.args.name as string);
					return { status: 'ok', verb: 'forge' };
				},
			})
			.add('tune', { channels: Channel.None, args: { dial: 'string', to: 'number' }, handler: () => ({ status: 'ok', verb: 'tune' }) }))
		.withWorld({ find: (id) => ({ id }) })
		.addCharacter('Smith', { kit: { verbs: ['forge'] } });
	return { director, forged };
}

describe('VerbConstraintsFeature', () => {
	it('refuses a step whose making its verb\'s constraint turns down, before the handler runs', async () => {
		const { director, forged } = forge();
		director.withVerbConstraints({ forge: (sword:Sword) => (sword.level > 99 ? 'Sword max level cannot exceed 99' : undefined) });
		const smith = director.character('Smith')!;
		const refused = await smith.perform({ verb: 'forge', args: { name: 'Doom', level: 120 } });
		assert.deepEqual([refused.status, refused.reason], ['failed', 'Sword max level cannot exceed 99']);
		assert.equal((await smith.perform({ verb: 'forge', args: { name: 'Edge', level: 40 } })).status, 'ok');
		assert.deepEqual(forged, ['Edge'], 'nothing is made for a refused step');
	});

	it('judges a bodiless runner\'s verb by its args where the verb says nothing of what it makes', async () => {
		const { director } = forge();
		director.addGamemaster('Keeper', { kit: { verbs: ['tune'] } })
			.withVerbConstraints({ tune: (args:{ dial:string; to:number }) => (args.to < 0 ? `${args.dial} cannot go below 0` : undefined) });
		const keeper = director.gamemaster('Keeper')!;
		assert.equal((await keeper.perform({ verb: 'tune', args: { dial: 'wolves', to: -2 } })).reason, 'wolves cannot go below 0');
		assert.equal((await keeper.perform({ verb: 'tune', args: { dial: 'wolves', to: 3 } })).status, 'ok');
	});

	it('keeps each verb\'s latest constraint and throws for a verb there is none of', () => {
		const { director } = forge();
		director.withVerbConstraints({ forge: () => 'no' }).withVerbConstraints({ forge: () => undefined, tune: () => undefined });
		assert.throws(() => director.withVerbConstraints({ smelt: () => undefined }), /no such verb/);
	});
});
