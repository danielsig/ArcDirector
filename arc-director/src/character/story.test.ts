import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { Channel } from '../arc/Channel.js';
import { parseArcText } from '../arc/arc-parse.js';
import type { VerbArgMap } from '../arc/stock-verbs.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { ArcFormat } from '../mind/mind-types.js';
import type { Mind } from '../mind/mind.js';
import type { ShownMemory } from '../mind/MindMemory.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { sleep } from '../turn.js';
import type { QuestEvent } from './QuestsFeature.js';
import { storyProblems } from './story.js';
import { ThreadState, type Story, type StoryThread } from './story-types.js';
import { showNamingText } from './text-with-ids.js';
import { range } from '../utils/collections.js';

/** A story file beside this test's source. */
function storyFile(name:string):Story {
	return JSON.parse(readFileSync(new URL(`../../src/character/stories/${name}.story.json`, import.meta.url), 'utf8')) as Story;
}

const WATCHES = ['hasSignedContract', 'hasRefusedContract', 'isPartySettled', 'isMorning', 'isTransportWrecked', 'hasTakenCharter', 'isChapelOpen', 'isShipBoarded'];

/**
 * A game for stories: the Player, a gamemaster with a small kit of its own, the game's watches by name (each one a
 * flag), its functions over `numbers` and the flags, and a System One that answers `judge` to every question. `players`
 * are the characters the game drives (the Player by default), and the world finds no body for those `bodiless` names.
 */
async function game(judge = 'A', gamemasterKit:string[] = ['say', 'wait', 'tell', 'quest', 'end_quest'], { players = ['Player'], bodiless = [] }:{ players?:string[]; bodiless?:string[] } = {}) {
	const flags = new Set<string>();
	const numbers:{ [name:string]:number } = {};
	const asked:string[] = [];
	const events:QuestEvent[] = [];
	const stub = (verb:string, args:VerbArgMap) => ({ args, channels: Channel.None, handler: () => ({ status: 'ok' as const, verb }) });
	const built = new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async (req) => {
			if (req.maxTokens === 1) {
				asked.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'));
				return { content: judge, toolCalls: [] };
			}
			return { content: 'wait()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster()
			.add('spawn', stub('spawn', { kind: 'string', count: 'number?', by: 'id?', distance: 'number?' }))
			.add('hurt', stub('hurt', { who: 'id', amount: 'number' }))
			.add('attack', stub('attack', { target: 'id' })))
		.withDials((d) => ['boarders', 'dragon_fury', 'river_level', 'wind'].forEach((name) => d.add(name, { min: 0, max: 10, get: () => numbers[name] ?? 0, set: (to:number) => {
			numbers[name] = to;
			return { ok: true };
		} })))
		.withQuests()
		.withDefaultKit({ verbs: ['say', 'wait', 'take_quest', 'drop_quest'] })
		.withWorld({ ...OPEN_WORLD, find: (id) => (bodiless.includes(id) ? undefined : id), geometry: { ...OPEN_WORLD.geometry!, nearRadius: 2 }, getInventory: () => undefined })
		.addRegions({ Ashroad: { from: [500, 500], to: [600, 600] }, Skerries: { center: [900, 900], radius: 10 }, Camp: { center: [50, 50], radius: 5 } })
		.addWatches(Object.fromEntries(WATCHES.map((name) => [name, () => flags.has(name)])))
		.addFunctions({
			flag: ([name]) => ({ kind: 'bool', value: name?.kind === 'string' && flags.has(name.value) }),
			partySize: () => ({ kind: 'number', value: numbers.party ?? 0 }),
			recruits: ([role]) => ({ kind: 'number', value: role?.kind === 'string' ? numbers[role.value] ?? 0 : 0 }),
			hasHired: ([what]) => ({ kind: 'bool', value: what?.kind === 'string' && flags.has(`hired ${what.value}`) }),
			choice: ([name]) => ({ kind: 'string', value: name?.kind === 'string' ? String(numbers[name.value] ?? '') : '' }),
			// Counts how often it is asked.
			asked: () => {
				numbers.asked = (numbers.asked ?? 0) + 1;
				return { kind: 'bool', value: false };
			},
		});
	const director = await players.reduce((d, id) => d.addCharacter(id), built)
		.addCharacter('Guildmaster', { mind: {} })
		.addCharacter('Vharak', { mind: {} })
		.addGamemaster('Gamemaster', { kit: { verbs: gamemasterKit } })
		.connect();
	const quests = director.getQuests()!;
	quests.onQuest((event) => events.push(event));
	/** Sets `name`, and lets a think tick pass. */
	const set = async (...names:string[]):Promise<void> => {
		names.forEach((name) => flags.add(name));
		director.tick(1);
		await sleep(5);
	};
	/** Lets `seconds` of think ticks pass, `step` seconds each. */
	const pass = async (seconds:number, step = 1):Promise<void> => {
		for (let i = 0; i < seconds; i += step) {
			director.tick(step);
			await sleep(1);
		}
	};
	return { director, quests, flags, numbers, asked, events, set, pass };
}

/** The rows of what `mind`'s prompt remembers that tell how a quest ended. */
function heldRows(mind:Mind<string>):ShownMemory[] {
	return (mind.memory.lines().recalled ?? []).filter((row) => row.quest !== undefined);
}

/** A story of one thread for the Player, as `thread` writes it. */
function oneThread(thread:object):Story {
	return { story: 'Test', for: 'Player', threads: [{ name: 'Raid', objective: 'Drive off the raiders', ...thread }] };
}

describe('stories', () => {
	it('reads the tavern story with no problem, and plays its branch through a large party, the barge and the ambush', async () => {
		const { director, quests, flags, numbers, set, events } = await game();
		const tavern = storyFile('the-long-road');
		assert.deepEqual(storyProblems(tavern, director).filter((p) => !p.isAdvice), []);
		quests.addStory(tavern).startStory('TheLongRoad');
		const state = ():{ [thread:string]:string } => Object.fromEntries(Object.entries(quests.getStanding('TheLongRoad')).map(([name, s]) => [name, s.ending ? `${s.state} ${s.ending}` : s.state]));
		assert.deepEqual(state(), { Contract: 'underWay', Recruit: 'waiting', Transport: 'waiting', Journey: 'waiting', Ambush: 'waiting' });
		const told = director.character('Player')!.persona.memory.all().map((row) => row.text);
		assert.ok(told.every((text) => !text.includes('Recruit')), 'a thread that waits is no news');
		await set('hasSignedContract');
		assert.deepEqual(state(), { Contract: 'ended signed', Recruit: 'underWay', Transport: 'underWay', Journey: 'waiting', Ambush: 'waiting' });
		numbers.party = 5;
		await set('hired wagon');
		assert.equal(state().Recruit, 'ended large', 'five is too many for the wagon');
		assert.equal(state().Transport, 'underWay', 'the wagon ending waits on a small party');
		await set('hired barge');
		assert.equal(state().Transport, 'ended barge');
		await set('isMorning');
		assert.equal(state().Journey, 'underWay');
		assert.equal(state().Ambush, 'underWay', 'the gamemaster\'s own chapter begins near the ford');
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.ok(gamemaster.activeVerbs().has('spawn'), 'its kit is granted while it is under way');
		assert.deepEqual(gamemaster.currentKit.kinds, ['Bandit', 'Rockslide']);
		assert.match(quests.promptPart(gamemaster.mind)!.quests!, /- Ambush, yours: Before the party .*\. Kit: spawn \(Bandit, Rockslide\), command, tune \(river_level, wind\)\. Ends:/);
		quests.rule('Journey', 'arrived');
		director.tick(1);
		assert.equal(state().Ambush, 'ended slippedBy');
		assert.ok(!gamemaster.activeVerbs().has('spawn'), 'and taken back as it ends');
		assert.ok(events.some((e) => e.kind === 'ended' && e.quest.story === 'TheLongRoad' && e.part === 'large'));
		flags.clear();
	});

	it('says which threads were missed when the contract is refused', async () => {
		const { quests, set } = await game();
		quests.addStory(storyFile('the-long-road')).startStory('TheLongRoad');
		await set('hasRefusedContract');
		const standing = quests.getStanding('TheLongRoad');
		assert.deepEqual(Object.values(standing).map((s) => s.state), [ThreadState.Ended, ThreadState.Missed, ThreadState.Missed, ThreadState.Missed, ThreadState.Waiting]);
	});

	it('adds the dragon story\'s characters with their memories, and plays its order, tags and memories, its do run whatever its gamemaster\'s kit', async () => {
		const { director, quests, numbers, set } = await game();
		const emberpeak = storyFile('emberpeak');
		assert.deepEqual(storyProblems(emberpeak, director).filter((p) => !p.isAdvice), []);
		quests.addStory(emberpeak).startStory('Emberpeak', { seed: 7 });
		const brakka = director.character('Brakka')!;
		assert.deepEqual(brakka.persona.identity.traits, ['blunt', 'loyal once paid', 'ashamed of Oakham']);
		const backstory = brakka.persona.memory.pinned().find((row) => row.tags[0] === 'backstory')!;
		assert.ok(backstory.segments().some((segment) => segment.id === 'Ilse'), 'the names in its texts are read into ids');
		await set('hasTakenCharter');
		const state = (name:string):string | undefined => quests.getStanding('Emberpeak')[name]?.state;
		assert.equal(state('Recruit'), ThreadState.UnderWay);
		assert.equal(state('HireBrakka'), ThreadState.UnderWay, 'it begins within Recruit');
		await set('hired Brakka', 'hired Orin');
		await set();
		assert.ok(brakka.tags.includes('party'));
		assert.ok(brakka.persona.memory.all().some((row) => showNamingText(row.text).includes('took Player\'s coin')), 'what it gave to remember is kept');
		numbers.party = 2;
		await set('hired horses');
		await set();
		const standing = quests.getStanding('Emberpeak');
		assert.equal(standing.Ride.ending, 'horse');
		assert.equal(standing.OrinWalksOut.ending, 'done', 'horses bought after Orin joined: he walks out');
		assert.equal(standing.HireOrin.ending, 'joined');
		assert.ok(!director.character('Orin')!.tags.includes('party'));
		assert.ok(director.character('Orin')!.persona.memory.all().some((row) => showNamingText(row.text).includes('walked out')));
	});

	it('rolls the same with the same seed, a share of one roll each, and passes over what the dice leave', async () => {
		const SEASICK = oneThread({ endings: [{ name: 'laidLow', chance: 0.5 }, { name: 'green', chance: 0.3 }] });
		const ends = async (seed:number) => {
			const { quests, set, events } = await game();
			quests.addStory(SEASICK).startStory('Test', { seed });
			await set();
			return { ending: quests.getStanding('Test').Raid.ending ?? 'none', passed: events.filter((e) => e.kind === 'passedOver').length };
		};
		const rolls = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(ends));
		assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(ends)), rolls, 'a seed rolls the same every time');
		assert.ok(rolls.some((r) => r.ending === 'laidLow') && rolls.some((r) => r.ending === 'none'));
		assert.ok(rolls.filter((r) => r.ending === 'none').every((r) => r.passed === 2), 'both shares drawn and passed over');
	});

	it('happens at most limit times, and gives up after its attempts until its reset holds', async () => {
		const limited = await game();
		limited.quests.addStory(oneThread({ repeats: { limit: 2 }, starts: [{ name: 'raid', when: 'flag("raid")' }], endings: [{ name: 'off', when: 'flag("off")' }] })).startStory('Test');
		for (let run = 0; run < 3; run++) {
			await limited.set('raid');
			limited.flags.delete('raid');
			await limited.set('off');
			limited.flags.delete('off');
			await limited.set();
		}
		const raid = limited.quests.getStanding('Test').Raid;
		assert.deepEqual([raid.state, raid.endings], [ThreadState.Ended, { off: 2 }]);
		assert.deepEqual(limited.director.evaluate('Gamemaster', 'timesEnded("Raid.off")').value, { kind: 'number', value: 2 });
		const tried = await game();
		tried.quests.addStory(oneThread({ repeats: { attempts: 2, resetWhen: 'flag("reset")' }, starts: [{ name: 'raid', when: 'flag("camp")', chance: 0 }] })).startStory('Test');
		for (let camp = 0; camp < 3; camp++) {
			await tried.set('camp');
			tried.flags.delete('camp');
			await tried.set();
		}
		assert.equal(tried.events.filter((e) => e.kind === 'passedOver').length, 2, 'two tries, then no more');
		assert.equal(tried.quests.getStanding('Test').Raid.state, ThreadState.Waiting, 'not missed: its reset may hold');
		await tried.set('reset', 'camp');
		assert.equal(tried.events.filter((e) => e.kind === 'passedOver').length, 3, 'its reset gives it tries again');
	});

	it('asks a judge as a start comes up; a no is a try, and with one attempt it is never asked again', async () => {
		const { quests, set, asked, events } = await game('B');
		quests.addStory(oneThread({ repeats: { attempts: 1 }, starts: [{ name: 'cruel', when: 'flag("camp")', judge: 'Has the Player been cruel to the crew?' }] })).startStory('Test');
		await set('camp');
		await set();
		assert.equal(asked.length, 1);
		assert.match(asked[0], /cruel to the crew/);
		assert.deepEqual(events.filter((e) => e.kind === 'passedOver').map((e) => e.part), ['cruel']);
		await set();
		assert.equal(asked.length, 1);
		assert.equal(quests.getStanding('Test').Raid.state, ThreadState.Missed);
		const yes = await game('A');
		yes.quests.addStory(oneThread({ starts: [{ name: 'cruel', when: 'flag("camp")', judge: 'Has the Player been cruel?' }] })).startStory('Test');
		await yes.set('camp');
		await yes.set();
		assert.equal(yes.quests.getStanding('Test').Raid.ending, 'done', 'a yes begins it, and with no endings it ends as it begins');
	});

	it('asks a gate\'s judge again after a load made while it was deciding, with no new roll of its chance', async () => {
		const raid = oneThread({ starts: [{ name: 'cruel', when: 'flag("camp")', chance: 0.5, judge: 'Has the Player been cruel?' }] });
		let saves = 0;
		for (const seed of range(1, 9)) {
			const first = await game();
			first.quests.addStory(raid).startStory('Test', { seed });
			first.flags.add('camp');
			const tries = first.quests.getStanding('Test').Raid.quest!.tries!;
			// Ticked with no wait between, so the judge has not answered as the game is saved.
			for (let i = 0; i < 3 && tries.judged === undefined; i++) {
				first.director.tick(1);
			}
			if (tries.judged === undefined) {
				continue;
			}
			saves++;
			const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
			const second = await game();
			second.quests.addStory(raid);
			second.director.load(saved);
			second.flags.add('camp');
			await second.pass(3);
			assert.equal(second.asked.length, 1, `seed ${seed}: its judge is asked again`);
			assert.equal(second.quests.getStanding('Test').Raid.ending, 'done', `seed ${seed}: and its yes begins it`);
		}
		assert.ok(saves > 0, 'a seed whose chance passed');
	});

	it('keeps where its threads stand in a save, and a newer file over it changes only what has not begun', async () => {
		const first = await game();
		const tavern = storyFile('the-long-road');
		first.quests.addStory(tavern).startStory('TheLongRoad');
		await first.set('hasSignedContract');
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		const patched:Story = { ...tavern, threads: [...tavern.threads!.map((t) => (t.name === 'Journey' ? { ...t, objective: 'Ride to the Ashen Pass' } : t.name === 'Recruit' ? { ...t, objective: 'Hire anyone' } : t)), { name: 'Feast', objective: 'Feast at the pass', starts: [{ name: 'arrived', after: ['Journey'] }] }] };
		const second = await game();
		second.quests.addStory(patched);
		second.director.load(saved);
		const standing = second.quests.getStanding('TheLongRoad');
		assert.equal(standing.Contract.ending, 'signed');
		assert.equal(standing.Recruit.quest!.text, 'Hire companions for the road at the Gilded Goat', 'under way: what it began with');
		assert.equal(standing.Journey.quest!.text, 'Ride to the Ashen Pass', 'not begun: what the file says now');
		assert.equal(standing.Feast.state, ThreadState.Waiting, 'a thread new to the file is posted');
	});

	it('pins a thread\'s memories while it is under way, and forgets them as it ends', async () => {
		const { director, quests, set } = await game();
		quests.addStory(oneThread({ memories: [{ text: 'Raiders are on us. Stay close to Player.', knownBy: ['Guildmaster'], tags: ['raiders'] }], starts: [{ name: 'raid', when: 'flag("raid")' }], endings: [{ name: 'off', when: 'flag("off")' }] })).startStory('Test');
		const pinned = ():string[] => director.character('Guildmaster')!.persona.memory.pinned().map((row) => showNamingText(row.text));
		await set('raid');
		assert.deepEqual(pinned(), ['Raiders are on us. Stay close to Player.']);
		await set('off');
		assert.deepEqual(pinned(), []);
	});

	it('lets a gamemaster start a story only where it has a judge, and rule on its threads but never rewrite them', async () => {
		const { director, quests } = await game('A', ['say', 'wait', 'quest', 'drop_quest', 'end_quest', 'start_story']);
		const gamemaster = director.gamemaster('Gamemaster')!;
		const run = (text:string) => gamemaster.enact(parseArcText(text, gamemaster.activeVerbs()));
		quests.addStory({ ...storyFile('the-long-road'), judge: 'Has the Player asked about the Ashen Pass?' });
		quests.addStory({ ...oneThread({}), story: 'Unjudged' });
		assert.match(String((await run('start_story(Unjudged)')).reason), /not yours to start/);
		assert.equal((await run('start_story(TheLongRoad)')).status, 'ok');
		assert.equal(quests.getStanding('TheLongRoad').Contract.state, ThreadState.UnderWay);
		assert.match(String((await run('drop_quest(Contract)')).reason), /Contract is the story's: rule on it with end_quest/);
		assert.equal((await run('end_quest(Contract, signed)')).status, 'ok');
		quests.startStory('TheLongRoad', { ended: { Contract: 'refused' } });
		assert.equal(quests.getStanding('TheLongRoad').Contract.ending, 'refused', 'a story started over, its first thread ruled');
	});

	it('finds every unknown name, missing ending and loop', () => {
		const broken:Story = { story: 'Broken', for: 'Player', threads: [
			{ name: 'A', objective: 'a', starts: [{ name: 'go', after: ['B.wagn'] }], endings: [{ name: 'done', when: 'hasSignedContrat' }] },
			{ name: 'B', objective: 'b', starts: [{ name: 'go', after: ['A'] }], endings: [{ name: 'wagon', when: 'beaconLit() > 1' }] },
			// As a file with typos reads.
			JSON.parse('{ "name": "C", "objective": "c", "repeats": { "times": 2 }, "starts": [{ "name": "go", "chanse": 0.5, "when": "hasEnded(A, \\"wagon\\")" }] }') as StoryThread,
			{ name: 'isMorning', objective: 'd' },
		] };
		return game().then(({ director }) => {
			const messages = storyProblems(broken, director).map((p) => `${p.thread} ${p.part}: ${p.message}`);
			assert.ok(messages.includes('A starts.go.after: B has no ending "wagn": wagon'));
			assert.ok(messages.includes('A endings.done.when: hasSignedContrat: hasSignedContrat is no watch of the game\'s'));
			assert.ok(messages.includes('B endings.wagon.when: beaconLit() > 1: beaconLit() is not a function'));
			assert.ok(messages.some((m) => m.includes('waits on itself')));
			assert.ok(messages.includes('C repeats.times: times is no field of repeats'));
			assert.ok(messages.includes('C starts.go.chanse: chanse is no field of a start or an ending'));
			assert.ok(messages.includes('C starts.go.when: A has no ending "wagon": done'));
			assert.ok(messages.includes('isMorning name: the game reads isMorning as something else: a thread needs a name of its own'));
			assert.throws(() => director.getQuests()!.addStory(broken), /addStory Broken/);
		});
	});

	it('tries a start with no watch again after a rest where it has attempts and no interval, and advises where it would not', async () => {
		const { quests, asked, pass } = await game('B');
		quests.addStory(oneThread({ repeats: { attempts: 3 }, starts: [{ name: 'cruel', judge: 'Has the Player been cruel?' }] })).startStory('Test');
		await pass(400, 5);
		assert.equal(asked.length, 3);
		const advice = storyProblems(oneThread({ repeats: { attempts: 3 }, starts: [{ name: 'go', when: 'flag("x")', chance: 0.5 }] })).filter((p) => p.isAdvice).map((p) => p.part);
		assert.deepEqual(advice, ['starts.go']);
	});

	it('keeps the dice of a thread under way as it began, though its file changes the gate', async () => {
		const duel = (ending:string):Story => oneThread({ endings: [{ name: ending, when: 'flag("won")', chance: 0 }] });
		const first = await game();
		first.quests.addStory(duel('win')).startStory('Test');
		await first.set();
		const second = await game();
		second.quests.addStory(duel('victory'));
		second.director.load(JSON.parse(JSON.stringify(first.director.toJSON())));
		await second.set('won');
		await second.set();
		assert.equal(second.quests.getStanding('Test').Raid.state, ThreadState.UnderWay, 'its win is drawn, and missed');
	});

	it('tries again after each rest while its start holds, as many times as its attempts', async () => {
		const held = await game();
		held.quests.addStory(oneThread({ repeats: { attempts: 3, interval: 60 }, starts: [{ name: 'raid', when: 'flag("camp")', chance: 0 }] })).startStory('Test');
		held.flags.add('camp');
		await held.pass(400, 5);
		assert.equal(held.events.filter((e) => e.kind === 'passedOver').length, 3);
		assert.equal(held.quests.getStanding('Test').Raid.state, ThreadState.Missed, 'its tries spent');
		const judged = await game('B');
		judged.quests.addStory(oneThread({ repeats: { attempts: 3, interval: 60 }, starts: [{ name: 'cruel', judge: 'Has the Player been cruel?' }] })).startStory('Test');
		await judged.pass(400, 5);
		assert.equal(judged.asked.length, 3, 'a judge alone is asked after each rest');
	});

	it('counts its tries from none once as its reset comes to hold, and not again while it holds', async () => {
		const { quests, flags, asked, pass } = await game('B');
		quests.addStory(oneThread({ repeats: { attempts: 1, resetWhen: 'flag("reset")' }, starts: [{ name: 'cruel', judge: 'Has the Player been cruel?' }] })).startStory('Test');
		await pass(10);
		assert.equal(asked.length, 1);
		flags.add('reset');
		await pass(10);
		assert.equal(asked.length, 2, 'asked again as the reset came to hold, once');
		flags.delete('reset');
		await pass(10);
		assert.equal(asked.length, 2);
	});

	it('rolls a thread like the raiders on the road again after each rest, while the road lasts', async () => {
		const raiders = storyFile('emberpeak').threads!.find((thread) => thread.name === 'Raiders')!;
		const { quests, flags, events, pass } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Road', objective: 'Ride the Ashroad', endings: [{ name: 'arrived', when: 'flag("arrived")' }] },
			{ ...raiders, starts: [{ name: 'exposed', when: '!flag("tank")', chance: 0 }], memories: [], endings: [{ name: 'drivenOff', when: 'flag("off")' }] },
		] }).startStory('Test');
		await pass(20 * 60, 10);
		assert.ok(events.filter((e) => e.kind === 'passedOver' && e.quest.name === 'Raiders').length > 1, 'more than one roll on one road');
		flags.add('arrived');
		await pass(1);
		assert.equal(quests.getStanding('Test').Raiders.state, ThreadState.Missed, 'its road is over');
	});

	it('begins a thread that repeats and has no start again after each run', async () => {
		const { quests, set, flags } = await game();
		quests.addStory(oneThread({ repeats: { limit: 2 }, endings: [{ name: 'off', when: 'flag("off")' }] })).startStory('Test');
		await set('off');
		flags.delete('off');
		await set();
		assert.equal(quests.getStanding('Test').Raid.state, ThreadState.UnderWay);
		await set('off');
		assert.deepEqual(quests.getStanding('Test').Raid.endings, { off: 2 });
		assert.equal(quests.getStanding('Test').Raid.state, ThreadState.Ended);
	});

	it('begins a thread within the gamemaster\'s own while that one is under way, and reads a start\'s either-or whole', async () => {
		const { quests, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Chapter', objective: 'Run the chapter', for: 'Gamemaster', starts: [{ name: 'later', when: 'flag("chapter")' }], endings: [{ name: 'over', when: 'flag("over")' }] },
			{ name: 'Side', objective: 'A side job', within: 'Chapter', starts: [{ name: 'go', when: 'flag("x") || flag("y")' }] , endings: [{ name: 'done', when: 'flag("side")' }] },
		] }).startStory('Test');
		await set('y');
		assert.equal(quests.getStanding('Test').Side.state, ThreadState.Waiting, 'its parent has not begun');
		await set('chapter');
		await set();
		assert.equal(quests.getStanding('Test').Side.state, ThreadState.UnderWay);
	});

	it('reads the game\'s watches and its conditions for a player with no body', async () => {
		const { quests, set } = await game('A', undefined, { bodiless: ['Player'] });
		quests.addStory({ story: 'Test', for: 'Player', conditions: { ready: 'true' }, threads: [
			{ name: 'ByWatch', objective: 'a', starts: [{ name: 'go', when: 'isMorning' }], endings: [{ name: 'off', when: 'flag("off")' }] },
			{ name: 'ByCondition', objective: 'b', starts: [{ name: 'go', when: 'ready' }], endings: [{ name: 'off', when: 'flag("off")' }] },
		] }).startStory('Test');
		await set('isMorning');
		const standing = quests.getStanding('Test');
		assert.deepEqual([standing.ByWatch.state, standing.ByCondition.state], [ThreadState.UnderWay, ThreadState.UnderWay]);
	});

	it('keeps each taker\'s copy of a board thread apart: its pins, and how it ended as its gamemaster reads it', async () => {
		const { director, quests, set } = await game('A', undefined, { players: ['Player', 'Ada'] });
		quests.addStory({ story: 'Test', threads: [{ name: 'Bounty', objective: 'Bring a pelt', on: 'Board', each: true, memories: [{ text: 'Wolves hunt at dusk.', tags: ['wolves'] }], endings: [{ name: 'off', when: 'flag("off")' }] }] }).startStory('Test');
		const [player, ada] = ['Player', 'Ada'].map((id) => director.character(id)!);
		await player.enact(parseArcText('take_quest(Bounty)', player.activeVerbs()));
		await ada.enact(parseArcText('take_quest(Bounty)', ada.activeVerbs()));
		await set();
		quests.rule('Bounty', 'off', 'Ada');
		await set();
		assert.deepEqual([player, ada].map((c) => c.persona.memory.pinned().length), [1, 0], 'only Ada\'s pin goes');
		assert.ok(director.isMet('Gamemaster', 'hasEnded(Bounty)'), 'its gamemaster reads every copy');
		assert.ok(!director.isMet('Player', 'hasEnded(Bounty)'), 'a taker reads their own');
		assert.ok(director.gamemaster('Gamemaster')!.persona.memory.all().some((row) => row.quest === 'Bounty'), 'its gamemaster knows how Ada\'s ended');
	});

	it('shows many copies taken of one thread as one row', async () => {
		const { director, quests } = await game('A', undefined, { players: ['Player', 'Ada', 'Bram'] });
		quests.addStory({ story: 'Test', threads: [{ name: 'Bounty', objective: 'Bring a pelt', on: 'Board', each: true, endings: [{ name: 'off', when: 'flag("off")' }] }] }).startStory('Test');
		for (const id of ['Player', 'Ada', 'Bram']) {
			const taker = director.character(id)!;
			await taker.enact(parseArcText('take_quest(Bounty)', taker.activeVerbs()));
		}
		const rows = quests.promptPart(director.gamemaster('Gamemaster')!.mind)!.quests!.split('\n');
		assert.deepEqual(rows.map((row) => row.split(':')[0]), ['- Bounty (3 copies), for Player and Ada and Bram', '- Bounty, up on Board for the taking, from you']);
	});

	it('names at most three takers of many copies, and the taker in each copy\'s outcome', async () => {
		const players = ['Player', 'Ada', 'Bram', 'Cy', 'Dag'];
		const { director, quests, set } = await game('A', undefined, { players });
		quests.addStory({ story: 'Test', threads: [{ name: 'Bounty', objective: 'Bring a pelt', on: 'Board', each: true, endings: [{ name: 'off', when: 'flag("off")' }] }] }).startStory('Test');
		for (const id of players) {
			const taker = director.character(id)!;
			await taker.enact(parseArcText('take_quest(Bounty)', taker.activeVerbs()));
		}
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.match(quests.promptPart(gamemaster.mind)!.quests!, /^- Bounty \(5 copies\), for Player, Ada, Bram and 2 more:/);
		await set('off');
		const outcomes = gamemaster.persona.memory.all().filter((row) => row.quest === 'Bounty').map((row) => showNamingText(row.text));
		assert.deepEqual(outcomes.sort(), players.map((id) => `Bounty ended for ${id}: off.`).sort());
	});

	it('shows its gamemaster a thread another character gives, and caps what recall finds of its quests', async () => {
		const { director, quests, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Charter', objective: 'Take the charter', giver: 'Guildmaster', endings: [{ name: 'sworn', when: 'flag("sworn")' }, { name: 'fled', when: 'hasFallen(Guildmaster)' }] },
			...range(12).map((i) => ({ name: `Heart${i}`, objective: `A heart event ${i}`, starts: [{ name: 'go', when: `flag("h${i}")` }], endings: [{ name: 'seen', when: 'flag("seen")' }] })),
		] }).startStory('Test');
		await set();
		const gamemaster = director.gamemaster('Gamemaster')!.mind;
		assert.match(quests.promptPart(gamemaster)!.quests!, /^- Charter, for Player: Take the charter\./);
		const rows = quests.recalled(gamemaster, { query: 'heart' })!.rows;
		assert.deepEqual([rows.length, rows.at(-1)], [9, 'and 4 more quests: recall one by name']);
	});

	it('asks a taker\'s isOnQuest of the taker in a thread for them', async () => {
		const { quests, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Journey', objective: 'Travel', endings: [{ name: 'there', when: 'flag("there")' }] },
			{ name: 'Aboard', objective: 'Board', starts: [{ name: 'go', when: 'isOnQuest(Journey)' }], endings: [{ name: 'off', when: 'flag("off")' }] },
		] }).startStory('Test');
		await set();
		await set();
		assert.equal(quests.getStanding('Test').Aboard.state, ThreadState.UnderWay);
	});

	it('says how a start or an ending passes where it has no watch: by chance, a judge, or its writer\'s word', async () => {
		const { director, quests, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Raid', objective: 'Drive off the raiders', starts: [{ name: 'exposed', chance: 0.3 }, { name: 'asked', judge: 'Is the camp unguarded?' }], endings: [{ name: 'off', when: 'flag("off")' }] },
			{ name: 'Trial', objective: 'Stand trial', endings: [{ name: 'guilty' }, { name: 'innocent' }] },
		] }).startStory('Test');
		await set();
		const section = quests.promptPart(director.gamemaster('Gamemaster')!.mind)!.quests!;
		assert.match(section, /Ends: guilty, by your word; innocent, by your word\./);
		assert.match(section, /Starts: exposed, by chance; asked, if a judge allows\./);
	});

	it('counts a thread given up as no ending a wire reads, unless it names givenUp, and keeps it as an outcome', async () => {
		const { director, quests, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Recruit', objective: 'Hire', endings: [{ name: 'hired', when: 'flag("hired")' }] },
			{ name: 'Journey', objective: 'Travel', starts: [{ name: 'go', after: ['Recruit'] }], endings: [{ name: 'there', when: 'flag("there")' }] },
			{ name: 'Alone', objective: 'Go alone', starts: [{ name: 'go', after: ['Recruit.givenUp'] }], endings: [{ name: 'there', when: 'flag("there")' }] },
		] }).startStory('Test');
		const player = director.character('Player')!;
		await player.enact(parseArcText('drop_quest(Recruit)', player.activeVerbs()));
		await set();
		const standing = quests.getStanding('Test');
		assert.deepEqual([standing.Journey.state, standing.Alone.state], [ThreadState.Missed, ThreadState.UnderWay]);
		assert.ok(director.gamemaster('Gamemaster')!.persona.memory.all().some((row) => row.quest === 'Recruit'));
	});

	it('lets the game decide whether a player gives up a thread, which then ends as given up', async () => {
		const { director, quests } = await game();
		quests.addStory(oneThread({ endings: [{ name: 'off', when: 'flag("off")' }] })).startStory('Test');
		const player = director.character('Player')!;
		assert.equal((await player.enact(parseArcText('drop_quest(Raid)', player.activeVerbs()))).status, 'ok');
		assert.equal(quests.getStanding('Test').Raid.ending, 'givenUp');
		const sworn = await game();
		sworn.director.getQuests()!.configure({ refusesGivingUp: () => 'an oath binds you to it' });
		sworn.quests.addStory(oneThread({ endings: [{ name: 'off', when: 'flag("off")' }] })).startStory('Test');
		const bound = sworn.director.character('Player')!;
		assert.match(String((await bound.enact(parseArcText('drop_quest(Raid)', bound.activeVerbs()))).reason), /an oath binds you/);
	});

	it('asks a judge once at a time for start_story, waits after a no, tells its gamemaster what it may start, and takes a seed', async () => {
		const no = await game('B', ['say', 'wait', 'start_story']);
		const gamemaster = no.director.gamemaster('Gamemaster')!;
		const run = (text:string) => gamemaster.enact(parseArcText(text, gamemaster.activeVerbs()));
		no.quests.addStory({ ...oneThread({ endings: [{ name: 'off', when: 'flag("off")' }] }), judge: 'Has the Player asked about raiders?' });
		assert.match(no.quests.promptPart(gamemaster.mind)!.quests!, /Stories a judge may start \(start_story\): Test\./);
		const [first, second] = await Promise.all([run('start_story(Test)'), run('start_story(Test)')]);
		assert.deepEqual([first.status, no.asked.length], ['failed', 1]);
		assert.match(String(second.reason), /a judge is deciding on Test already/);
		assert.match(String((await run('start_story(Test)')).reason), /ask again later/);
		assert.equal(no.asked.length, 1);
		assert.equal(no.quests.promptPart(gamemaster.mind), undefined, 'it may not start it while it waits');
		const reloaded = await game('B', ['say', 'wait', 'start_story']);
		reloaded.quests.addStory({ ...oneThread({ endings: [{ name: 'off', when: 'flag("off")' }] }), judge: 'Has the Player asked about raiders?' });
		reloaded.director.load(JSON.parse(JSON.stringify(no.director.toJSON())));
		const again = reloaded.director.gamemaster('Gamemaster')!;
		assert.match(String((await again.enact(parseArcText('start_story(Test)', again.activeVerbs()))).reason), /ask again later/, 'the wait after a no is in the save');
		assert.equal(reloaded.asked.length, 0);
		const yes = await game('A', ['say', 'wait', 'start_story']);
		const master = yes.director.gamemaster('Gamemaster')!;
		yes.quests.addStory({ ...oneThread({ endings: [{ name: 'off', when: 'flag("off")' }] }), judge: 'Has the Player asked about raiders?' });
		assert.equal((await master.enact(parseArcText('start_story(Test, seed=42)', master.activeVerbs()))).status, 'ok');
		assert.equal(yes.quests.getStanding('Test').Raid.quest!.tries!.seed, 42);
	});

	it('loads a save whose board is not in the world, whose holder is not in the game, or whose board copy was taken', async () => {
		const onBoard:Story = { story: 'Test', threads: [{ name: 'Bounty', objective: 'Bring a pelt', on: 'Board', each: true, starts: [{ name: 'go', when: 'flag("go")' }], endings: [{ name: 'off', when: 'flag("off")' }] }] };
		const forAda:Story = { story: 'Later', threads: [{ name: 'Later', objective: 'Later', for: 'Ada', starts: [{ name: 'go', when: 'flag("go")' }] }] };
		const first = await game('A', undefined, { players: ['Player', 'Ada'] });
		first.quests.addStory(onBoard).startStory('Test').addStory(forAda).startStory('Later');
		const player = first.director.character('Player')!;
		await player.enact(parseArcText('take_quest(Bounty)', player.activeVerbs()));
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		const second = await game('A', undefined, { bodiless: ['Board'] });
		second.quests.addStory(onBoard).addStory(forAda);
		second.director.load(saved);
		assert.deepEqual(second.quests.quests.map((q) => [q.name, q.waiting ?? []]), [['Bounty', []], ['Later', ['Ada']], ['Bounty', ['Player']]]);
	});

	it('keeps how a thread ended in mind while a thread that waits on it is under way, and not once that one ends', async () => {
		const { director, quests, set } = await game();
		quests.addStory(storyFile('the-long-road')).startStory('TheLongRoad');
		const gamemaster = director.gamemaster('Gamemaster')!.mind;
		const held = ():string[] => heldRows(gamemaster).map((row) => row.text.replace(/^.*?: /, ''));
		assert.equal(quests.keptInMind(gamemaster), undefined, 'nothing has ended');
		await set('hasSignedContract');
		assert.deepEqual(held(), ['Contract ended: signed. Guildmaster paid Player 30 gold.'], 'Recruit and Transport wait on it, and it shows once');
		await set('hired barge', 'isPartySettled');
		await set('isMorning');
		assert.equal(quests.getStanding('TheLongRoad').Journey.state, ThreadState.UnderWay);
		const kept = quests.keptInMind(gamemaster)!;
		const tied = (name:string) => director.gamemaster('Gamemaster')!.persona.memory.all().find((row) => row.quest === name)!;
		assert.ok(kept(tied('Recruit')) && kept(tied('Transport')), 'Journey waits on both');
		assert.ok(!kept(tied('Contract')), 'nothing under way waits on the contract now');
	});

	it('keeps how a thread within another ended in mind while that one is under way', async () => {
		const { director, quests, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Road', objective: 'Travel the Ashroad', endings: [{ name: 'home', when: 'flag("home")' }] },
			{ name: 'Raiders', objective: 'Fend off raiders', within: 'Road', endings: [{ name: 'robbed', when: 'flag("robbed")', remember: [{ text: 'Raiders robbed us on the Ashroad.', knownBy: ['Guildmaster'] }] }] },
		] }).startStory('Test');
		await set();
		await set('robbed');
		const guildmaster = director.character('Guildmaster')!.mind!;
		const kept = quests.keptInMind(guildmaster)!;
		const rows = director.character('Guildmaster')!.persona.memory.all().filter((row) => row.quest === 'Raiders');
		assert.deepEqual(rows.map((row) => showNamingText(row.text)), ['Raiders robbed us on the Ashroad.'], 'what its ending gives to remember is tied to it');
		assert.ok(kept(rows[0]), 'Road, which it is within, is under way');
		await set('home');
		assert.equal(quests.keptInMind(guildmaster), undefined, 'Road ended');
	});

	it('keeps at most half the room recall has for what it keeps in mind', async () => {
		const { director, quests, set } = await game();
		// The Guildmaster hears of none of them, so only what it keeps in mind brings them to its prompt.
		const done = (flag:string) => [{ name: 'done', when: `flag("${flag}")`, remember: [{ text: `The ${flag} thread is over.`, knownBy: ['Guildmaster'] }] }];
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Alpha', objective: 'a', endings: done('a') },
			{ name: 'Beta', objective: 'b', endings: done('b') },
			{ name: 'Gamma', objective: 'c', endings: done('c') },
			{ name: 'Feast', objective: 'feast', starts: [{ name: 'go', after: ['Alpha', 'Beta', 'Gamma'] }], endings: done('feast') },
		] }).startStory('Test');
		await set('a');
		await set('b');
		await set('c');
		await set();
		const mind = director.character('Guildmaster')!.mind!;
		const all = heldRows(mind);
		assert.deepEqual(all.map((row) => row.quest), ['Gamma', 'Beta', 'Alpha'], 'newest first');
		mind.settings.recallLetters = 4 * Math.max(...all.map((row) => row.text.length)) + 1;
		assert.deepEqual(heldRows(mind).map((row) => row.quest), ['Gamma', 'Beta'], 'two fill half the room');
	});

	it('keeps the newest of each thread\'s outcomes in mind before a second of any', async () => {
		const { director, quests, flags, pass, set } = await game();
		const told = (text:string) => [{ text, knownBy: ['Guildmaster'] }];
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Charter', objective: 'Take the charter', endings: [{ name: 'sworn', when: 'flag("sworn")', remember: told('The charter was sworn.') }] },
			{ name: 'Road', objective: 'Ride the road', starts: [{ name: 'go', after: ['Charter'] }], endings: [{ name: 'there', when: 'flag("there")' }] },
			{ name: 'Raiders', objective: 'Raiders on the road', within: 'Road', repeats: {}, starts: [{ name: 'raid', when: 'flag("camp")' }], endings: [{ name: 'robbed', when: 'flag("robbed")', remember: told('Raiders robbed the party on the road.') }] },
		] }).startStory('Test');
		await set('sworn');
		for (let i = 0; i < 10; i++) {
			await set('camp');
			await set('robbed');
			['camp', 'robbed'].forEach((flag) => flags.delete(flag));
			await pass(60, 60);
		}
		const rows = heldRows(director.character('Guildmaster')!.mind!).map((row) => row.quest);
		assert.ok(rows.includes('Charter') && rows.filter((quest) => quest === 'Raiders').length > 1);
	});

	it('keeps in mind how a copy per taker ended only for the mind whose copy it is', async () => {
		const { director, quests, set } = await game();
		quests.addStory({ story: 'Test', threads: [
			{ name: 'Bounty', objective: 'Bring a pelt', on: 'Board', each: true, endings: [{ name: 'off', when: 'flag("off")' }] },
			{ name: 'Feast', objective: 'Hold the feast', for: 'Gamemaster', starts: [{ name: 'go', after: ['Bounty'] }], endings: [{ name: 'over', when: 'flag("over")' }] },
		] }).startStory('Test');
		const [guildmaster, vharak] = ['Guildmaster', 'Vharak'].map((id) => director.character(id)!);
		await guildmaster.enact(parseArcText('take_quest(Bounty)', guildmaster.activeVerbs()));
		await vharak.enact(parseArcText('take_quest(Bounty)', vharak.activeVerbs()));
		await set();
		quests.rule('Bounty', 'off', 'Vharak');
		await set();
		assert.equal(quests.getStanding('Test').Feast.state, ThreadState.UnderWay);
		assert.equal(quests.keptInMind(guildmaster.mind!), undefined, 'its own copy has not ended');
		const outcome = vharak.persona.memory.all().find((row) => row.quest === 'Bounty')!;
		assert.ok(quests.keptInMind(vharak.mind!)!(outcome));
	});

	it('asks a thread behind a wire, or within one not under way, nothing until the thread it waits on ends', async () => {
		const { quests, numbers, set } = await game();
		quests.addStory({ story: 'Test', for: 'Player', threads: [
			{ name: 'Scout', objective: 'Scout the ford', endings: [{ name: 'seen', when: 'flag("seen")' }] },
			{ name: 'Cross', objective: 'Cross the ford', repeats: { resetWhen: 'asked()' }, starts: [{ name: 'go', after: ['Scout'] }], endings: [{ name: 'over', when: 'flag("over")' }] },
			{ name: 'Eddy', objective: 'Mind the eddy', within: 'Cross', starts: [{ name: 'go', when: 'asked()' }] },
		] }).startStory('Test');
		await set();
		await set();
		assert.equal(numbers.asked ?? 0, 0, 'its watches are not read while Scout is under way');
		await set('seen');
		await set();
		assert.ok((numbers.asked ?? 0) > 0, 'read once Scout ended');
		assert.equal(quests.getStanding('Test').Cross.state, ThreadState.UnderWay);
	});

	it('reads a world thing by its name though a region is called so too', async () => {
		const { director } = await game();
		assert.deepEqual(director.evaluate('Guildmaster', 'isNear(me, Camp, 10)').value, { kind: 'bool', value: true });
	});
});
