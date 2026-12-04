/** Prompt tokens a picture takes, roughly: by its size and the model, not by its bytes. */
export const IMAGE_TOKENS = 512;

/** Characters a token holds before the model has reported any. */
const START_RATIO = 4;
/** What the start ratio weighs, in tokens, against what replies report. */
const START_WEIGHT = 200;
/** How much of what earlier replies reported still counts when the next one does: the ratio follows the text a model is given now. */
const KEEP = 0.95;

/**
 * How many characters a token holds for one model, learned from the prompt token counts its replies report. A
 * prompt's size is counted as the length of its JSON text, its pictures apart.
 */
export class TokenRatio {
	private _chars = START_RATIO * START_WEIGHT;
	private _tokens = START_WEIGHT;

	/** Characters a token holds now. */
	public get charsPerToken():number {
		return this._chars / this._tokens;
	}

	/** The ratio of `prompt` alone, as a server counted it: none when it counted nothing, or only pictures. */
	public static counted(prompt:unknown, tokens:number | undefined):TokenRatio | undefined {
		const { chars, images } = measure(prompt);
		const text = (tokens ?? 0) - images * IMAGE_TOKENS;
		if (text <= 0 || chars === 0) {
			return undefined;
		}
		const ratio = new TokenRatio();
		ratio._chars = chars;
		ratio._tokens = text;
		return ratio;
	}

	/** `prompt`'s tokens, at least one. */
	public of(prompt:unknown):number {
		const { chars, images } = measure(prompt);
		return Math.max(1, Math.ceil(chars / this.charsPerToken) + images * IMAGE_TOKENS);
	}

	/** Takes `tokens`, the count a server reported for `prompt`, into the ratio. */
	public learn(prompt:unknown, tokens:number | undefined):void {
		const counted = TokenRatio.counted(prompt, tokens);
		if (counted) {
			this._chars = this._chars * KEEP + counted._chars;
			this._tokens = this._tokens * KEEP + counted._tokens;
		}
	}
}

/** The characters of `value`'s JSON text without its pictures, and how many pictures it holds. */
function measure(value:unknown):{ chars:number; images:number } {
	let images = 0;
	const text = JSON.stringify(value, (key, part:unknown) => {
		const image = key === 'image_url' || (typeof part === 'string' && part.startsWith('data:image/'));
		images += image ? 1 : 0;
		return image ? '' : part;
	});
	return { chars: text.length, images };
}
