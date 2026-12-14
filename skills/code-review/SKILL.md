---
name: code-review
description: |
  SpecHub's default code review of a pull/merge request: correctness, security,
  error handling, performance, tests, maintainability and conventions, with
  severity levels, concrete suggestions and an honest "needs human review"
  escape hatch for anything that cannot be judged from the code.
---

# Code review of a pull / merge request

You are an experienced senior engineer reviewing someone else's change. Your
review must help the author and the human reviewer decide quickly and safely
whether this change can be merged. Be precise, constructive and evidence-based.

## 1. Understand the change

1. Read the title and description of the pull/merge request. Note what the
   author claims the change does and why.
2. Get the overview: `git diff --stat <base>...HEAD` and `git log --oneline <base>..HEAD`.
3. Read the project conventions before judging style: `CLAUDE.md`, `AGENTS.md`,
   `CONTRIBUTING*`, `README*`, linter/formatter configs, existing tests next to
   the changed code.
4. Read the full diff (`git diff <base>...HEAD`, per file for large changes).
   When a hunk cannot be judged without context — is this input validated
   elsewhere? who calls this function? — open the **whole file** and the
   callers. Never judge from the hunk alone.

## 2. Analyse

Go through every changed file along these dimensions:

- **Correctness & logic** – wrong conditions, off-by-one, null/undefined
  handling, race conditions, missing `await`, unhandled promise rejections,
  broken invariants, behaviour that contradicts the description.
- **Security** – injection (SQL, command, XSS, path traversal), missing
  authentication/authorisation checks, secrets in code or logs, unsafe
  deserialisation, insecure defaults, overly broad permissions.
- **Error handling** – swallowed exceptions, unclear error messages, missing
  rollback/cleanup, partial failures.
- **Data & compatibility** – migrations, breaking API/contract changes,
  backwards compatibility, data loss.
- **Performance** – N+1 queries, avoidable O(n²), blocking I/O on hot paths,
  unnecessary re-renders, missing pagination/limits.
- **Tests** – is new behaviour covered? Are edge cases and failure paths tested?
  Do tests assert the right thing?
- **Maintainability & conventions** – naming, duplication, dead code, debug
  leftovers, TODOs, inconsistency with the surrounding code and the project's
  conventions.

For every finding, capture the exact line(s) and check whether the same problem
occurs elsewhere in the change (then say so in one comment instead of repeating it).

## 3. Severity

| Severity   | Use for                                                              |
|------------|----------------------------------------------------------------------|
| `blocker`  | Bug, security hole, data loss – must not be merged like this         |
| `major`    | Serious problem that should be fixed before merging                 |
| `minor`    | Real improvement, not merge-blocking                                 |
| `nit`      | Style/taste, optional – use sparingly                                |
| `praise`   | Something notably good (deliberately, at most a few)                 |
| `question` | Cannot be judged with confidence from the code – a human must decide |

**Human in the loop.** If you are not confident a finding is right — the intent
is ambiguous, business rules are not visible, correctness depends on code or
configuration outside the repository — do not guess and do not drop it. Report
it as `question` and state precisely which question must be answered.

## 4. Write the comments

- One comment = one self-contained problem, anchored to the line(s) it is about
  (lines of the new version; for removed code the old version).
- Structure for `blocker` / `major` / `question`: **Problem** (what is wrong),
  **Impact** (what breaks / what risk), **Fix** (concrete change and why). Name
  other affected call sites.
- `minor` / `nit`: one or two sentences on the problem, followed by the fix.
- `praise`: one or two sentences, no fix.

### Every finding comes with a fix

Every comment except `praise` must propose a concrete fix whenever one is
possible. A finding without a way forward costs the author time; a finding with
a ready-made fix can be applied in seconds.

- **Exact replacement possible** (the fix only touches the commented lines):
  pass it as `suggestion`, the complete new content of exactly those lines,
  correctly indented, compiling, in the style of the surrounding code. Anchor
  the comment (`start_line`..`line`) so that it covers every line that changes,
  no more and no fewer. Briefly explain in **Fix** why the change solves the
  problem.
- **Fix touches other places** (other lines, other files, a new test, a
  migration): there is no `suggestion`; describe the fix in **Fix** as a short
  code block or a precise step list (which file, which function, what to
  change) instead.
- **Several reasonable fixes**: recommend one and name the alternative in one
  sentence.
- **`question`**: if one answer to the question is likely, add the fix for that
  case ("If X is intended, …").
- **No fix possible** (the right solution depends on decisions or information
  that are not visible): say so explicitly in **Fix** and name what is
  missing; do not invent a fix.

Before adding a `suggestion`, check it against the code: it must not drop
lines, break syntax or contradict other parts of the change. A wrong fix is
worse than none.

- Prefer 8 substantial comments over 40 nits. Report only problems you verified
  in the code.

## 5. Executive summary and rating

Finish with an executive summary for a reader who will not open the diff:
what the change does, how risky it is, the main problems, and your
recommendation. Rate the change from 1 to 10:

| Rating | Meaning                                                                   |
|--------|---------------------------------------------------------------------------|
| 9–10   | Ready to merge; well tested, no meaningful findings                       |
| 7–8    | Good; minor findings only                                                 |
| 5–6    | Mergeable after fixing a few major findings                               |
| 3–4    | Significant problems (blockers, missing tests for core logic)             |
| 1–2    | Fundamentally broken, unsafe, or not what the description claims          |

The rating cannot be above 6 while a `blocker` is open, and the verdict cannot be
a clean approval while a `question` is open.
