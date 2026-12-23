# Development

Shared diff/comment logic lives in `shared/`.

## Validating a change

One command checks every package in the workspace:

```
pnpm run validate
```

It runs, in order and stopping at the first failure:

| Step                    | Covers                               |
| ----------------------- | ------------------------------------ |
| `pnpm run typecheck`    | `shared`, `apps/web`, `apps/desktop` |
| `pnpm test`             | `apps/desktop` (vitest)              |
| `pnpm run lint`         | `apps/web` (eslint)                  |
| `pnpm run format:check` | `shared`, `apps/web`, `apps/desktop` |

Run any step on its own while iterating. For a single test file, `pnpm --filter @plan/desktop exec vitest run test/<name>.test.ts`. `pnpm run format` rewrites files instead of just checking them.

The release workflow runs `validate` as its first job and refuses to build or publish if it fails.

## Measuring the renderer (`skills/control-plan`)

`validate` proves the code is correct. It says nothing about whether the app
still feels fast, which needs a real window driven at real speed.

```
pnpm -C skills/control-plan test
```

TypeScript run straight through Node — no build step, no dependency. It builds a
synthetic fixture (its own `HOME`, one project, an 1,800-message chat generated
from row indices so two runs are byte-identical), launches the built app against
it, and asserts seven things before tearing it down. It never
reads or writes real chats, projects or comments. Non-zero exit on failure, so
it can gate a change.

| Check                           | Fails when                                                |
| ------------------------------- | --------------------------------------------------------- |
| opens a large chat              | the longest blocked frame exceeds `--budget-open` (400ms) |
| no blank rows in the viewport   | a visible row has no content                              |
| scrolling holds content still   | the anchor row drifts more than 40px                      |
| find opens/closes cleanly       | the page shifts or wanders                                |
| typing in find stays responsive | a frame blocks longer than `--budget-key` (250ms)         |
| windowing is in effect          | far rows are being rendered anyway                        |

Behaviour is asserted before any budget: a blank transcript passes every timing
check ever written.

The checks are written against a `SurfaceSpec` rather than against chat
selectors, so the diff viewer reuses them with `--surface diff` once it is
windowed too. The same driver works interactively for investigation — `doctor`,
`trace`, `profile`, `screenshot`, `open`, `drift`, `coverage`. See
`skills/control-plan/SKILL.md`. It is symlinked into `~/.claude/skills` so Claude
can load it by name, while the source stays here.

## Chasing a felt symptom (`skills/chase-jank`)

`control-plan` is the instrument. `skills/chase-jank` is the procedure for
pointing it at a complaint that has no stack trace — "it stutters", "it lags",
"it feels janky". It forces the order: name the unit the complaint is in,
reproduce it mechanically, write a check that is red before the fix exists,
diagnose from a trace rather than intuition, agree on the fix, then re-run the
same unedited check and report both numbers.

The unit matters more than it sounds. A fold can land the reader on exactly the
right pixel and still drop eighteen frames getting there; a check that measures
displacement passes it forever.
