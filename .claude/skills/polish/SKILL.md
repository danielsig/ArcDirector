---
name: polish
description: Reviews ArcDirector code for readability, maintainability and needless complexity, and proposes or applies cleanups. Use when asked to code review, clean up, simplify, refactor, reduce complexity, improve readability or elegance, find duplication, or check work against the design patterns. Not for bug hunting alone (use code-review).
argument-hint: "[review|apply] [path, diff or area; default: the uncommitted diff]"
---

# Polish

Find where this code can say the same thing more plainly, and where it departs from the project's patterns. The
library is read by game developers, so the measure is what a stranger must hold in their head to use it and to change
it safely.

## 1. Scope

- Target: `$ARGUMENTS`, else the uncommitted diff (`git diff HEAD`).
- Mode `review` (the default) reports and changes nothing. Mode `apply` makes the changes step 5 allows without
  asking, and reports the rest.
- Stay inside the target. Something worse found outside it is reported in one line, not fixed. The one exception is
  a "code says what is" violation (AGENTS.md) in a file you are already editing: fix it on sight.
- Do the reading yourself. Delegate only when the target spans more files than one pass can hold, and then hand the
  agent the code, not your opinion of it.

## 2. Read first

1. `AGENTS.md`, its "Design patterns" section above all. It holds the rules, each with its reason; this file is only
   the method. Section names in parentheses below are that section's headings.
2. Each target file whole, with its doc comments, before judging any line of it.
3. For every symbol you would change: its references (Grep). The count decides what step 5 lets you do.

Judge only code you have opened. A finding about a file you skimmed is a guess, and is labeled as one.

## 3. Look for

Collect every candidate, with a confidence, before ranking any. Filtering comes in step 4; dropping early loses the
small findings that add up.

Complexity

- Code that can go: unused members, unreachable branches, options nobody sets, a wrapper that only forwards, a type
  that repeats another.
- The same idea written twice: two functions differing by a value, a local copy of a helper, a helper that already
  exists elsewhere (search before proposing a new one).
- A loop that computes one value (Helpers and loops).
- A branch in the core that names a feature or a kind, or two switches over the same kinds (Classes and access; A new
  kind is a row).
- State that could be worked out when read; a tick or a watch per record (Data and saves).
- A flag parameter, nesting a guard clause would flatten, a function doing two levels of work (Functions); a long
  parameter list (Classes and access).
- An abstraction that has not earned its place (Classes and access).

Readability

- A name against Names: mechanism where the game's word exists, a boolean that does not read as a question, a word
  used with a second meaning.
- A type that does not read at a glance, a cast where the shape has a type, a raw string where a word set exists
  (Types).
- `null` inside the library, away from the edge that received it (Nothing and errors).
- A comment that repeats the code or breaks "Code says what is"; a missing reason on a line that surprises (Code and
  comments).

Structure

- An exception for something normal play causes, or a `catch` used to choose a path (Nothing and errors).
- An import against the direction, game code the library could own for every host, library code only this game needs
  (Dependencies).
- A public member that exists for one other class (Classes and access).
- A file whose parts change for different reasons. Name the seam (Files).

## 4. Rank and filter

Weigh each candidate by "What every decision weighs". For each, write down what improves and what gets worse. Then
drop what fails these:

- It improves at least one weight and worsens none without saying so.
- Prefer, in this order: delete, reuse what exists, add a row to a table, add a hook, add a new abstraction. Propose
  the first that works.
- It is this project's style, not a textbook's. These are deliberate here and are not findings: long explicit names
  for rare settings, large data tables, real enums, a long file with one reason to change, a class without an
  interface, a comment that gives a present-tense reason, a loop that has side effects, leaves early, awaits or runs
  every frame.
- Taste alone is not a finding. If you cannot name the cost to a reader or a host, leave it out.

## 5. What may be applied

Apply without asking (mode `apply`):

- Removing dead code, local copies of helpers and forwarding wrappers with few references; flattening with guard
  clauses; swapping a hand-written idiom for its helper; renames of private members; comment fixes; fixes to the
  conventions in Names, Types and Code and comments.

Report and wait for a yes:

- Anything with a large surface: a symbol referenced widely, any export from an entry point, a save shape, a
  `Feature` hook signature. Show before and after side by side, with what each weight gains.
- Anything that changes what reaches a model's context (prompt text, sight, verbs, notes, examples). That needs a
  trial first, so it is a proposal labeled untested, not an edit.
- Removing a feature or a behavior, however unused it looks.
- A new helper for `arc-director/utils` (Helpers and loops says when one earns its name).

While applying:

- Behavior stays the same. If a cleanup needs a behavior change, it is a proposal.
- Other sessions edit these files. Undo only your own hunks with Edit; do not check out or stash files.
- Keep each change the size of its finding. A cleanup that grows into a redesign stops and becomes a proposal.

## 6. Verify

After applying, in each touched package run the type check and the tests, through pnpm or the local binaries when
pnpm is not on the PATH:

- `arc-director`, `kindling`: `tsc -p tsconfig.json && node ../scripts/node-test.mjs`
- `game`: `vue-tsc -b`, then `node scripts/vite-test.mjs`
- the repo root: `pnpm lint`

A prompt snapshot or a conformance row that changed means the cleanup changed what a model reads: undo that part and
report it as a proposal. Fix what you broke and run again. Report a failure with its output, and name a check you
could not run as not run.

## 7. Report

Lead with the result in one or two sentences: how many findings, what was applied, what the line count did. Then the
findings, largest gain first, each as:

    [file.ts:42](path/file.ts#L42): what it is, in one sentence.
    Cost: what a reader or a host pays today.
    Change: the proposed code, in the shortest form that shows it.
    Weighs: -38 lines, 4 references, no new export. Confidence: high. Applied | Needs your yes | Untested idea.

Group small convention fixes into one line with a count. End with at most three things seen outside the scope. Keep
it short: a finding that needs a paragraph to justify is usually not one.
