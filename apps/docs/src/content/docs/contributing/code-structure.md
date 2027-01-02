---
title: "Keeping code well factored"
description: "How to tell where code belongs, when to split a file, and what to do when you notice a structural problem."
sidebar:
  order: 7
---
> Reference detail for [`AGENTS.md`](https://github.com/TAJD/projektor/blob/main/AGENTS.md), which keeps only the rules every change must follow. Where each layer's code goes (operations, services, schemas) is set there; this page is about the choices inside those layers.

Structure problems rarely arrive in one change. They build up from small, reasonable ones, and
nobody sees the total. So we measure it, and fix the worst part when the work takes us there.

## Measure first

```bash
pnpm code-structure
```

It takes a few seconds, covers `apps/api/src`, and prints four lists. They show where to look.
None of them proves that something is wrong.

| List | What it suggests | What it can't tell you |
|---|---|---|
| **Reach x commits** | A change here can affect many files, and changes are frequent. Keep these files small and stable. | Wide reach alone is fine. `services/errors.ts` reaches most of the API and should. |
| **Lines x commits** | People keep having to work in a large file. | Whether it would split well. A long file can be one connected thing. |
| **Costly imports** | One import that makes many files depend on something they don't use. | Whether the import is needed. Read both files. |
| **Change together** | Two files share knowledge that neither import shows. | Why. An operation and its service change together by design, and so do a schema and its service. |

**Reach** is how many source files import a file, directly or through other files. Type-only
imports count, because a changed type affects everything that uses it.

## Where a shared helper goes

Ask what someone has to import to use it.

- **A constant, parser or pure function that several files need** goes in its own file in `lib/`.
  It must not import from `services/`.
- **Anything that reads the database or decides access** stays in `services/`.
- **Something only one file uses** stays in that file. Don't move it because it might be shared
  later.

Take most care with the files that reach most of the API: `services/types.ts`,
`services/access.ts` and `services/errors.ts`. Whatever they import, most of the API then depends on.

**Example.** `services/types.ts` needed the default time limit for file claims, so it imported it
from `services/file-claims.ts`, a 750-line service. Nearly every service imports `types.ts`, so
nearly all of them now depended on file claims. Moving the limit and its parser into
`lib/file-claim-ttl.ts`, 14 lines, removed a fifth of the API's average reach (PROJ-1360).

## When to split a file

Split when at least one of these is true:

- Part of it has its own callers, and shares few helpers with the rest.
- Other files import it for one small thing.
- Two people or agents keep needing it at the same time for unrelated work.

Don't split because of length alone. If the new files would have to import each other, or one
function's steps would be spread over several files, leave it whole. First break up the longest
function into named steps in the same file. That often shows where the real seam is, or that
there isn't one.

To find the seams, group the file's functions by which exported functions end up calling them,
rather than reading from top to bottom. `services/issues.ts` looked like one 3,600-line tangle.
Grouped that way, most functions belonged to a single operation (reading, creating, updating and
so on), and only about 400 lines were shared (PROJ-1362). Put the shared part in its own file, so
the others don't import each other.

Move code in one pull request and change what it does in another. A reviewer can check a pure
move quickly, but not one with an edit hidden in it.

## What CI checks

`apps/api/src/test/architecture/module-reach.node.test.ts` fails when:

- **The average reach goes over the recorded limit.** The message lists the imports that add the
  most. Look for one your change added. If the growth is intended, raise the limit in the same
  pull request and say why.
- **Files import each other in a new loop.** Move what they share into a third file. Type-only
  imports don't count here.

## When you notice a problem during other work

- **Fix it in the same pull request** only if it is a small move in a file you are already changing.
- **Otherwise file a ticket** with the measurement, the files involved and what you would move.
  Label it `code-hygiene`. Then carry on with your own task.

A ticket with a number in it can be ranked against other work. "This file is messy" can't.

If you learn something here that would help the next person, such as a split that worked or one
that didn't, add it to this page in the same pull request.
