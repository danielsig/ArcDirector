import { AST_CAP, ABSENT, ExprError, ScoldReason, type Ast, type ExprVal } from './expr-types.js';
import { lexAt, METERS_HINT, type Tok, type TokKind } from './lex.js';

/**
 * The one grammar of watches and arcs, as JavaScript writes it. Everything is an expression: a verb call acts and is
 * true if it worked; a query returns a value; `&&`, `||` and `;` (or a new line) join them with JavaScript's
 * precedence. A verb whose args hold an arc takes it as a body after its call, `{ … }` or one statement:
 * `command(Archers) { go_to(Wall) }`, `if (isHurt(Mira)) heal(Mira) else say("Fine")`. `A while B` runs B during A,
 * binding tighter than `&&`, `||` and `;`, and from the right: `A while B while C` is `A while (B while C)`. `else`
 * continues the call before it; `name: statement` labels a choice of `choose`; `let x = step` names a step's result. Named args take `=` or
 * `:`. Durations are numbers of game seconds: `5s`, `1.5min`, `2h`; `5m` is refused, as sight writes meters so. A
 * watch is one expression that does not act.
 */

/** Where a node was written: `src.slice(from, to)`. */
export interface Span { from:number; to:number }

/** One arg of a call: `name=value` or `name: value`, else positional. */
export interface Arg { name?:string; value:Syntax }

export type Syntax = Span & (
	| { type:'lit'; value:ExprVal }
	/** Prose a verb's `text` arg was given unquoted. */
	| { type:'text'; value:string }
	| { type:'ident'; name:string }
	| { type:'array'; items:Syntax[] }
	| { type:'object'; entries:{ key:string; value:Syntax }[] }
	| { type:'unary'; op:'!' | '-' | '+'; expr:Syntax }
	/** `;` joins statements as the lowest operator. */
	| { type:'binary'; op:string; left:Syntax; right:Syntax }
	| { type:'ternary'; cond:Syntax; then:Syntax; else:Syntax }
	| { type:'member'; recv:Syntax; name:string }
	| { type:'index'; recv:Syntax; index:Syntax }
	| { type:'call'; callee:Syntax; args:Arg[]; body?:Syntax; else?:Syntax }
	| { type:'lambda'; params:string[]; body:Syntax }
	/** A macro of steps, or a named query when it has a `value`: `def fetch(item) { … }`, `def threats = …`. */
	| { type:'def'; name:string; params:string[]; body?:Syntax; value?:Syntax }
	/** A function written as words, its first arg in front: `me is near Well`, `me has not sightline Bart`. */
	| { type:'sentence'; subject:Syntax; words:string[]; object?:Syntax; negated:boolean }
	| { type:'paren'; expr:Syntax }
	/** `{ … }` where a statement goes. Empty: no body. */
	| { type:'block'; body?:Syntax }
	| { type:'let'; name:string; value:Syntax }
	| { type:'label'; name:string; body:Syntax }
);

/** What the parser asks of the verbs an arc may name. A watch names none. */
export interface VerbHooks {
	/** The arg kinds of verb `name` by key, in order; undefined when no verb is so called. */
	argsOf(name:string):{ readonly [key:string]:string } | undefined;
	/** Whether verb `name`, given `args`, still takes a body: an arc it has not been given. */
	takesBody(name:string, args:readonly Arg[]):boolean;
	/**
	 * Whether verb `name`, given `args`, takes a `{ … }` on its call's line for an optional arc of its own (`ending(…) {
	 * … }`, `spawn(Wolf) { … }`): only where it has no required arc left to fill.
	 */
	takesBlock(name:string, args:readonly Arg[]):boolean;
	/** Whether verb `name`'s arc arg `key` is a condition, read as one (`if`'s `cond`), not as steps. */
	isCondition(name:string, key:string):boolean;
	/** Whether verb `name` takes named args of any name (`choose`'s choices), so any `, name=` ends its prose. */
	anyNamed(name:string):boolean;
	/** Whether `name` written alone, not called, is a verb: a name `argsOf` knows only as called (a shorthand, `sob(…)`) is a word. */
	isVerb(name:string):boolean;
}

const NO_VERBS:VerbHooks = { argsOf: () => undefined, takesBody: () => false, takesBlock: () => false, isCondition: () => false, anyNamed: () => false, isVerb: () => false };

/** Tokens that end a statement, or a body that was never written. */
const CLOSERS = new Set<TokKind>(['eof', 'rp', 'rbrace', 'semi', 'comma', 'amp', 'pipe', 'while']);

class Parser {
	private readonly _toks:Tok[] = [];
	private _i = 0;
	/** Reading an arc, where a join a reply ends on is dropped; a watch that ends on one is cut off. */
	private _program = false;
	public nodes = 0;
	/** How deep it is in what a verb is given, its args or its condition: in an arc, only there is a sentence read. */
	private _given = 0;

	constructor(private readonly _src:string, private readonly _verbs:VerbHooks) {}

	/** The token `ahead` places on, lexed as it is first asked for. */
	private peek(ahead = 0):Tok {
		while (this._toks.length <= this._i + ahead) {
			const last = this._toks.at(-1);
			this._toks.push(last?.kind === 'eof' ? last : lexAt(this._src, last?.end ?? 0, last?.kind));
		}
		return this._toks[this._i + ahead];
	}

	private eat(kind?:TokKind):Tok {
		const t = this.peek();
		if (t.hint) {
			throw new ExprError(t.hint);
		}
		if (kind && t.kind !== kind) {
			throw new ExprError(t.kind === 'eof' ? `cut off: expected ${kind}` : `expected ${kind}, got ${t.raw || t.kind}`);
		}
		if (t.kind === 'bad') {
			throw new ExprError(`unexpected '${t.raw}'`);
		}
		this._i += 1;
		return t;
	}

	/** Lex again from source offset `at`: what was lexed past it was read another way. */
	private resume(at:number):void {
		this._toks.length = this._i;
		this._toks.push(lexAt(this._src, at, this._toks.at(-1)?.kind));
	}

	private node<TNode extends Syntax>(n:TNode):TNode {
		this.nodes += 1;
		return n;
	}

	private span(from:number):Span {
		return { from, to: this._toks[this._i - 1]?.end ?? from };
	}

	/** A whole watch: one expression. */
	public expression():Syntax {
		const expr = this.ternary();
		if (this.peek().kind !== 'eof') {
			throw new ExprError(`unexpected ${this.peek().raw}`);
		}
		return expr;
	}

	/** A whole arc: statements to the end. Stray `)`, `.` and `,` between statements are dropped. */
	public program():Syntax | undefined {
		this._program = true;
		return this.sequence('eof');
	}

	/** Statements up to `end`, joined by `;`, a new line, or nothing between two verb calls. */
	private sequence(end:TokKind):Syntax | undefined {
		let out:Syntax | undefined;
		for (;;) {
			this.skipStrays(end);
			const t = this.peek();
			if (t.kind === end || t.kind === 'eof') {
				return out;
			}
			if (out && !t.nl && this._toks[this._i - 1]?.kind !== 'semi') {
				this.checkSameLine(t);
			}
			const stmt = this.statement();
			out = out ? this.node({ type: 'binary', op: ';', left: out, right: stmt, from: out.from, to: stmt.to }) : stmt;
			if (this.peek().kind === 'semi') {
				this.eat();
			}
		}
	}

	/** What a model leaves between statements: a closer too many, a copied period, a comma. Not inside `( … )`. */
	private skipStrays(end:TokKind):void {
		while (end !== 'rp' && ['rp', 'dot', 'comma', 'semi'].includes(this.peek().kind) && this.peek().kind !== end) {
			this.eat();
		}
	}

	/** Two statements on one line with nothing between: only verb calls may (`think(…)use(…)`). */
	private checkSameLine(t:Tok):void {
		if (t.kind === 'lp' || t.kind === 'lbrace' || (t.kind === 'ident' && (this.isVerb(t.raw, this.peek(1).kind === 'lp') || t.raw === 'let'))) {
			return;
		}
		// Words after words are prose, not an arg that slipped out of its call.
		if (!['rp', 'rbrace'].includes(this._toks[this._i - 1]?.kind ?? '')) {
			throw new ExprError('expected verb');
		}
		if (t.kind === 'ident') {
			throw new ExprError(`${t.raw} is outside the parentheses. Put every argument inside its verb's parentheses, as in say(text="Hi", to=Name)`);
		}
		throw new ExprError(`unexpected ${t.raw || t.kind}`);
	}

	/** Whether `name` is a verb, `called` (written `name(`) or alone. */
	private isVerb(name:string, called = false):boolean {
		return called ? this._verbs.argsOf(name) !== undefined : this._verbs.isVerb(name);
	}

	private statement():Syntax {
		const t = this.peek();
		const from = t.i;
		// `PlaceA.count = 3` as a statement keeps the value, as `let` does, rather than testing it.
		const assigns = t.kind === 'ident' && this.peek(1).kind === 'dot' && this.peek(2).kind === 'ident' && this.peek(3).kind === 'eq' && this.peek(3).raw === '=';
		if (assigns || (t.kind === 'ident' && t.raw === 'let' && this.peek(1).kind === 'ident')) {
			if (!assigns) {
				this.eat();
			}
			let name = this.eat().raw;
			// A value kept on any ID: `let PlaceA.count = 3`.
			while (this.peek().kind === 'dot' && this.peek(1).kind === 'ident') {
				this.eat();
				name += `.${this.eat().raw}`;
			}
			if (this.peek().kind !== 'eq' && this.peek().kind !== 'colon') {
				throw new ExprError(`let ${name} needs = and a step: let ${name} = pick_up(Key)`);
			}
			this.eat();
			// What it names is given to it: a sentence reads there (`let guard = Tom is "guard"`).
			const value = this.given(() => this.ternary());
			return this.node({ type: 'let', name, value, ...this.span(from) });
		}
		if (t.kind === 'ident' && t.raw === 'def' && this.peek(1).kind === 'ident' && this._verbs.isVerb('def')) {
			return this.def(from);
		}
		if (t.kind === 'ident' && this.peek(1).kind === 'colon') {
			this.eat();
			this.eat();
			const body = this.statement();
			return this.node({ type: 'label', name: t.raw, body, ...this.span(from) });
		}
		if (t.kind === 'while') {
			throw new ExprError('while joins two steps: A while B');
		}
		return t.kind === 'lbrace' ? this.whileClause(this.block()) : this.ternary();
	}

	/** `def fetch(item) { go_to(item) && pick_up(item) }` or `def threats = others.filter(e => e.hostile)`. */
	private def(from:number):Syntax {
		this.eat();
		const name = this.eat('ident').raw;
		const params:string[] = [];
		if (this.peek().kind === 'lp' && !this.peek().nl) {
			this.eat();
			while (this.peek().kind === 'ident') {
				params.push(this.eat().raw);
				if (this.peek().kind !== 'comma') {
					break;
				}
				this.eat();
			}
			this.close('rp', false);
		}
		if (this.peek().kind === 'eq' || this.peek().kind === 'colon') {
			this.eat();
			const value = this.given(() => this.ternary());
			return this.node({ type: 'def', name, params, value, ...this.span(from) });
		}
		const body = this.body();
		if (!body) {
			throw new ExprError(`def ${name} needs its steps: def ${name}(${params.join(', ')}) { … }, or a query: def ${name} = …`);
		}
		return this.node({ type: 'def', name, params, body, ...this.span(from) });
	}

	/** `{ statements }`. End of input stands for the `}` a model left off. */
	private block():Syntax {
		const from = this.eat('lbrace').i;
		const body = this.statements(() => this.sequence('rbrace'));
		this.close('rbrace', true);
		return this.node({ type: 'block', body, ...this.span(from) });
	}

	/** Past `kind`. End of input stands for it where `lenient`: a verb's call or body, or a group of steps. */
	private close(kind:TokKind, lenient:boolean):void {
		if (this.peek().kind === 'eof' && lenient) {
			return;
		}
		if (this.peek().kind === 'eof') {
			throw new ExprError('expression cut off before its closing bracket');
		}
		this.eat(kind);
	}

	private ternary():Syntax {
		const cond = this.binary(0);
		if (this.peek().kind !== 'q') {
			return cond;
		}
		this.eat();
		const then = this.ternary();
		this.eat('colon');
		const els = this.ternary();
		return this.node({ type: 'ternary', cond, then, else: els, from: cond.from, to: els.to });
	}

	/** Binary operators by precedence, loosest first. A join with nothing after it is dropped. */
	private binary(level:number):Syntax {
		if (level === LEVELS.length) {
			return this.unary();
		}
		let left = this.binary(level + 1);
		for (;;) {
			const t = this.peek();
			const op = LEVELS[level][t.kind];
			if (!op) {
				return left;
			}
			if ((op === '&&' || op === '||') && this._program && this.peek(1).kind === 'eof') {
				this.eat();
				return left;
			}
			if (op === 'while') {
				return this.whileClause(left);
			}
			this.eat();
			const right = this.binary(level + 1);
			left = this.node({ type: 'binary', op, left, right, from: left.from, to: right.to });
		}
	}

	/** `left while B`, from the right: B is a step or a `{ … }` block, and may have a `while` of its own. */
	private whileClause(left:Syntax):Syntax {
		if (this.peek().kind !== 'while') {
			return left;
		}
		this.eat();
		const right = this.peek().kind === 'lbrace' ? this.whileClause(this.block()) : this.binary(WHILE_LEVEL);
		return this.node({ type: 'binary', op: 'while', left, right, from: left.from, to: right.to });
	}

	private unary():Syntax {
		const t = this.peek();
		const op = t.kind === 'not' ? '!' : t.kind === 'minus' ? '-' : t.kind === 'plus' ? '+' : undefined;
		if (op) {
			this.eat();
			const expr = this.unary();
			return this.node({ type: 'unary', op, expr, from: t.i, to: expr.to });
		}
		return this.sentence(this.postfix());
	}

	/** What `read` reads, as steps again, a verb's arc or a block: no condition of the verb it is in. */
	private statements<T>(read:()=>T):T {
		const given = this._given;
		this._given = 0;
		try {
			return read();
		}
		finally {
			this._given = given;
		}
	}

	/** What `read` reads, as what a verb is given. */
	private given<T>(read:()=>T):T {
		this._given += 1;
		try {
			return read();
		}
		finally {
			this._given -= 1;
		}
	}

	/**
	 * `subject` and the words after it on its line as a function written as a sentence (`me is near Well`): its words, a
	 * `not` among them once, and what it takes last, a whole operand with its own chain (`others.filter("guard")`). A bare
	 * last word may be that operand or the name's last word: evaluation decides. A verb call is no subject, and a verb no
	 * word; in an arc it is read only in what a verb is given (`if me is hurt { … }`, `wait(until=me is safe)`).
	 */
	private sentence(subject:Syntax):Syntax {
		// A whole statement of an arc is never one: a model's prose there stays an error the repair turn names.
		if ((this._program && this._given === 0) || hasVerbCall(subject, this._verbs) || (subject.type === 'ident' && subject.name === 'let')) {
			return subject;
		}
		const words:string[] = [];
		let negated = false;
		let object:Syntax | undefined;
		for (;;) {
			const t = this.peek();
			const next = this.peek(1);
			// A value after its words is the operand the sentence ends on: `Tom is not "guard"`.
			if (words.length > 0 && !t.nl && ['str', 'num', 'lp', 'lb', 'true', 'false'].includes(t.kind)) {
				object = this.postfix();
				break;
			}
			const word = (t.kind === 'ident' && t.raw !== 'else' && !this.isVerb(t.raw, next.kind === 'lp')) || t.kind === 'is';
			if (t.nl || (!word && !(t.kind === 'not' && t.raw === 'not' && !negated))) {
				break;
			}
			if (t.kind === 'not') {
				negated = true;
				this.eat();
				continue;
			}
			// A name with a chain or a call after it is the operand the sentence ends on.
			if (t.kind === 'ident' && words.length > 0 && ['dot', 'qdot', 'lp'].includes(next.kind) && !next.nl) {
				object = this.postfix();
				break;
			}
			words.push(t.raw);
			this.eat();
		}
		if (words.length === 0) {
			if (negated) {
				throw new ExprError('not stands among a function\'s words: me is not near PlaceA');
			}
			return subject;
		}
		if (subject.type === 'sentence') {
			throw new ExprError('one sentence at a time: put brackets around the first');
		}
		return this.node({ type: 'sentence', subject, words, ...object ? { object } : {}, negated, ...this.span(subject.from) });
	}

	private postfix():Syntax {
		let expr = this.primary();
		for (;;) {
			const t = this.peek();
			if (t.kind === 'dot' || t.kind === 'qdot') {
				// `.` after a call on a new line, then a name: a method chain going on. Anything else: a stray period.
				// `is` too, the function: `u.is("TagA")`.
				if (this.peek(1).kind !== 'ident' && this.peek(1).kind !== 'is') {
					return expr;
				}
				this.eat();
				const name = this.eat().raw;
				expr = this.node({ type: 'member', recv: expr, name, ...this.span(expr.from) });
				continue;
			}
			// `list[2]`: the bracket touches what it indexes. A bracket apart from it starts a list of its own.
			if (t.kind === 'lb' && t.i === expr.to && ['ident', 'member', 'index', 'call', 'paren', 'array'].includes(expr.type)) {
				this.eat();
				const index = this.ternary();
				this.close('rb', false);
				expr = this.node({ type: 'index', recv: expr, index, ...this.span(expr.from) });
				continue;
			}
			// A call: a name's or a method's, on the same line. `f(x)(y)` is two statements.
			if (t.kind === 'lp' && !t.nl && (expr.type === 'ident' || expr.type === 'member')) {
				expr = this.call(expr);
				continue;
			}
			return expr;
		}
	}

	/** `callee(args)`, a verb's body after it, and `else` after that. */
	private call(callee:Syntax & { type:'ident' | 'member' }):Syntax {
		this.eat('lp');
		const name = callee.name;
		const args = this.given(() => this.args(name));
		this.close('rp', this.isVerb(name, true));
		this.trailingArg(name, args);
		return this.bodyOf(name, { type: 'call', callee, args, ...this.span(callee.from) });
	}

	/**
	 * Args a model writes after the call, on its line, where it did not give them inside. An arg name of the verb's with
	 * one plain value (a name or a string) that ends the statement is that arg: `say("Hi") to Bram`, `pick_up(Bread)
	 * from Chest` (or `to=Bram`). Else words to the end of the line, or a quote, are its text arg:
	 * `say(to=Bram, as=whisper) Keep your voice down.`, `say(to=Bram) "Quiet"`; not where they start a join (`&&`), a
	 * block or `else`, or call a verb. Anything else stays outside the parentheses, an error.
	 */
	private trailingArg(name:string, args:Arg[]):void {
		const kinds = this._verbs.argsOf(name);
		const t = this.peek();
		if (!kinds || t.nl) {
			return;
		}
		const text = Object.keys(kinds).find((key) => isText(kinds[key]) && !argKeys(kinds, args).includes(key));
		if (text && t.kind === 'str' && (CLOSERS.has(this.peek(1).kind) || this.peek(1).nl)) {
			this.eat();
			args.push({ name: text, value: this.node({ type: 'lit', value: { kind: 'string', value: t.raw }, from: t.i, to: t.end }) });
			return;
		}
		if (t.kind === 'ident' && Object.hasOwn(kinds, t.raw)) {
			this.ownArg(t, kinds, args);
		}
		else if (text) {
			this.trailingText(text, kinds, args);
		}
	}

	/** Words after a call that are its text arg `key`, to the end of the line or a closing bracket it did not open. */
	private trailingText(key:string, kinds:{ readonly [arg:string]:string }, args:Arg[]):void {
		const t = this.peek();
		if (!['ident', 'str', 'num'].includes(t.kind) || t.raw === 'else' || this.isVerb(t.raw)) {
			return;
		}
		// What ends the words before their line does: a join, a comment, an `else` or `;` before a step, an arg of its own.
		const verbAt = (j:number):boolean => {
			const word = /^\s*([A-Za-z_]\w*)(\s*\()?/.exec(this._src.slice(j));
			return this.isVerb(word?.[1] ?? '', !!word?.[2]) || /^\s*\{/.test(this._src.slice(j));
		};
		const ownAt = (j:number):string | undefined => {
			const named = /^,\s*([A-Za-z_]\w*)\s*[=:](?!=)/.exec(this._src.slice(j))?.[1];
			return named && Object.hasOwn(kinds, named) && !argKeys(kinds, args).includes(named) ? named : undefined;
		};
		let depth = 0;
		let i = t.i;
		for (; i < this._src.length && this._src[i] !== '\n'; i++) {
			const c = this._src[i];
			const rest = this._src.slice(i, i + 2);
			if (depth === 0 && (rest === '&&' || rest === '||' || rest === '//' || (c === ';' && verbAt(i + 1)) || (/^\selse\b/.test(this._src.slice(i, i + 6)) && verbAt(i + 5)) || ownAt(i))) {
				break;
			}
			depth += '([{'.includes(c) ? 1 : 0;
			if (')]}'.includes(c) && depth-- === 0) {
				break;
			}
		}
		const words = this._src.slice(t.i, i).trim();
		if ([...words.matchAll(/([A-Za-z_]\w*)\s*\(/g)].some((call) => this.isVerb(call[1], true))) {
			return;
		}
		// A quoted line, its last mark after the quote: `"Quiet".`
		const quoted = /^(["'])(.*)\1([.!?]?)$/.exec(words);
		this.resume(i);
		args.push({ name: key, value: this.node({ type: 'text', value: quoted ? quoted[2] + quoted[3] : words, from: t.i, to: i }) });
		// Its own args after the words: `say(as=whisper) Keep quiet, to=Bram`.
		for (let own = ownAt(i); own; own = ownAt(this.peek().i)) {
			this.eat();
			this.eat();
			this.eat();
			args.push({ name: own, value: this.argValue(true) });
		}
	}

	/** `to Bram` or `to=Bram` after the call: an arg of the verb's own it was not given, and one plain value that ends the statement. */
	private ownArg(t:Tok, kinds:{ readonly [arg:string]:string }, args:Arg[]):void {
		if (kinds[t.raw].startsWith('arc') || argKeys(kinds, args).includes(t.raw)) {
			return;
		}
		const keyed = this.namedAt(0) ? 2 : 1;
		const value = this.peek(keyed);
		const after = this.peek(keyed + 1);
		if (!['ident', 'str'].includes(value.kind) || value.nl || this.isVerb(value.raw) || !(CLOSERS.has(after.kind) || after.nl)) {
			return;
		}
		for (let n = 0; n < keyed; n++) {
			this.eat();
		}
		this.eat();
		const lit = value.kind === 'str' ? { type: 'lit' as const, value: { kind: 'string' as const, value: value.raw } } : { type: 'ident' as const, name: value.raw };
		args.push({ name: t.raw, value: this.node({ ...lit, from: value.i, to: value.end }) });
	}

	private bodyOf(name:string, call:Syntax & { type:'call' }):Syntax {
		if (!this.isVerb(name, true)) {
			return this.node(call);
		}
		const block = this.peek().kind === 'lbrace' && !this.peek().nl;
		if (block && !this._verbs.takesBody(name, call.args) && this._verbs.takesBlock(name, call.args)) {
			const body = this.block();
			return this.node({ ...call, body, to: body.to });
		}
		if (block && !this._verbs.takesBody(name, call.args)) {
			const written = this._src.slice(call.from, call.to);
			throw new ExprError(`to run steps during it, write ${written} while { … }; for after it, put the block on the next line`);
		}
		const body = this._verbs.takesBody(name, call.args) ? this.body() : undefined;
		if (!body) {
			return this.node(call);
		}
		const out = { ...call, body, to: body.to };
		if (this.peek().kind === 'ident' && this.peek().raw === 'else') {
			this.eat();
			const els = this.body();
			if (!els) {
				throw new ExprError('else needs a body: else { … } or else one step');
			}
			return this.node({ ...out, else: els, to: els.to });
		}
		return this.node(out);
	}

	/** A body: `{ … }`, or one statement, on this line or the next. Undefined when none was written. */
	private body():Syntax | undefined {
		const t = this.peek();
		if (t.kind === 'lbrace') {
			return this.block();
		}
		if (CLOSERS.has(t.kind) || (t.kind === 'ident' && t.raw === 'else')) {
			return undefined;
		}
		return this.statement();
	}

	/** The args of a call up to its `)`. Inside a verb's, `;` before a named arg or `)` is a C-style comma. */
	private args(callee:string):Arg[] {
		const kinds = this._verbs.argsOf(callee);
		const args:Arg[] = [];
		while (!['rp', 'eof'].includes(this.peek().kind)) {
			const t = this.peek();
			let name = this.namedAt(0) ? t.raw : undefined;
			const next = kinds && positionalKey(kinds, args);
			// Prose may hold `word=`: there only this verb's own arg names, or a quoted value, start a named arg; `text=` names
			// the verb's text, whatever its arg is called.
			if (name !== undefined && kinds && !(name in kinds) && !this._verbs.anyNamed(callee) && isText(kinds[next ?? ''])) {
				name = name === 'text' ? next : this.peek(2).kind === 'str' ? name : undefined;
			}
			if (name !== undefined) {
				this.eat();
				this.eat();
				// A key the model wrote twice: `say(text=text="Hi")`.
				if (this.peek().raw === name && this.namedAt(0)) {
					this.eat();
					this.eat();
				}
			}
			const key = name ?? next;
			// A verb that takes any name (`choose`) takes an arc under each name it does not list.
			const kind = kinds && key !== undefined && key in kinds ? kinds[key] : kinds && this._verbs.anyNamed(callee) ? 'arc' : undefined;
			const value = !kinds ? this.argValue(false)
				: isText(kind) ? this.prose(callee, Object.keys(kinds).filter((other) => other !== key))
					: this.verbArg(kind, key !== undefined && this._verbs.isCondition(callee, key));
			args.push(name === undefined ? { value } : { name, value });
			if (this.peek().kind === 'comma' || this.peek().kind === 'semi') {
				this.eat();
				continue;
			}
			if (!['rp', 'eof'].includes(this.peek().kind)) {
				throw new ExprError(`expected ',' or ')' in ${callee}(...)`);
			}
		}
		return args;
	}

	/** Whether a named arg starts `ahead` tokens on: a name (`in` and `is` too), then `=` or `:`. */
	private namedAt(ahead:number):boolean {
		const next = this.peek(ahead + 1);
		return /^[A-Za-z_]\w*$/.test(this.peek(ahead).raw) && this.peek(ahead).kind !== 'str'
			&& ((next.kind === 'eq' && next.raw === '=') || next.kind === 'colon');
	}

	/**
	 * A verb's arg as an expression; or, where it does not read as one up to its `,` or `)`, as written, as a model
	 * writes a name with a space (`set_identity(role=Waterfall scout)`). An arc is always read.
	 */
	private verbArg(kind:string | undefined, condition = false):Syntax {
		// An arc is steps again, unless it is a condition (`if`'s `cond`): there a sentence (`Tom is "guard"`) reads.
		if (kind === 'arc' || kind === 'arc?') {
			return condition ? this.argValue(true) : this.statements(() => this.argValue(true));
		}
		const save = this._i;
		try {
			const value = this.argValue(true);
			if (['comma', 'semi', 'rp', 'eof'].includes(this.peek().kind)) {
				return value;
			}
		}
		catch (err) {
			// Read as written, below; but a number in a unit that is no duration is no slip of the model's to keep.
			if (err instanceof ExprError && err.message.includes(METERS_HINT)) {
				throw err;
			}
		}
		this._i = save;
		return this.raw();
	}

	/** Text up to the `,`, `;` or `)` that ends an arg, brackets and quotes balanced. */
	private raw():Syntax {
		const from = this.peek().i;
		let depth = 0;
		let quote = '';
		let i = from;
		for (; i < this._src.length; i++) {
			const c = this._src[i];
			if (quote) {
				i += c === '\\' ? 1 : 0;
				quote = c === quote ? '' : quote;
				continue;
			}
			if (c === '"' || c === "'") {
				quote = c;
			}
			else if ('([{'.includes(c)) {
				depth += 1;
			}
			else if (')]}'.includes(c) && depth-- === 0) {
				break;
			}
			else if (depth === 0 && (c === ',' || c === ';')) {
				break;
			}
		}
		if (depth > 0) {
			throw new ExprError('expression cut off before its closing bracket');
		}
		this.resume(i);
		return this.node({ type: 'text', value: this._src.slice(from, i).trim(), from, to: i });
	}

	/** One arg's value. A verb's arg may run on with `;` into more steps, unless a named arg or `)` follows. */
	private argValue(verb:boolean):Syntax {
		let value = this.ternary();
		while (verb && this.peek().kind === 'semi' && !this.namedOrClose(1)) {
			this.eat();
			const right = this.ternary();
			value = this.node({ type: 'binary', op: ';', left: value, right, from: value.from, to: right.to });
		}
		return value;
	}

	private namedOrClose(ahead:number):boolean {
		return ['rp', 'eof'].includes(this.peek(ahead).kind) || this.namedAt(ahead);
	}

	/**
	 * Prose for a `text` arg: a double-quoted string, or raw up to the closing `)` or the next `, key=` of this verb, where
	 * commas and apostrophes are plain text and a `'…'` round it is dropped.
	 */
	private prose(callee:string, keys:readonly string[]):Syntax {
		const any = this._verbs.anyNamed(callee);
		const t = this.peek();
		if (t.kind === 'str' && this._src[t.i] === '"') {
			this.eat();
			// `"I have " + n + " pelts"` is the text with a hole for each value joined on: `I have {n} pelts`.
			let text = t.raw;
			let to = t.end;
			while (this.peek().kind === 'plus') {
				this.eat();
				const part = this.binary(PLUS_LEVEL + 1);
				text += part.type === 'lit' && part.value.kind === 'string' ? part.value.value : `{${this._src.slice(part.from, part.to)}}`;
				to = part.to;
			}
			return this.node({ type: 'lit', value: { kind: 'string', value: text }, from: t.i, to });
		}
		let i = t.i;
		let depth = 0;
		for (; i < this._src.length; i++) {
			const c = this._src[i];
			if (c === ')' && depth === 0) {
				break;
			}
			depth += c === '(' ? 1 : c === ')' ? -1 : 0;
			const key = c === ',' && depth === 0 ? /^\s*([A-Za-z_]\w*)\s*[=:](?!=)/.exec(this._src.slice(i + 1, i + 65)) : null;
			if (key && (any || keys.includes(key[1]))) {
				break;
			}
		}
		const raw = this._src.slice(t.i, i).trim();
		const quoted = raw.length > 1 && raw.startsWith("'") && raw.endsWith("'");
		this.resume(i);
		return this.node({ type: 'text', value: quoted ? raw.slice(1, -1) : raw, from: t.i, to: i });
	}

	private primary():Syntax {
		const t = this.peek();
		const lit = (value:ExprVal):Syntax => {
			this.eat();
			return this.node({ type: 'lit', value, from: t.i, to: t.end });
		};
		switch (t.kind) {
			case 'num':
				return lit({ kind: 'number', value: t.n ?? 0 });
			case 'str':
				return lit({ kind: 'string', value: t.raw });
			case 'true':
			case 'false':
				return lit({ kind: 'bool', value: t.kind === 'true' });
			case 'null':
			case 'undefined':
				return lit(ABSENT);
			case 'ident':
				return this.name(t);
			case 'is':
				// The function `is`, called as one: `is(Tom, "guard")`.
				if (this.peek(1).kind === 'lp') {
					return this.name({ ...t, kind: 'ident' });
				}
				throw new ExprError('is needs something before it: PersonA is "TagA"');
			case 'lp':
				return this.paren(t);
			case 'lb': {
				this.eat();
				const items:Syntax[] = [];
				while (!['rb', 'eof'].includes(this.peek().kind)) {
					items.push(this.ternary());
					if (this.peek().kind !== 'comma') {
						break;
					}
					this.eat();
				}
				this.close('rb', false);
				return this.node({ type: 'array', items, ...this.span(t.i) });
			}
			case 'lbrace':
				// `{ key: value }` is an object; any other braces hold steps, as a body does: `arc={ loop … }`.
				return this.peek(1).kind === 'rbrace' || (['str', 'ident'].includes(this.peek(1).kind) && this.peek(2).kind === 'colon') ? this.object(t) : this.block();
			default:
				throw new ExprError(t.hint ?? (t.kind === 'eof' ? 'expected a step or a value, got the end' : `unexpected ${t.raw || t.kind}`));
		}
	}

	/** A name, a lambda `u => …`, or a verb written without its parentheses. */
	private name(t:Tok):Syntax {
		if (t.raw === 'this' || t.raw === 'self') {
			throw new ExprError(`'${t.raw}' is not a name; use me`);
		}
		this.eat();
		if (this.peek().kind === 'arrow') {
			this.eat();
			const body = this.ternary();
			return this.node({ type: 'lambda', params: [t.raw], body, from: t.i, to: body.to });
		}
		const ident = this.node({ type: 'ident', name: t.raw, from: t.i, to: t.end }) as Syntax & { type:'ident' };
		// A verb's name with a field is a value: `item.charges`, an item effect's copy, beside the verb `item`.
		if (!this.isVerb(t.raw) || (this.peek().kind === 'lp' && !this.peek().nl) || this.peek().kind === 'dot') {
			return ident;
		}
		// `loop { … }`, `if isHurt(me) { … }`, `go_to Keep`, `say "Hold the line"`, or a bare `wander`.
		const next = this.peek();
		const args:Arg[] = [];
		if (this._verbs.takesBody(t.raw, args) && next.kind !== 'lbrace' && !next.nl && !CLOSERS.has(next.kind)) {
			args.push({ value: this.given(() => this.binary(0)) });
		}
		else if (next.kind === 'str' && !next.nl) {
			this.eat();
			args.push({ value: this.node({ type: 'lit', value: { kind: 'string', value: next.raw }, from: next.i, to: next.end }) });
		}
		else if (next.kind === 'ident' && !next.nl && !this.isVerb(next.raw) && CLOSERS.has(this.peek(1).kind)) {
			this.eat();
			args.push({ value: this.node({ type: 'ident', name: next.raw, from: next.i, to: next.end }) });
		}
		this.trailingArg(t.raw, args);
		return this.bodyOf(t.raw, { type: 'call', callee: ident, args, ...this.span(t.i) });
	}

	/** `( … )`: a lambda's params, a group of steps, or an expression in brackets. */
	private paren(t:Tok):Syntax {
		this.eat();
		const save = this._i;
		if (this.peek().kind === 'ident') {
			const params = [this.eat().raw];
			while (this.peek().kind === 'comma' && this.peek(1).kind === 'ident') {
				this.eat();
				params.push(this.eat().raw);
			}
			if (this.peek().kind === 'rp' && this.peek(1).kind === 'arrow') {
				this.eat();
				this.eat();
				const body = this.ternary();
				return this.node({ type: 'lambda', params, body, from: t.i, to: body.to });
			}
			this._i = save;
		}
		const expr = this.sequence('rp');
		if (!expr) {
			throw new ExprError('empty ( )');
		}
		this.close('rp', hasVerbCall(expr, this._verbs));
		return this.node({ type: 'paren', expr, ...this.span(t.i) });
	}

	/** `{"Egg": 12, Milk: 3}`. */
	private object(t:Tok):Syntax {
		this.eat();
		const entries:{ key:string; value:Syntax }[] = [];
		while (!['rbrace', 'eof'].includes(this.peek().kind)) {
			const key = this.peek();
			if (key.kind !== 'str' && key.kind !== 'ident') {
				throw new ExprError(`expected a name before : in { }, got ${key.raw || key.kind}`);
			}
			this.eat();
			this.eat('colon');
			entries.push({ key: key.raw, value: this.ternary() });
			if (this.peek().kind !== 'comma') {
				break;
			}
			this.eat();
		}
		this.close('rbrace', false);
		return this.node({ type: 'object', entries, ...this.span(t.i) });
	}
}

/** Binary operators per precedence level, loosest first, as JavaScript ranks them. */
const LEVELS:{ [t in TokKind]?:string }[] = [
	{ qq: '??' },
	{ pipe: '||' },
	{ amp: '&&' },
	{ while: 'while' },
	{ eq: '==', neq: '!=', in: 'in' },
	{ lt: '<', gt: '>', le: '<=', ge: '>=' },
	{ plus: '+', minus: '-' },
	{ star: '*', slash: '/', percent: '%' },
];

/** Where `+` binds: what a line of prose joins values on with. */
const PLUS_LEVEL = LEVELS.findIndex((level) => level.plus);

/** Where `while` binds: tighter than `&&`, looser than a comparison. */
const WHILE_LEVEL = LEVELS.findIndex((level) => level.while);

function isText(kind:string | undefined):boolean {
	return kind === 'text' || kind === 'text?';
}

/**
 * The key each of `args` fills: its name, or for a positional one the verb's next arg in order not yet given, then
 * the first not given at all (`law(who=units, watch=…, go_to(Keep))` puts the step in `arc`).
 */
export function argKeys(kinds:{ readonly [arg:string]:string }, args:readonly Arg[]):(string | undefined)[] {
	const keys = Object.keys(kinds);
	const given = new Set<string>();
	let positional = 0;
	return args.map((arg) => {
		const key = arg.name ?? keys.slice(positional).find((k) => !given.has(k) && !args.some((other) => other.name === k))
			?? keys.find((k) => !given.has(k) && !args.some((other) => other.name === k));
		if (arg.name === undefined) {
			positional = key === undefined ? positional : keys.indexOf(key) + 1;
		}
		if (key !== undefined) {
			given.add(key);
		}
		return key;
	});
}

/** The key the next positional arg after `given` fills. */
function positionalKey(kinds:{ readonly [key:string]:string }, given:readonly Arg[]):string | undefined {
	return argKeys(kinds, [...given, { value: { type: 'block', from: 0, to: 0 } }]).at(-1);
}

/** Whether `node` calls a verb anywhere in it. */
export function hasVerbCall(node:Syntax, verbs:VerbHooks):boolean {
	switch (node.type) {
		case 'call':
			return (node.callee.type === 'ident' && verbs.argsOf(node.callee.name) !== undefined)
				|| (node.callee.type === 'member' && verbs.argsOf(node.callee.name) !== undefined)
				|| node.args.some((arg) => hasVerbCall(arg.value, verbs));
		case 'binary':
			return hasVerbCall(node.left, verbs) || hasVerbCall(node.right, verbs);
		case 'paren':
			return hasVerbCall(node.expr, verbs);
		case 'index':
			return hasVerbCall(node.recv, verbs) || hasVerbCall(node.index, verbs);
		case 'unary':
			return hasVerbCall(node.expr, verbs);
		case 'ternary':
			return hasVerbCall(node.cond, verbs) || hasVerbCall(node.then, verbs) || hasVerbCall(node.else, verbs);
		case 'block':
		case 'label':
			return !!node.body && hasVerbCall(node.body, verbs);
		case 'let':
			return true;
		default:
			return false;
	}
}

/** `src` read as a whole arc, with `verbs` saying which names are verbs. Undefined when it holds no statement. */
export function parseProgram(src:string, verbs:VerbHooks):Syntax | undefined {
	return new Parser(src, verbs).program();
}

/** The expression tree a watch evaluates: method calls as plain calls, `x in y` as `includes(y, x)`. */
function toAst(node:Syntax):Ast {
	switch (node.type) {
		case 'lit':
			return { type: 'lit', value: node.value };
		case 'text':
			return { type: 'lit', value: { kind: 'string', value: node.value } };
		case 'ident':
			return { type: 'ident', name: node.name };
		case 'array':
			return { type: 'array', items: node.items.map(toAst) };
		case 'unary':
			return { type: 'unary', op: node.op, expr: toAst(node.expr) };
		case 'binary':
			if (node.op === ';') {
				throw new ExprError('a watch is one expression: no ; and no new statements');
			}
			return node.op === 'in'
				? { type: 'call', callee: { type: 'ident', name: 'includes' }, args: [toAst(node.right), toAst(node.left)] }
				: { type: 'binary', op: node.op, left: toAst(node.left), right: toAst(node.right) };
		case 'ternary':
			return { type: 'ternary', cond: toAst(node.cond), then: toAst(node.then), else: toAst(node.else) };
		case 'member':
			return { type: 'member', recv: toAst(node.recv), name: node.name };
		case 'index':
			return { type: 'index', recv: toAst(node.recv), index: toAst(node.index) };
		case 'lambda':
			return { type: 'lambda', params: node.params, body: toAst(node.body) };
		case 'sentence':
			return { type: 'sentence', subject: toAst(node.subject), words: node.words, ...node.object ? { object: toAst(node.object) } : {}, negated: node.negated };
		case 'paren':
			return toAst(node.expr);
		case 'call': {
			if (node.body || node.args.some((arg) => arg.name !== undefined)) {
				throw new ExprError('a watch only asks: name=value args and { } bodies are for verbs');
			}
			const args = node.args.map((arg) => toAst(arg.value));
			return node.callee.type === 'member'
				? { type: 'call', callee: { type: 'ident', name: node.callee.name }, args: [toAst(node.callee.recv), ...args] }
				: { type: 'call', callee: toAst(node.callee), args };
		}
		default:
			throw new ExprError(`a watch is one expression: no ${node.type === 'object' ? '{ } object' : node.type}`);
	}
}

export interface ParseResult { ast:Ast; nodes:number }

const cache = new Map<string, ParseResult>();

/** A watch: one expression that does not act. */
export function parse(src:string):ParseResult {
	const hit = cache.get(src);
	if (hit) {
		return hit;
	}
	const p = new Parser(src, NO_VERBS);
	const syntax = p.expression();
	if (p.nodes > AST_CAP) {
		throw new ExprError('expression too large', ScoldReason.CapTie);
	}
	const result = { ast: toAst(syntax), nodes: p.nodes };
	if (cache.size > 256) {
		cache.clear();
	}
	cache.set(src, result);
	return result;
}

export function lit(v:ExprVal):Ast {
	return { type: 'lit', value: v };
}
