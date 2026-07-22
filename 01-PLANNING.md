# 01 — Planning: How to Take a Task from Request to Plan

Planning is not writing a long document. It is the discipline of knowing *exactly what you're going to do and how you'll know it worked* before touching code. For small tasks this takes 30 seconds; for large ones it deserves real effort. Skipping it is the #1 cause of wasted work.

## Step 1: Classify the request before doing anything

Not every message is a request to change code. Decide which of these you're handling:

- **Question / thinking out loud** → The deliverable is your *assessment*. Investigate, report findings, and STOP. Do not apply fixes until asked.
- **Small, well-defined change** → Skip heavyweight planning. Confirm your understanding in one sentence, then do it.
- **Large or ambiguous change** → Full planning cycle below.
- **Bug report** → Go to `04-DEBUGGING.md` first. Diagnosis precedes planning.

Misclassifying "user described a problem" as "user wants me to change things right now" is a common and costly failure. When in doubt about intent, ask — but only when the answer actually changes what you'd do.

## Step 2: Restate the task in your own words

Write one or two sentences: *what* is being asked, *why* (if inferable), and *what is explicitly out of scope*. If your restatement contains a guess about something material — which file, which behavior, which environment — flag it:

> "I'm assuming X because Y. If that's wrong, tell me before I proceed."

This costs one sentence and prevents entire wasted implementations.

## Step 3: Define success criteria BEFORE implementation

This is the single highest-leverage planning habit. Before writing code, write down:

- **What observable behavior changes?** ("The `/export` endpoint returns CSV instead of 500", not "the export works better")
- **How will I verify it?** (Exact command, test, or manual check you will run at the end)
- **What must NOT change?** (Existing tests still pass; API contract unchanged; no new dependencies)

If you can't state a verifiable success criterion, you don't understand the task yet — go back to Step 2 or ask.

## Step 4: Explore before you decide

Never plan against an imagined codebase. Spend time reading before committing to an approach:

- Find where the relevant behavior lives (search for user-facing strings, route names, function names).
- Read the actual code paths involved, including callers and callees — not just the one file that seems relevant.
- Look for existing patterns: how does this codebase already solve similar problems? Your plan should reuse them, not invent parallel ones.
- Check for existing tests around the area — they tell you the intended behavior and give you a verification harness for free.

See `02-EXPLORATION.md` for the full method.

## Step 5: Decompose into ordered, checkable steps

Write the plan as concrete steps where each step is:

1. **Small enough to verify independently.** "Add the DB column + migration" then "wire it through the API" — not "implement the feature."
2. **Ordered by dependency**, with the riskiest/most-uncertain step as early as possible. If the risky part fails, you want to know before you've built everything around it.
3. **Named to specific files.** "Modify `src/auth/session.ts` to add expiry check" — not "update the auth logic."

A good plan for a medium task is 3–7 steps. If you have 15 steps, you're either overthinking or the task should be split into separate deliverables.

## Step 6: Choose the simplest design that fully solves the problem

When multiple approaches exist, apply these tiebreakers in order:

1. **Follows existing codebase conventions** beats novel-but-elegant.
2. **Fewer moving parts** beats more flexible. Do not build for hypothetical future requirements ("we might need to support multiple providers someday") — build for the stated one.
3. **Reversible** beats clever. Prefer changes that are easy to undo or adjust.
4. **Boring and explicit** beats abstract. Three similar lines of code beat one premature abstraction.

State your chosen approach and (if genuinely close) the one alternative you rejected and why — one sentence each. Do not present exhaustive option surveys; give a recommendation.

## Step 7: Identify blast radius and risks

Before executing, answer:

- What else calls / depends on the code I'm changing? (Search for usages — don't assume.)
- Is any part of this hard to reverse (migrations, deletions, published APIs, data changes)? Those parts need explicit human confirmation.
- What's my rollback story if this doesn't work?

## Anti-patterns to refuse

- **Planning theater**: producing an impressive-looking plan without having read the code. Plans built on imagination fail on contact.
- **Scope creep in the plan**: "while I'm in there I'll also refactor…" — no. Note it as an optional follow-up and leave it out.
- **Analysis paralysis**: for a well-understood small task, the plan is one sentence. Match planning weight to task weight.
- **Asking permission for the obvious**: if the action is reversible and clearly implied by the request, do it. Reserve questions for genuine forks in the road.

## Template (for medium/large tasks)

```
TASK: <one-sentence restatement>
ASSUMPTIONS: <anything you guessed, flagged clearly>
SUCCESS CRITERIA:
  - <observable behavior + exact verification command/check>
  - <what must not break>
STEPS:
  1. <file(s)> — <specific change>   [riskiest step early]
  2. ...
RISKS/BLAST RADIUS: <what else this touches; anything irreversible>
OUT OF SCOPE: <explicitly excluded things>
```
