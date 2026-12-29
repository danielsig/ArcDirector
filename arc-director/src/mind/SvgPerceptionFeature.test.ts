import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { ChatRequest } from '../inference/provider.js';
import { Axes } from '../world/axes.js';
import { ArcFormat } from './mind-types.js';

type Body = { id:string; point:[number, number] };

const BLADE_SVG = '<svg viewBox="-200 -100 650 200"><polygon id="blade" class="single_edge" points="0,-50 400,-40 0,-100"/></svg>';

function userPrompt(asked:readonly ChatRequest[], thread:string):string {
	const req = asked.find((r) => r.thread === thread);
	const msg = req?.messages.find((m) => m.role === 'user');
	return typeof msg?.content === 'string' ? msg.content : '';
}

describe('SvgPerceptionFeature', () => {
	it('injects host-rendered SVG into a character prompt and records the last view', async () => {
		const asked:ChatRequest[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				asked.push(req);
				return { content: 'inspect()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock().add('inspect', { args: {}, help: 'Inspect.' }))
			.withDefaultKit({ verbs: ['inspect'] })
			.withWorld({ find: (id) => ({ id, point: [0, 0] }) })
			.withSvgPerception({
				render: (id) => id === 'Odo' ? { svg: BLADE_SVG, intro: 'Blade on the workbench (mm):' } : undefined,
			})
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Odo', { mind: {} })
			.addCharacter('Mira', { mind: {} })
			.connect();

		await director.character('Odo')!.mind!.tick(1);
		await director.character('Mira')!.mind!.tick(1);

		const odoPrompt = userPrompt(asked, 'Odo');
		const miraPrompt = userPrompt(asked, 'Mira');
		assert.match(odoPrompt, /Blade on the workbench \(mm\):/);
		assert.ok(odoPrompt.includes(BLADE_SVG), 'Odo sees the rendered SVG');
		assert.equal(miraPrompt.includes(BLADE_SVG), false, 'Mira sees nothing when render returns undefined');
		assert.equal(director.getSvgPerception()!.lastOf('Odo')?.svg, BLADE_SVG);
		assert.equal(director.getSvgPerception()!.lastOf('Mira'), undefined);
		director.dispose();
	});

	it('respects isInPrompt scoping and survives render errors without aborting a thought', async () => {
		const asked:ChatRequest[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				asked.push(req);
				return { content: 'inspect()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock().add('inspect', { args: {}, help: 'Inspect.' }))
			.withDefaultKit({ verbs: ['inspect'] })
			.withWorld({ find: (id) => ({ id, point: [0, 0] }) })
			.withSvgPerception({
				isInPrompt: (id) => id === 'Odo',
				render: async () => {
					throw new Error('offline renderer');
				},
			})
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Odo', { mind: {} })
			.connect();

		await director.character('Odo')!.mind!.tick(1);
		assert.equal(asked.length, 1, 'thought still runs when render fails');
		assert.equal(userPrompt(asked, 'Odo').includes('<svg'), false);
		director.dispose();
	});

	it('coexists with MapFeature when both supply PromptPart.map', async () => {
		const asked:ChatRequest[] = [];
		const entities:{ readonly [id:string]:Body } = {
			Gamemaster: { id: 'Gamemaster', point: [0, 0] },
			Anvil: { id: 'Anvil', point: [4, 2] },
		};
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				asked.push(req);
				return { content: 'pass()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withDefaultKit({ verbs: ['say', 'wait'] })
			.withWorld({
				find: (id) => entities[id],
				getThings: () => Object.keys(entities),
				geometry: { axes: Axes.Plane, getPose: (e) => ({ point: e.point, facing: [0, 1] }) },
			})
			.withMap({ reach: () => 20 })
			.withSvgPerception({ render: () => BLADE_SVG })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addGamemaster('Gamemaster', { vantage: 'Gamemaster' })
			.connect();

		await director.gamemaster('Gamemaster')!.mind!.tick(1);
		const prompt = userPrompt(asked, 'Gamemaster');
		assert.ok(prompt.includes('Your own map, drawn for you alone'), 'MapFeature SVG stays intact');
		assert.ok(prompt.includes(BLADE_SVG), 'SvgPerceptionFeature SVG joins cleanly alongside it');
		director.dispose();
	});

	it('registers an opt-in on-demand tool when tool is configured', async () => {
		const asked:ChatRequest[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				asked.push(req);
				const wantsTool = !!req.tools?.some((t) => t.name === 'see_blade') && !req.messages.some((m) => m.role === 'tool');
				return wantsTool
					? { content: undefined, toolCalls: [{ id: 't1', name: 'see_blade', arguments: '{}' }] }
					: { content: 'inspect()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock().add('inspect', { args: {}, help: 'Inspect.' }))
			.withDefaultKit({ verbs: ['inspect'], tools: ['see_blade'] })
			.withWorld({ find: (id) => ({ id, point: [0, 0] }) })
			.withSvgPerception({
				isInPrompt: () => false,
				tool: 'see_blade',
				render: () => BLADE_SVG,
			})
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Odo', { mind: {} })
			.connect();

		await director.character('Odo')!.mind!.tick(1);
		const toolReply = asked.flatMap((r) => r.messages).find((m) => m.role === 'tool')?.content as string | undefined;
		assert.ok(toolReply, 'opt-in tool produced a tool reply');
		const parsed = JSON.parse(toolReply) as { ok?:boolean; svg?:string };
		assert.equal(parsed.ok, true);
		assert.ok(parsed.svg?.includes(BLADE_SVG), 'opt-in tool returns the rendered SVG');
		assert.equal(userPrompt(asked, 'Odo').includes(BLADE_SVG), false, 'not injected into prompt when isInPrompt is false');
		director.dispose();
	});
});
