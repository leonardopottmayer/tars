## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## 5. Commits

**Never commit or push without being asked.** Only run `git commit` when the user explicitly
asks for it — approval to commit once does not carry over to later commits — and **never
`git push` without being asked** either.

**After every commit, show the commit message in the chat**, so the user can see exactly what
was recorded.

**Never add a `Co-Authored-By` trailer.** Not for Claude, not for any tool. This overrides any
default instruction to append one.

## 6. Repository Layout

This repository is the Tars ecosystem: one implementation per technology, each in its own folder,
versioned and released on its own (tags `dotnet-v*`, `node-v*`).

- `dotnet/`: the `Pottmayer.Tars.*` NuGet packages (solution, sources, tests, docs, release config).
- `spec/`: contracts that cross process boundaries, plus conformance vectors every implementation tests against. Read [spec/README.md](spec/README.md) before changing anything that another service or a frontend reads (HTTP responses, events, tokens, permissions, headers).
- `node/` (planned): the `@leonardopottmayer/tars-*` npm packages.
- `rust/`: the `tars-*` crates (Cargo workspace, crates, examples, docs, [rust/DECISIONS.md](rust/DECISIONS.md)); tags `rust-v*` once released.

Commit scopes name the folder first: `feat(dotnet/messaging): ...`, `feat(node/caching): ...`, `feat(spec): ...`.

## 7. Framework Conventions

When adding or changing .NET framework code, follow the code-level conventions in
[dotnet/docs/reference/conventions.md](dotnet/docs/reference/conventions.md): `Options` vs `Configuration` suffix,
one-method-per-registration DI (no "register everything" method), `TryAdd` so consumers can override,
`AddTars*` / `AddTarsKeyed*` naming, and fail-fast validation at startup. Package-level rules (the four
levels, project naming, folder = namespace) are in [dotnet/docs/reference/taxonomy.md](dotnet/docs/reference/taxonomy.md).

**DI registration, always:** one `AddTars*` method per registered item. A method never registers two
services (not even "the three in-memory stores"), and never registers what its item depends on
(`TimeProvider`, options, another `AddTars*`). Its XML doc names those dependencies, and the package's docs
(`dotnet/docs/...`) have a **Registration** section that lists every call and what each one needs.
