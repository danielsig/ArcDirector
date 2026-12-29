import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { ArcFormat } from './mind-types.js';

type Body = { id:string };

/** A gamemaster with skills, and the Player who asks it things. */
async function workshop(asked:string[], cutoff?:number):Promise<ArcDirector<Body>> {
	return new ArcDirector<Body>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.addFake({ chat: (req) => {
			asked.push(String(req.messages.at(-1)?.content));
			return { content: 'wait()', toolCalls: [] };
		},
		// Near the castle: its title, and a hiding place.
		embed: (texts) => texts.map((text) => (/castle|hide/.test(text) ? [1, 0.1] : /music/.test(text) ? [-1, 0] : [0, 1])),
		models: { main: 'fake', embed: { id: 'embed', embedding: true } } })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({ find: (id) => ({ id }) })
		.withTalk({ inRange: () => false, others: (id) => ['Player', 'Gamemaster'].filter((o) => o !== id), lasts: () => 0 })
		.withSkills((s) => s
			.add('castle', { help: 'a walled castle', when: ['fort', 'stronghold'], text: 'A ring of walls round a yard.', example: 'say("Walls first")' })
			.add('army', { help: 'soldiers in ranks', when: ['soldiers'], text: 'Spawn them in a block.' })
			.add('moat', { help: 'water round walls', text: 'Dig a ring and fill it.' })
			.add('smithing',{ help: 'how to forge', text: 'Heat the iron.', needs: ['forge'] })
			.withMeaning({ cutoff: cutoff ?? 2 }))
		.addCharacter('Player')
		.addGamemaster('Gamemaster', {})
		.connect();
}

describe('SkillsFeature', () => {
	it('shows the two skills the newest line names most, plural or by a when word, the others listed, and none a mind cannot use', async () => {
		const asked:string[] = [];
		const director = await workshop(asked);
		const mind = director.gamemaster('Gamemaster')!.mind!;
		const say = (text:string) => director.character('Player')!.perform(parseArcText(`say("${text}", to=Gamemaster)`, director.verbs)[0]);
		/** The skill in the prompt of a thought now. */
		const section = async ():Promise<string> => {
			await mind.thinkNow({ enact: false });
			return /(?:^|\n)(Skill, [\s\S]*?)(?=\n\n|$)/.exec(asked.at(-1) ?? '')?.[1] ?? '';
		};
		assert.equal(await section(), '');
		await say('Build me a moat round a castle of two forts, a stronghold with an army of soldiers on the walls, and teach me smithing.');
		assert.match(await section(), /^Skill, castle \(a walled castle\): A ring of walls round a yard\.\nFor example:\nsay\("Walls first"\)\nSkill, army \(soldiers in ranks\): Spawn them in a block\.\nOther skills that fit: moat\. recall one to read it\.$/);
		await say('Now raise an army.');
		assert.match(await section(), /^Skill, army/, 'the newest line decides');
		assert.match(director.getSkills()!.recalled(mind, { query: 'stronghold' })?.rows[0] ?? '', /^Skill, castle/);
	});

	it('picks by meaning where the newest line names no skill by its words', async () => {
		const asked:string[] = [];
		const director = await workshop(asked, 0.9);
		const mind = director.gamemaster('Gamemaster')!.mind!;
		await director.character('Player')!.perform(parseArcText('say("Somewhere safe to hide, please.", to=Gamemaster)', director.verbs)[0]);
		await mind.thinkNow({ enact: false });
		assert.match(asked.at(-1)!, /Skill, castle \(a walled castle\)/);
		await director.character('Player')!.perform(parseArcText('say("Play some music.", to=Gamemaster)', director.verbs)[0]);
		await mind.thinkNow({ enact: false });
		assert.doesNotMatch(asked.at(-1)!, /Skill, /, 'nothing near enough');
		const skills = director.getSkills()!;
		skills.add('castle', { ...skills.getSkills().get('castle')!, isByWordsOnly: true });
		await director.character('Player')!.perform(parseArcText('say("Somewhere safe to hide, I said.", to=Gamemaster)', director.verbs)[0]);
		await mind.thinkNow({ enact: false });
		assert.doesNotMatch(asked.at(-1)!, /Skill, castle/, 'by its words alone');
	});

	it('shows no skill that a verb the mind has replaces', async () => {
		const asked:string[] = [];
		const director = await workshop(asked);
		const mind = director.gamemaster('Gamemaster')!.mind!;
		director.getSkills()!.add('village', { help: 'houses round a square', text: 'Spawn each house.', replacedBy: ['say'] });
		await director.character('Player')!.perform(parseArcText('say("Build me a village.", to=Gamemaster)', director.verbs)[0]);
		await mind.thinkNow({ enact: false });
		assert.doesNotMatch(asked.at(-1)!, /Skill, /);
		assert.equal(director.getSkills()!.recalled(mind, { query: 'village' }), undefined);
	});
});
