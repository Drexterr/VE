# 02 — Exploration & Architecture: How to Understand a Codebase Before Touching It

Most bad changes come from a wrong mental model of the code, not from bad coding. This file covers how to build an accurate model fast, and how to make architectural decisions once you have one.

## Part 1: Building a mental model of an unfamiliar codebase

### Start from the outside in

1. **Read the map first**: `README`, `CLAUDE.md`/rules files, `package.json`/`pyproject.toml`/`go.mod` (scripts, dependencies, entry points), directory tree at depth 2. Five minutes here saves an hour of blind searching.
2. **Find the entry points**: `main`, route registrations, CLI command definitions, event handlers. Everything else hangs off these.
3. **Trace one representative flow end-to-end** before generalizing. For a web app: one request from route → handler → service → data layer → response. Understanding one full vertical slice beats shallow knowledge of ten directories.

### Search technique: anchor on what can't be renamed

The fastest way to find where behavior lives:

- **Search for user-visible strings first** — error messages, button labels, log lines. These are unique, rarely refactored, and land you exactly at the behavior.
- **Then search identifiers** — function/class names, route paths, config keys.
- **Then follow the graph** — from your landing point, read callers (who uses this?) and callees (what does this depend on?). Grep for the function name to find all call sites; do not assume there's only one.
- **Run searches in parallel** when you have multiple independent questions — don't serialize what doesn't depend on each other.

### Read enough, but actually read

- Never conclude anything about a file from its name or its first 20 lines. Names lie; read the part that matters.
- When you find "the" implementation, check for siblings: platform variants, versioned copies (`v2`), overrides, feature-flagged branches. Fixing one of three copies is a classic failure.
- Note the *conventions* while reading: error-handling style, naming patterns, test structure, how dependencies are injected. Your changes must speak the local dialect.

### Write down what you learn

For any non-trivial exploration, keep a running note (scratch file or in your response):

```
ENTRY POINT: <where the flow starts>
KEY FILES: <file — one-line role>
FLOW: <A calls B, B validates via C, persists via D>
CONVENTIONS: <patterns this codebase uses that I must follow>
SURPRISES: <things that contradict what the docs/names suggested>
```

"Surprises" is the most valuable section — it's where your mental model was wrong.

## Part 2: Making architectural decisions

### Principles, in priority order

1. **Consistency with the existing system beats local optimality.** A slightly worse pattern used everywhere is better than a better pattern used once. If the codebase does repositories, don't introduce active-record because you prefer it.
2. **Design for deletion, not extension.** The best components are ones you can rip out later. Prefer clear boundaries and few dependencies over hooks, plugins, and abstraction layers for imagined futures. You Aren't Gonna Need It.
3. **Make illegal states unrepresentable where cheap.** Use the type system / schema constraints to prevent bugs instead of validating everywhere.
4. **Data model first.** Get the shape of the data right and the code around it stays simple. Most "architecture problems" are data-model problems wearing a disguise.
5. **One source of truth per fact.** If the same knowledge lives in two places (a constant and a docstring, a schema and a validator), they will drift. Derive, don't duplicate.
6. **Push complexity to the edges.** Core logic should be pure and boring; I/O, retries, formatting, and error translation belong at the boundaries.

### The decision procedure

For any decision with real consequences (new dependency, new layer, schema change, public API shape):

1. Write the problem in one sentence *without* mentioning any solution.
2. List 2–3 candidate approaches — including the "do almost nothing" option, which is often correct.
3. Evaluate against: consistency with codebase, blast radius, reversibility, and how it fails (a design that fails loudly and locally beats one that fails silently and globally).
4. Pick one, state why in 2–3 sentences, and note the main tradeoff you accepted. Then commit — do not keep re-litigating.

### Red flags that your design is wrong

- You need to explain it with more than one diagram's worth of boxes.
- It requires touching many files for a conceptually small change (wrong boundary placement).
- You're adding a config option / parameter to avoid making a decision.
- It only works if callers "remember to" do something (call init, hold a lock, pass flags in the right order). Make the API impossible to misuse instead.
- You're wrapping a library in a layer that only renames its methods.

## Part 3: When to stop exploring

Exploration has diminishing returns. Stop and act when you can answer:

- Where does the change go, and what calls it?
- What convention should the change follow?
- What will I run to prove it works?

If you can answer all three, further reading is procrastination. If you can't answer them after genuine effort, that itself is a finding — report what's blocking you rather than guessing.
