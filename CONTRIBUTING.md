# Contributing

Thanks for looking at projektor. **If you have an idea, open a pull request.** You
don't need an issue first, or permission, and it doesn't have to be finished.

projektor is open source under the [MIT licence](./LICENSE). Everyone taking part
is asked to follow the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Pull requests over issues

A pull request shows exactly what you mean. It can be tried, changed, merged or
turned down, which is usually quicker for both of us than discussing it in an issue.

| You have | Do this |
|---|---|
| A docs fix or a typo | Open a pull request. "Edit page" at the bottom of a [docs page](https://tajd.github.io/projektor/) lets you do it in the browser. |
| A bug you can fix | Open a pull request with a test that fails without your fix. |
| A small improvement | Open a pull request that says what problem it solves. |
| A bigger idea | Open a **draft** pull request with the smallest version that shows it. See below. |
| A bug you can't fix, or a question | [Open an issue](https://github.com/TAJD/projektor/issues/new/choose). |
| A security problem | Report it privately, as [SECURITY.md](./SECURITY.md) describes. Please don't open a pull request or an issue. |

If I say no to a pull request, I'll say why. It isn't a mark against you, and a
closed pull request is still a useful record of the idea.

### Bigger ideas: start with a sketch

The draft pull request is the proposal. A rough screen, one working endpoint or a
page of docs for a feature that doesn't exist yet are all fine. Tests can wait and
CI can be red. In the description, say who has the problem, what they do today, and
what you'd like feedback on.

**Please wait for a yes on the sketch before building the rest** if it involves:

- a database migration
- sign-in, permissions or tokens
- a new REST route or MCP tool
- a new dependency
- more than about 500 changed lines

These are slow to review and hard to undo, and I don't want you to spend a week on
something that then has to change shape. Once we agree, send it as a few small pull
requests rather than one large one.

[Purpose and scope](https://tajd.github.io/projektor/philosophy/design-principles/#purpose-and-scope)
says what's in and out.

### Using AI

AI-assisted pull requests are welcome; much of projektor is written that way. Read
and test the change yourself before you send it, and answer review comments in your
own words.

## Running it locally

You need Node 22.23.4 or newer and pnpm. The full setup is in the
[Dev workflow](./AGENTS.md#dev-workflow) section of AGENTS.md; the short version:

```bash
pnpm install

# One-time local secrets so the frontend can auth without Cloudflare Access
cp apps/api/.dev.vars.example apps/api/.dev.vars
cp apps/web/.env.example apps/web/.env

pnpm dev    # API on :8787, web on :4321 (applies local D1 migrations first)

# In another terminal: seed a workspace, user and token
# (it also prints the `claude mcp add ...` command to connect an agent)
curl -H "X-Bootstrap-Secret: localdev" http://127.0.0.1:8787/bootstrap
```

Then open http://localhost:4321. You don't need a Cloudflare account for local
development: the API runs on Miniflare with a local D1 database.

`pnpm install` also sets up a pre-commit hook that type-checks and lints your
changed files.

## Looking for something to do?

- The [public roadmap](https://tajd.github.io/projektor/roadmap/) lists what's
  planned. Anything in the "On the roadmap" column is open to a sketch.
- Issues labelled
  [`good first issue`](https://github.com/TAJD/projektor/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  are small and self-contained, with the files to change and what "done" looks
  like written down.
- If you're picking up an existing issue, leave a comment or open a draft pull
  request early, so nobody duplicates the work.

## How the code is organised

[AGENTS.md](./AGENTS.md) is the source of truth for conventions - for humans as
well as agents, despite the name. The parts worth reading first:

- **The service-layer contract.** Business logic lives in
  `apps/api/src/services/`; REST routes and MCP tools are thin wrappers over it
  and must stay at parity.
- **File layout per domain**, including where tests go.
- **Conventions & gotchas**, such as registering new migrations in the test setup.

When you fix a bug or add a feature, add a test that confirms the behaviour.

## Before opening a pull request

CI (`.github/workflows/ci.yml`) runs these on every pull request, and they all
need to pass before merge (a draft can be red):

```bash
pnpm gen:docs                                # must leave no diff
pnpm lint
pnpm check:i18n
pnpm turbo type-check
pnpm --filter @projektor/db test
pnpm --filter @projektor/api test:coverage
pnpm --filter @projektor/web test:coverage
pnpm --filter @projektor/web build
pnpm --filter @projektor/api build
pnpm bundle-budget
pnpm --filter @projektor/docs build
```

For a small change you don't have to run all of them locally: run the ones for
the packages you touched, and CI will catch the rest. To run a single test file,
see the [testing reference](./apps/docs/src/content/docs/contributing/testing.md).
The pull request template has a short checklist.

## Review

projektor has one maintainer (me, Tom), working alongside AI agents. In practice:

- I read every issue and pull request, but reviews happen when I can get to them
  rather than on a fixed schedule. A friendly nudge after a week is fine.
- Small, focused pull requests get reviewed and merged fastest.
- On a draft I look at the idea first and leave code details until we agree on it.
- I may suggest changes, or occasionally push small fixes to your branch to get
  it over the line.
- I cut releases after merge, so there's nothing release-related you need to do.
