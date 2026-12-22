import type { ModelRun } from '../director/ModelSlots.js';
import type { ChatMessage } from '../inference/provider.js';
import type { ThoughtEvent } from '../mind/mind-types.js';

/** What an {@link SvgWriter} needs: the model it asks, on a lease of what standing, and how long it may think. */
export interface SvgWriterDeps {
	run:ModelRun;
	/** The lease's priority among those of its precedence. */
	priority:number;
	/** The lease's precedence (`LeaseClaim.precedence`). */
	precedence:number;
	/** Most tokens it reasons before it writes; 0 for none. */
	reasoningBudget:number;
	/** Times it is asked again with what was wrong. */
	rounds:number;
	/** Who its requests and thoughts are logged as. */
	who:string;
	signal?:AbortSignal;
	/** Hears its thought as it goes, as a mind's is heard. */
	watch?:(event:ThoughtEvent)=>void;
}

/** One SVG asked for: the whole of what the model is told, and the check its answer must pass. */
export interface SvgAsk {
	/** Its system prompt, before the line that tells it to answer with the SVG alone. */
	system:string;
	user:string;
	/** What is wrong with `svg`, in a line the model is told; none where it passes. */
	check(svg:string):string | undefined;
}

/** The system prompt's last line, and what an answer that holds no SVG is told. */
const NO_SVG = 'Answer with the SVG and nothing else.';

/** The SVG in `text`: its first `<svg>…</svg>`, else its elements from the first to the last, from a code fence too; none where it has none. */
export function svgIn(text:string):string | undefined {
	const whole = /<\s*svg\b[\s\S]*?<\s*\/\s*svg\s*>/i.exec(text)?.[0];
	if (whole !== undefined) {
		return whole;
	}
	const elements = [...text.matchAll(/<\s*[a-z]+\b[^<>]*\/?\s*>/gi)];
	return elements.length === 0 ? undefined : text.slice(elements[0]!.index, elements.at(-1)!.index! + elements.at(-1)![0].length);
}

/**
 * Asks a model for an SVG that passes a check, with nothing in its context but what it is asked; on a fault the same
 * conversation goes on with what was wrong, up to its `rounds`, and with no reasoning after an answer cut at its length.
 */
export class SvgWriter {
	private readonly _deps:SvgWriterDeps;

	constructor(deps:SvgWriterDeps) {
		this._deps = deps;
	}

	/** The SVG `ask` gets that passes its check; else what was wrong with the last one it drew. */
	public write(ask:SvgAsk):Promise<{ svg:string } | { fault:string }> {
		const { run, priority, precedence, signal } = this._deps;
		return run(priority, async (chat) => {
			this.tell({ kind: 'start', who: this._deps.who });
			const messages:ChatMessage[] = [{ role: 'system', content: `${ask.system}\n${NO_SVG}` }, { role: 'user', content: ask.user }];
			let reasons = this._deps.reasoningBudget > 0;
			// What was wrong with the last SVG it drew.
			let fault:string | undefined;
			for (let round = 0; round <= this._deps.rounds && !signal?.aborted; round++) {
				const res = await chat({ messages, thread: this._deps.who, enableReasoning: reasons, ...reasons ? { reasoningBudget: this._deps.reasoningBudget } : {}, signal });
				const svg = svgIn(res.content ?? '');
				this.tell({ kind: 'reply', who: this._deps.who, reasoning: res.reasoning ?? '', arc: svg ?? '' });
				const told = svg === undefined ? NO_SVG : ask.check(svg);
				if (svg !== undefined && told === undefined) {
					this.tell({ kind: 'end', who: this._deps.who });
					return { svg };
				}
				fault = svg === undefined ? fault : told;
				this.tell({ kind: 'retry', who: this._deps.who, reason: told! });
				// An answer cut at its length spent its room thinking: the next writes without.
				reasons &&= !res.truncated;
				messages.push({ role: 'assistant', content: res.content ?? '' }, { role: 'user', content: told! });
			}
			this.tell({ kind: 'end', who: this._deps.who, error: fault ?? NO_SVG });
			return { fault: fault ?? 'it drew no SVG' };
		}, signal, { precedence });
	}

	private tell(event:ThoughtEvent):void {
		this._deps.watch?.(event);
	}
}
