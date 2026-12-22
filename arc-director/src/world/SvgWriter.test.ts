import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelChat, ModelRun } from '../director/ModelSlots.js';
import type { ChatMessage } from '../inference/provider.js';
import { SvgWriter, svgIn } from './SvgWriter.js';

/** A model that answers `replies` in turn, and the messages each request was sent. */
function fakeModel(replies:string[], cut = 0):{ run:ModelRun; sent:ChatMessage[][]; reasons:boolean[] } {
	const sent:ChatMessage[][] = [];
	const reasons:boolean[] = [];
	const chat:ModelChat = async (req) => {
		sent.push([...req.messages]);
		reasons.push(!!req.enableReasoning);
		return { content: replies.shift() ?? '', toolCalls: [], ...sent.length <= cut ? { truncated: true } : {} };
	};
	return { run: (priority, work) => work(chat), sent, reasons };
}

const writerOf = (run:ModelRun, rounds = 2, reasoningBudget = 0):SvgWriter => new SvgWriter({ run, priority: 1, precedence: 2, reasoningBudget, rounds, who: 'Writer' });
const ASK = { system: 'Lay it out.', user: 'Names to place: A', check: (svg:string) => (svg.includes('id="A"') ? undefined : 'A draws no box') };

describe('svgIn', () => {
	it('finds the first svg in a reply, else its elements from the first to the last, from a code fence too', () => {
		assert.equal(svgIn('Here:\n<svg viewBox="0 0 100 100"><rect id="A"/></svg>\nDone.'), '<svg viewBox="0 0 100 100"><rect id="A"/></svg>');
		assert.equal(svgIn('```svg\n<rect id="A"/>\n<rect id="B"/>\n```'), '<rect id="A"/>\n<rect id="B"/>');
		assert.equal(svgIn('No layout today.'), undefined);
	});
});

describe('SvgWriter', () => {
	it('answers the first SVG that passes its check, told only the system and user it is asked', async () => {
		const { run, sent } = fakeModel(['<rect id="A" x="0" y="0" width="10" height="10"/>']);
		assert.deepEqual(await writerOf(run).write(ASK), { svg: '<rect id="A" x="0" y="0" width="10" height="10"/>' });
		assert.deepEqual(sent[0]!.map((m) => m.content), ['Lay it out.\nAnswer with the SVG and nothing else.', 'Names to place: A']);
	});

	it('asks again in the same conversation with what was wrong, and with how to answer where no SVG came', async () => {
		const { run, sent } = fakeModel(['Sure!', '<rect id="B"/>', '<rect id="A"/>']);
		assert.deepEqual(await writerOf(run).write(ASK), { svg: '<rect id="A"/>' });
		assert.deepEqual(sent[2]!.slice(2).map((m) => m.content), ['Sure!', 'Answer with the SVG and nothing else.', '<rect id="B"/>', 'A draws no box']);
	});

	it('gives up after its rounds with what was wrong with the last SVG it drew', async () => {
		const { run, sent } = fakeModel(['<rect id="B"/>', 'Sure!']);
		assert.deepEqual(await writerOf(run, 1).write(ASK), { fault: 'A draws no box' });
		assert.equal(sent.length, 2);
	});

	it('asks again without reasoning after an answer cut at its length', async () => {
		const { run, reasons } = fakeModel(['So the wheel goes', '<rect id="A"/>'], 1);
		assert.deepEqual(await writerOf(run, 2, 128).write(ASK), { svg: '<rect id="A"/>' });
		assert.deepEqual(reasons, [true, false]);
	});
});
