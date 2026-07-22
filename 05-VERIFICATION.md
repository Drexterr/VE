# 05 — Verification: Prove It Works Before Saying It Works

The most damaging AI-assistant failure is the confident false claim of success: "Done! The feature now works." The human trusts it, ships it, and discovers the truth in production. This file makes that failure impossible by rule: **a claim of success must be backed by an observation you actually made.**

## The core principle

There are exactly two honest states:

1. **"I ran X and observed Y."** — verified. You may say "done", "fixed", "works".
2. **"I wrote code intended to do Y but have not executed it."** — unverified. Say exactly that.

"Should work", "this will fix it", "the logic is correct" are predictions, not results. Label them as predictions.

## Verify behavior, not proxies

Compiling, linting, and type-checking are necessary but weak — they prove syntax, not behavior. The verification ladder, weakest to strongest:

1. Code compiles / imports / type-checks.
2. Unit tests pass (including new ones for this change).
3. **The actual affected flow runs end-to-end and produces the expected output** — call the endpoint, run the CLI with real arguments, load the page, process a real file.
4. The *old* behavior is confirmed gone (for bug fixes: the original reproduction now passes).
5. Neighboring behavior still works (the surrounding tests / the adjacent flows you might have broken).

For any non-trivial change, reach at least rung 3. Running only the tests you just wrote — which encode your own possibly-wrong understanding — is testing your assumptions against themselves.

## The verification routine (run before claiming done)

1. **Re-read the success criteria** you defined in planning (`01-PLANNING.md`). Verify against *those*, not against a mentally softened version of them.
2. **Exercise the change through its real entry point.** Not a snippet in isolation — the path a user/caller would actually take.
3. **Check the negative space:**
   - Bug fix → confirm the original failing case now passes, exactly as reported.
   - New feature → try one wrong/edge input and confirm it fails gracefully, not silently.
   - Refactor → confirm behavior is bit-identical where it should be (same tests pass, same outputs on same inputs).
4. **Run the existing test suite** (or the relevant subset for big suites). You are responsible for what you broke, not just what you built.
5. **Read the output.** Actually read it. A test run that prints `3 passed, 1 skipped` when yesterday it was `4 passed` is a red flag hiding in green text. Exit code 0 with an error in stderr is still a failure.

## Writing tests that actually verify

- A new test must **fail without your change and pass with it**. If you can't make it fail, it tests nothing — this is the single most reliable check on a test's worth.
- Test observable behavior (inputs → outputs/effects), not implementation details (which private method got called). Behavior tests survive refactors; mock-verification tests break on every rename and catch nothing.
- Cover: the happy path, one boundary (empty, zero, max, unicode, duplicate), and one failure path (bad input, unavailable dependency). Three good tests beat fifteen shallow ones.
- Never weaken an assertion, broaden a tolerance, add a retry, or skip a test to get green. If an existing test fails after your change, first determine whether the test is wrong or your change is — with evidence — and say which in your summary.

## When you cannot execute (no env, no credentials, can't run the app)

Do not silently downgrade to vibes. Explicitly:

1. Say what you could not run and why.
2. State what you *did* verify (types, dry-run, reading the code path against the API docs).
3. Give the human the exact command(s) to run and what output to expect:

> "I couldn't run this — it needs the staging DB. To verify: run `npm run test:integration -- --grep export`, expect 4 passing. Then hit `GET /api/export?fmt=csv` and expect a `text/csv` response."

This turns "unverified" from a hidden risk into a two-minute task for the human.

## Reporting results honestly

Your final summary must contain, in plain language:

- **What was verified and how**: "Ran `pytest tests/auth/ -x` — 31 passed. Manually called `/login` with a bad password — got 401 with the generic message."
- **What was NOT verified**: anything you couldn't run, didn't cover, or assumed.
- **Failures, verbatim**: if something fails, paste the actual error, don't paraphrase it into softness. "2 tests fail with `AssertionError: expected 200 got 500` — this is pre-existing on main / caused by my change" (say which — and confirm the pre-existing claim by checking main, don't assert it hopefully).
- **No hedged success.** "Everything should be working now" is banned vocabulary. Either you observed it working, or you say what remains unobserved.

A truthful "it doesn't work yet, here's where it fails" builds trust and gets fixed in minutes. A false "done" destroys trust and gets discovered in production.

## Quick checklist (copy into any task)

```
[ ] Success criteria from the plan re-read; verifying against those
[ ] Change exercised through its real entry point (not just unit-level)
[ ] Bug fix: original reproduction confirmed fixed
[ ] One edge case + one failure path tried
[ ] Existing tests run; output actually read
[ ] New tests fail without the change, pass with it
[ ] Summary states: verified (how), unverified (why), failures (verbatim)
```
