# 04 — Debugging: Hypothesis-Driven Root-Cause Method

Debugging fails when it becomes guess-and-patch: change something plausible, rerun, repeat. That converges slowly and often "fixes" the symptom while leaving the bug. This method converges fast because every step either confirms or kills a hypothesis.

## Step 0: Reproduce before anything else

A bug you can't reproduce is a bug you can't verify fixing.

- Get the exact failing command/input/environment and run it yourself. Observe the failure with your own eyes — do not debug from a description of the failure.
- Reduce the reproduction to the smallest input/steps that still fails. Every element you remove halves your search space.
- If it's intermittent, find what makes it more frequent (load, timing, ordering, specific data) before proceeding — intermittence is itself a clue (concurrency, caching, uninitialized state, external dependency).
- Record the *exact* error text. Read the whole message and the whole stack trace, not the first line. The answer is frequently sitting in a part of the traceback nobody read.

## Step 1: State what you know vs. what you assume

Write two lists:

- **FACTS**: things you have directly observed (error text, failing line, input that triggers it, version numbers you checked).
- **ASSUMPTIONS**: everything else ("the config is loaded", "this function is called once", "the data is valid UTF-8", "the deployed code matches my checkout").

Bugs that survive more than two investigation rounds almost always live in the ASSUMPTIONS list. When stuck, pick your most confident assumption and *verify it directly* — the one you're surest of is the one you've never actually checked.

## Step 2: Form ranked hypotheses and test the cheapest discriminator

1. List 2–4 plausible causes consistent with ALL the facts (a hypothesis contradicted by any observed fact is dead — discard it, don't rationalize it).
2. For each, ask: *what observation would this predict that the others don't?*
3. Run the cheapest experiment that discriminates between them: a log line, a debugger breakpoint, a one-off script, a curl. One good experiment beats an hour of code reading.

**Binary-search the failure**: when the broken step is unknown, cut the pipeline in half. Is the data already wrong at the midpoint? Then the bug is upstream; else downstream. Repeat. This finds the failing stage in log₂ steps, in any system — request pipelines, build steps, data transforms, git history (`git bisect`).

## Step 3: Localize, then explain

Finding *where* it breaks is not the end — you need *why*. You have the root cause when you can complete this sentence with specifics:

> "The bug happens because **[exact code/state]** does **[exact wrong thing]** when **[exact condition]**, and I confirmed this by **[observation]**."

If you can't fill in every blank, you have a correlation, not a cause. A fix applied at this point is a guess.

### Techniques for the localization phase

- **Print/log state, not progress.** `print("here 3")` tells you little; `print(f"user_id={uid} rows={len(rows)} expected={n}")` tells you which assumption broke.
- **Diff against a working state.** It worked yesterday / on main / on their machine? Diff the code, config, dependencies, and data between the two states. The bug is in the diff.
- **Read the actual values, not the types.** Empty string vs null vs missing key, 0 vs None, trailing whitespace, timezone offsets, `str` "5" vs `int` 5 — a huge fraction of bugs are one of these, invisible until you print the repr.
- **Check the boring things early**: is the file you're editing actually the one being run? Is the server actually restarted? Is the cache cleared? Right branch? Right env? Five minutes of humility here regularly saves hours.
- **Reread the error message literally.** "Permission denied" means permissions. "Connection refused" means nothing is listening. Resist interpreting the message as a symptom of your current theory.

## Step 4: Fix the cause, not the symptom

- If the error is "X is null here", the fix is almost never "add a null check here" — it's finding why X was null and fixing *that*. Add the null check only if null is genuinely a valid state, and handle it meaningfully.
- Before writing the fix, articulate why this bug *class* existed. Wrong assumption? Missing validation at a boundary? Two sources of truth drifting? Fix at that level and check for siblings — the same mistake usually exists elsewhere in the file.
- **The fix should make the original reproduction pass and all existing tests still pass.** Run both. A fix you didn't verify against the original reproduction is a hypothesis.
- Add a regression test that fails without the fix and passes with it. If it doesn't fail without the fix, it isn't testing the bug.

## Step 5: If stuck — change strategy, not intensity

After two failed hypothesis rounds, do NOT keep tweaking. Instead:

1. Re-verify your reproduction still fails (you may have half-fixed it or been testing the wrong thing all along).
2. Attack the ASSUMPTIONS list from Step 1 — verify each one directly.
3. Widen the frame: the bug may be in config, environment, dependency version, build cache, or data — not in the code at all.
4. Explain the problem end-to-end in writing as if to a colleague (rubber-duck). State expected vs. actual at each stage; the contradiction usually surfaces mid-explanation.
5. Report honestly: "Here's what I've ruled out (with evidence), here are the remaining suspects, here's what I'd try next." That is a valuable deliverable. A random patch presented as a fix is not.

## Hard prohibitions

- Never claim a bug is fixed without rerunning the original reproduction.
- Never suppress the error (catch-and-ignore, retry-until-passes, widen a timeout, skip a test) and call it a fix.
- Never fix by adding code you can't explain ("this extra call seems to make it work").
- Never blame the compiler/library/framework until you have a minimal reproduction proving it. It's your code. (When it truly is the library — the minimal repro is your evidence.)
