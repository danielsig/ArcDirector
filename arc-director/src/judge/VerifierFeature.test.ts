import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcRunner } from '../character/arc-runner.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { chatContentText, type ChatRequest } from '../inference/provider.js';
import { SceneWorldbuilding } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import { sleep } from '../turn.js';
import type { CriteriaVerdict } from './judge-types.js';
import type { VerifierOptions } from './VerifierFeature.js';
import { ArcFormat } from '../mind/mind-types.js';

/** Hears every ruling a Verifier makes on its criteria. */
class CriteriaLog extends Feature<string> {
	public readonly verdicts:CriteriaVerdict[] = [];

	public override criteriaVerified(runner:ArcRunner<string>, verdict:CriteriaVerdict):void {
		this.verdicts.push(verdict);
	}
}

const CRITERIA = '{"steps":[{"verb":"set_criteria","text":"a Bench stands by the Well"}]}';
const FIX = '{"steps":[{"verb":"fix_build","what":"a second Bench","where":"Well"}]}';

/**
 * A meadow with a Well, whose gamemaster builds a Bench when asked, then waits; its verifier writes the criteria, then answers
 * each check from `checks` in turn. `build` is the gamemaster's reply to each ask, in turn; after them it waits. `checked` gets each check request, `thoughts` each of the gamemaster's. With
 * `history`, the map keeps its commits; a thought queued starts only once `processInterval` game seconds passed.
 */
async function meadow(checks:string[], options:VerifierOptions<string> = {}, history = false, processInterval = 0, build:string | string[] = 'spawn(Bench, from=Well, distance=3)') {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } });
	const craft = new SceneWorldbuilding(world, { places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }], kinds: { Bench: { type: 'thing' } } });
	const applied:unknown[] = [];
	if (history) {
		let n = 0;
		Object.assign(craft, { commit: () => ({ [`Bench${++n}`]: { before: null, after: 'by the Well' } }), apply: (values:unknown) => {
			applied.push(values);
			return { ok: true };
		} });
	}
	const checked:ChatRequest[] = [];
	const thoughts:ChatRequest[] = [];
	const guarded:string[] = [];
	const asked:string[] = [];
	const builds = [build].flat();
	const log = new CriteriaLog();
	const director = await new ArcDirector<string>()
		.withPriorityMindQueue({ processInterval })
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0, rethinkInterval: 0 })
		.addFake({ chat: async (req) => {
			const prompt = req.messages.map((m) => chatContentText(m.content)).join('\n');
			if (prompt.includes('What are the criteria?')) {
				asked.push(prompt);
				return { content: CRITERIA, toolCalls: [] };
			}
			if (prompt.includes('Which parts may not run?')) {
				guarded.push(prompt);
				return { content: '{"steps":[{"verb":"approve_build"}]}', toolCalls: [] };
			}
			if (prompt.includes('Are the criteria met now?')) {
				checked.push(req);
				return { content: checks.shift() ?? '{"steps":[{"verb":"approve_build"}]}', toolCalls: [] };
			}
			thoughts.push(req);
			return { content: builds.shift() ?? 'wait()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(craft)
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.addGuard({ id: 'Guard', on: [] })
		.addVerifier(options)
		.addFeature(log)
		.withWorld(world)
		.addCharacter('Player')
		.addGamemaster('Gamemaster', { mind: { skipStrategic: true } })
		.connect();
	const gamemaster = director.gamemaster('Gamemaster')!;
	const told:string[] = [];
	const tell = gamemaster.tell.bind(gamemaster);
	gamemaster.tell = (event) => {
		told.push(`${event.major ? 'major ' : ''}${showNamingText(event.text)}`);
		tell(event);
	};
	gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "Put a bench by the well."`, who: ['Player'], turn: { speakerID: 'Player', text: 'Put a bench by the well.' } });
	/** Ticks until `done`, or 40 ticks. */
	const settle = async (done:()=>boolean = () => false):Promise<void> => {
		for (let i = 0; i < 40 && !done(); i++) {
			director.tick(0.5);
			await sleep(2);
		}
	};
	return { director, gamemaster, checked, thoughts, guarded, asked, told, log, applied, settle };
}

describe('VerifierFeature', () => {
	it('writes the criteria before the build, and checks only once the builder is at rest, not while a thought is due', async () => {
		const { director, gamemaster, checked, settle } = await meadow([], {}, false, 1e6);
		await gamemaster.mind.thinkNow();
		gamemaster.mind.pushEvent({ kind: 'news', text: 'A crow lands.', major: true });
		assert.equal(showNamingText(director.getVerifiers()!.getCriteria('Gamemaster')!), 'a Bench stands by the Well');
		await settle(() => checked.length > 0);
		assert.equal(checked.length, 0, 'a thought is due');
		director.queue.drop(gamemaster.mind.id);
		await settle(() => checked.length > 0);
		assert.equal(checked.length, 1);
		const prompt = checked[0].messages.map((m) => chatContentText(m.content)).join('\n');
		assert.match(prompt, /Gamemaster was asked:\n\tPlayer: "Put a bench by the well\."\nCriteria: a Bench stands by the Well\nRound 1 of 5\.\nAre the criteria met now\? Judge the world, not the plan\./);
		assert.doesNotMatch(prompt, /Watches are Arc expressions/);
	});

	it('writes the criteria of a request with those before it in view, not their criteria', async () => {
		const { gamemaster, asked, log, settle } = await meadow([], {}, false, 0, ['spawn(Bench, from=Well, distance=3)', 'spawn(Bench, from=Well, distance=1)']);
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 0);
		gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "Move it closer."`, who: ['Player'], turn: { speakerID: 'Player', text: 'Move it closer.' } });
		await gamemaster.mind.thinkNow();
		assert.equal(asked.length, 2);
		assert.doesNotMatch(asked[0], /Asked before|asked before/);
		assert.match(asked[1], /Asked before, oldest first:\n\tPlayer: "Put a bench by the well\."\nGamemaster was asked:\n\tPlayer: "Move it closer\."\n/);
		assert.doesNotMatch(asked[1], /a Bench stands by the Well/);
	});

	it('writes criteria anew for a request said again in the same words, once the first is settled', async () => {
		const { gamemaster, asked, checked, log, settle } = await meadow([], {}, false, 0, ['spawn(Bench, from=Well, distance=3)', 'spawn(Bench, from=Well, distance=6)']);
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 0);
		gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "Put a bench by the well."`, who: ['Player'], turn: { speakerID: 'Player', text: 'Put a bench by the well.' } });
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 1);
		assert.deepEqual([asked.length, checked.length, log.verdicts.length], [2, 2, 2], 'criteria written, checked and ruled on for each');
	});

	it('writes no criteria for a reply that changes nothing, and checks nothing', async () => {
		const { director, gamemaster, checked, asked, settle } = await meadow([], {}, false, 0, 'say("No bench will ever be painted", to=Player)');
		await gamemaster.mind.thinkNow();
		await settle();
		assert.equal(asked.length, 0);
		assert.equal(director.getVerifiers()!.getCriteria('Gamemaster'), undefined);
		assert.equal(checked.length, 0);
	});

	it('checks a builder whose queued thought the game holds back, as at rest', async () => {
		const { director, gamemaster, checked, settle } = await meadow([], {}, false, 1e6);
		await gamemaster.mind.thinkNow();
		director.queue.mayThink = () => false;
		gamemaster.mind.pushEvent({ kind: 'news', text: 'A crow lands.', major: true });
		await settle(() => checked.length > 0);
		assert.equal(checked.length, 1);
	});

	it('shows what the builder remembers of the request, of the memories its options keep', async () => {
		const { gamemaster, checked, settle } = await meadow([], { memories: { which: (record) => record.tags.includes('rule') } });
		await gamemaster.mind.memory.remember('The Player wants every bench by the well painted green', ['rule'], 0);
		await gamemaster.mind.memory.remember('I put a bench by the well once before', [], 0);
		await gamemaster.mind.thinkNow();
		await settle(() => checked.length > 0);
		const prompt = checked[0].messages.map((m) => chatContentText(m.content)).join('\n');
		assert.match(prompt, /\nRemembered:\n- [^\n]*The Player wants every bench by the well painted green\n/);
		assert.doesNotMatch(prompt, /once before/);
	});

	it('wakes the builder with each fix, on the conversation it had, and lets met criteria go', async () => {
		const { gamemaster, checked, thoughts, told, log, settle } = await meadow([FIX]);
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 0);
		assert.deepEqual(told, ['major IMPORTANT! Still to do: a second Bench (Well)']);
		const woken = thoughts.find((req) => chatContentText(req.messages.at(-1)!.content).includes('Still to do: a second Bench'));
		assert.deepEqual(woken?.messages.slice(0, 3).map((m) => m.role), ['system', 'user', 'assistant'], 'its last conversation goes on');
		assert.equal(checked.length, 2);
		assert.deepEqual(log.verdicts.map(({ met, round }) => ({ met, round })), [{ met: true, round: 2 }]);
	});

	it('shows a Guard what was asked but not the criteria, which are judged once the work has run', async () => {
		const { director, gamemaster, guarded, told, settle } = await meadow([FIX]);
		director.addGuard({ id: 'Guard', on: ['spawn'] });
		await gamemaster.mind.thinkNow();
		assert.match(guarded[0] ?? '', /Gamemaster was asked:\n\tPlayer: "Put a bench by the well\."\npart1\.arc \(not started\)/);
		assert.doesNotMatch(guarded[0] ?? '', /Criteria/);
		await settle(() => told.length > 0);
		assert.deepEqual(director.getVerifiers()!.getFixes('Gamemaster').map((fix) => [showNamingText(fix.what), fix.where && showNamingText(fix.where)]), [['a second Bench', 'Well']]);
	});

	it('lets the criteria go past its last round, telling the builder without waking it, and says it is the last', async () => {
		const { director, gamemaster, checked, told, log, settle } = await meadow([FIX, FIX], { rounds: 2 });
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 0);
		assert.deepEqual(told, ['major IMPORTANT! Still to do: a second Bench (Well)', 'IMPORTANT! Left undone: a second Bench (Well)']);
		assert.equal(log.verdicts[0]?.met, false);
		assert.match(chatContentText(checked[1].messages[0].content), /This is the last round\. Name only the one fix that matters most\.$/);
		assert.doesNotMatch(chatContentText(checked[0].messages[0].content), /round/);
		assert.equal(director.getVerifiers()!.getCriteria('Gamemaster'), undefined);
	});

	it('checks again after a check with no verdict, spending its round, so a builder at rest is never left unchecked', async () => {
		const { gamemaster, checked, told, log, settle } = await meadow(['no', FIX], { rounds: 4 });
		await gamemaster.mind.thinkNow();
		await settle(() => told.length > 0);
		assert.deepEqual(told, ['major IMPORTANT! Still to do: a second Bench (Well)']);
		assert.equal(checked.length, 2);
		const { log: lost, gamemaster: idle, settle: wait } = await meadow(['no', 'no', 'no', 'no', 'no', 'no'], { rounds: 2 });
		await idle.mind.thinkNow();
		await wait(() => lost.verdicts.length > 0);
		assert.deepEqual(lost.verdicts.map(({ met, round }) => ({ met, round })), [{ met: false, round: 2 }]);
		assert.equal(log.verdicts.length, 0);
	});

	it('takes back a reverted commit and every one after it, offered only where the map keeps its history', async () => {
		const { director, gamemaster, checked, told, applied, settle } = await meadow(['{"steps":[{"verb":"revert_build","commit":1,"why":"start over"}]}'], {}, true);
		await gamemaster.mind.thinkNow();
		await settle(() => told.length > 0);
		assert.match(JSON.stringify(checked[0].responseFormat?.schema), /"revert_build"/);
		assert.match(chatContentText(checked[0].messages[1].content), /Commits of this task, oldest first:\n\t1: made Bench1/);
		assert.deepEqual(applied, [{ Bench1: null }]);
		assert.deepEqual(told, ['major Commit 1 and every one after it were taken back: start over']);
		assert.deepEqual(director.getWorldbuilding()!.getHistory(), []);
	});

	it('checks again after a revert of a commit there is not, as after no verdict', async () => {
		const { gamemaster, checked, told, log, applied, settle } = await meadow(['{"steps":[{"verb":"revert_build","commit":9,"why":"start over"}]}', '{"steps":[{"verb":"approve_build"}]}'], {}, true);
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 0);
		assert.equal(checked.length, 2);
		assert.deepEqual(applied, []);
		assert.deepEqual(told, []);
		assert.deepEqual(log.verdicts.map(({ met, round }) => ({ met, round })), [{ met: true, round: 2 }]);
	});

	it('sees and takes back only the commits of the task at hand, not what was built for one before', async () => {
		const revert = (commit:number):string => `{"steps":[{"verb":"revert_build","commit":${commit},"why":"nobody asked for it"}]}`;
		const { director, gamemaster, checked, told, log, applied, settle } = await meadow(['{"steps":[{"verb":"approve_build"}]}', revert(1), revert(2)], {}, true, 0, ['spawn(Bench, from=Well, distance=3)', 'spawn(Bench, from=Well, distance=6)']);
		await gamemaster.mind.thinkNow();
		await settle(() => log.verdicts.length > 0);
		gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "Put one by the gate too."`, who: ['Player'], turn: { speakerID: 'Player', text: 'Put one by the gate too.' } });
		await gamemaster.mind.thinkNow();
		await settle(() => told.length > 0);
		const rows = chatContentText(checked[1].messages[1].content);
		assert.match(rows, /Commits of this task, oldest first:\n\t2: made Bench2/);
		assert.doesNotMatch(rows, /1: made Bench1/);
		// Told to revert the first task's commit, it reverts nothing and checks again.
		assert.deepEqual(told, ['major Commit 2 and every one after it were taken back: nobody asked for it']);
		assert.equal(applied.length, 1);
		assert.deepEqual(director.getWorldbuilding()!.getHistory(), ['1: made Bench1']);
	});
});
