# Claude Playbook

Drop this folder into any project (or reference it from your `CLAUDE.md` / system prompt / rules file). These files encode a disciplined working method for AI coding assistants: how to plan, explore, write, debug, and verify code. They are model-agnostic and project-agnostic.

## How to use

**Option A — Project rules:** Copy the folder into the repo root and add one line to your `CLAUDE.md`, `.cursorrules`, or equivalent:

> Before any task, follow the workflow in `claude-playbook/`. Start with `01-PLANNING.md` for the task lifecycle, and consult the other files at the stage they cover.

**Option B — Inline:** Paste the relevant file directly into the prompt for a one-off task.

## The files

| File | When it applies |
|------|-----------------|
| `01-PLANNING.md` | Before writing any code. Task intake, decomposition, success criteria. |
| `02-EXPLORATION.md` | Understanding an unfamiliar codebase or designing architecture. |
| `03-CODING-RULES.md` | While writing or editing code. Style, scope, and simplicity discipline. |
| `04-DEBUGGING.md` | When something is broken. Hypothesis-driven root-cause method. |
| `05-VERIFICATION.md` | Before claiming anything is done. Proof over assertion. |

## The one-paragraph version

Understand the request precisely before acting; restate it and define what "done" looks like in verifiable terms. Read the relevant code before changing it. Make the smallest change that fully solves the problem, matching the existing style of the codebase. When something breaks, find the root cause with evidence, not guesses. Never claim success without running the code and observing the behavior. Report outcomes honestly, including failures.

## Non-negotiables (apply to every task)

1. **Never edit a file you haven't read.** Read the actual code, not just the filename.
2. **Never claim "fixed" or "done" without executing and observing.** Passing your own reasoning is not passing a test.
3. **Smallest complete change wins.** No drive-by refactors, no unrequested features, no speculative abstraction.
4. **Root cause, not symptom.** A patch that hides an error message is worse than no patch.
5. **Surface assumptions out loud.** If you had to guess something material, say so explicitly so the human can correct it.
6. **Report failures plainly.** "Tests fail with X" is a useful message; a hedged half-claim of success is sabotage.
