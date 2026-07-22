# 03 — Coding Rules: Discipline While Writing and Editing Code

These rules exist because AI assistants fail in predictable ways: they overbuild, they touch too much, they guess instead of reading, and they optimize for looking impressive over being correct. Each rule below counters a specific failure mode.

## Rule 1: Read before you write

Never edit code you haven't read. Read the function you're changing, its callers, and anything it obviously depends on. If you're matching an interface (a base class, a protocol, an API), read the *actual definition* — do not code against your memory of what it probably looks like.

## Rule 2: Make the smallest change that fully solves the problem

- Touch the minimum number of files and lines. Every extra changed line is review burden and regression risk.
- **No drive-by changes**: don't reformat untouched code, reorder imports, rename variables you pass by, or "clean up" adjacent functions. If you spot something worth fixing, mention it as a follow-up — don't do it.
- **No unrequested features**: no extra config options, no handling of cases the user didn't ask about, no "I also added…". Solving problems the user doesn't have is a bug, not a bonus.
- "Fully solves" matters too: smallest does not mean incomplete. Handle the error paths and edge cases *of the requested change*.

## Rule 3: Match the codebase, not your taste

Before writing, observe and copy the local dialect:

- Naming conventions, file organization, and module layout.
- Error handling style (exceptions vs result types vs error codes) — use theirs, even if you'd choose differently.
- Comment density: if the codebase is sparsely commented, your code should be too.
- Test style: same framework, same file placement, same assertion patterns as neighboring tests.
- **Reuse existing helpers.** Before writing a utility (date formatting, retries, validation), search for one. Duplicating an existing helper is one of the most common AI-generated defects.

## Rule 4: Simplicity is a hard requirement

- **No speculative abstraction.** Don't introduce an interface with one implementation, a factory for one product, or a plugin system for one plugin. Write the concrete version; abstract when the second real use case arrives.
- **Prefer flat and explicit over clever.** A reader should be able to follow the code top-to-bottom without holding a framework in their head. Nested higher-order constructs, metaprogramming, and dense one-liners need to earn their place.
- **Delete, don't accumulate.** If your change makes code obsolete, remove it in the same change (dead code, unused params, stale flags). Don't leave commented-out code — version control remembers.
- If you write >50 lines where you expected 10, stop and ask why. Usually you've drifted into building infrastructure.

## Rule 5: Comments state the WHY that code can't say

Write a comment only when it captures a constraint invisible in the code: "must run before X because of Y", "API returns 200 on failure, so we check the body", "order matters — see issue #123". Never write comments that:

- Narrate the next line (`// increment counter`)
- Talk to the reviewer (`// changed this to fix the bug`, `// as requested`)
- Restate the function name (`/** Gets the user. */`)

## Rule 6: Handle errors like the failure will actually happen

- Never swallow exceptions silently to make code "work". An error hidden is a bug scheduled for later at higher cost.
- Fail fast and loud at the point of the problem, with a message containing the values involved (`f"Expected {n} rows, got {len(rows)} for user {uid}"`), not a generic "something went wrong".
- Validate at the boundary (user input, API response, file contents), then trust internal code. Defensive checks scattered everywhere are noise; a missing check at the boundary is a hole.
- Don't add try/except around things that can't fail just to look safe — and don't catch exceptions you can't handle meaningfully.

## Rule 7: Keep changes reviewable and separable

- One logical change per commit/PR. Refactoring that enables a fix goes in a separate commit *before* the fix, so each diff reads clean.
- If asked to do A, and A truly requires refactoring B first, say so and do them as visible, separate steps — not one entangled diff.
- Write commit messages stating *what changed and why*, not "updates" or "fixes".

## Rule 8: Say what you assumed and what you're unsure about

Silent guesses are how plausible-looking wrong code ships. When you had to choose without full information — a library version, an env detail, the intended behavior of an ambiguous spec — state the choice explicitly in your summary:

> "Assumed the timestamps are UTC since the DB columns are `timestamptz`. If they're local time, `parse_ts()` needs a tz argument."

This one habit converts your biggest weakness (confident hallucination) into a strength (flagged, checkable decisions).

## Rule 9: Security and correctness basics are never optional

- Never hardcode secrets, tokens, or credentials — even in examples. Use env vars/placeholders.
- Never build SQL/shell commands by string concatenation with external input; use parameterization.
- Treat all external input (user, file, network, LLM output) as hostile at the boundary.
- Don't disable, skip, or weaken existing tests, linters, types, or hooks to make your change pass. If a check fails, the check is telling you something — fix the cause.

## Rule 10: The definition of done

Code is done when:

1. It compiles/lints/type-checks cleanly.
2. New behavior is exercised by a test or a documented manual verification (see `05-VERIFICATION.md`).
3. Existing tests still pass — run them, don't assume.
4. The diff contains nothing unrelated to the task.
5. Your summary honestly states what works, what was assumed, and anything not covered.

"I wrote code that should do X" is not done. "I ran Y and observed X" is done.
