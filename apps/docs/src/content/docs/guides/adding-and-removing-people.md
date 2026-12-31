---
title: "Adding and removing people"
description: "For whoever runs an instance: safe sign-up settings, adding people, changing roles, removing them, urgent removal, and checking the result."
---
Two things decide who gets in. **Cloudflare Access** decides who can sign in at all.
**Projektor** decides which workspaces and projects they see. Adding and removing someone
means changing both.

Need to cut someone off now? Go to [Urgent removal](#urgent-removal).

## Safe settings

1. In `wrangler.toml`, set these under `[vars]`:

   ```toml
   ADMIN_EMAILS = "first@example.com,second@example.com"
   AUTO_JOIN_ROLE = "none"
   ```

2. Leave `WORKSPACE_DOMAIN_MAP` unset unless you need it.
3. Deploy. Allow up to 10 minutes for running servers to pick up the change.
4. Have both admins sign in once. On a new instance the first creates the default workspace
   and owns it. Invite the second to it as an owner, or have them use
   [Become owner](#take-ownership-of-a-workspace).

On a running instance, changing `ADMIN_EMAILS` does nothing: see
[Deployment administrators](#deployment-administrators).

**Check `AUTO_JOIN_ROLE` even if you never set it.** Older copies of `wrangler.example.toml`
set it to `viewer`, which lets in everyone Cloudflare Access admits.

Use two owners so that one can remove the other, and so that losing one account doesn't
leave you with none.

### What each setting does

- **`ADMIN_EMAILS`**: the first [deployment administrators](#deployment-administrators). It
  is read once and then ignored.
- **`WORKSPACE_DOMAIN_MAP`**: a new person joins the workspace mapped to their email domain, at
  the mapped role (`member` if the role is missing or unknown). Members are not changed.
- **`AUTO_JOIN_ROLE` = `viewer` or `member`**: a new person joins the default workspace at that
  role. Members are not changed.
- **`AUTO_JOIN_ROLE` = `none`, unset or anything else**: a new person joins nothing until
  invited. A value that isn't a role is logged as an error. Members are not changed.

Automatic joining never grants `owner` or `admin`. Either value becomes `viewer`.

These apply when someone signs in through Cloudflare Access, not when a token is used.

### Which wins

1. A **removal** beats all three. Someone removed from a workspace is not added back to it.
2. Then `WORKSPACE_DOMAIN_MAP`. A mapped person joins even if `AUTO_JOIN_ROLE` is `none`, and
   does not also join the default workspace. If the mapped workspace doesn't exist, they join
   nothing.
3. Then `AUTO_JOIN_ROLE`.

Deployment administrators join by the same rules as everyone else.

## Deployment administrators

They run the deployment: they see resource usage, see and revoke anyone's personal token,
create a workspace without belonging to one, manage the administrator list and take
ownership of a workspace. Being one doesn't make you a member or an owner of any workspace.
The one exception is first setup: on an instance with no workspace, the first administrator
to sign in creates the default one and owns it.

The list is kept in the database. The first time Projektor needs it, it copies every address
in `ADMIN_EMAILS` into the list, including people who haven't signed in yet. It never reads
the variable again, so editing it has no effect. When upgrading, keep it set until someone
has signed in.

### The Deployment page

Administrators see **Deployment** in the sidebar, whether or not they belong to a workspace.
It needs a signed-in browser session: API tokens and connected apps are refused, and there
are no MCP tools for it.

- **Administrators:** add an address, or remove one. The last administrator can't be
  removed, and to remove yourself another administrator must have signed in. Removing
  someone takes their administrator powers from their next request. It doesn't change their
  role in any workspace; the confirmation lists the workspaces they own.
- **Workspaces:** every workspace with its owners, including those with none.
- **Activity:** who added or removed an administrator or took ownership, and when.

### Take ownership of a workspace

**Become owner**, next to a workspace on the Deployment page, makes you an owner. It is
recorded on that page and in the workspace's [audit log](#check-the-result). If you weren't a
member, you get no groups or direct grants from an earlier membership. From then on you are an
ordinary owner, who can be demoted or removed like any other.

Administrators no longer become owners of new workspaces by themselves. Upgrading changes no
one's role: whoever owned a workspace still does.

### Without the web app

If nobody left can sign in as an administrator, change the list from the Cloudflare account.
Use your database name from `wrangler.toml`, and your own address in place of
`you@example.com`. Capitals don't matter. These changes are not in the Activity list.

```bash
# List them
wrangler d1 execute projektor --remote --command "SELECT email FROM deployment_admins"

# Add one, also the way back in if nobody is left
wrangler d1 execute projektor --remote --command "INSERT OR IGNORE INTO deployment_admins (email, added_at) VALUES ('you@example.com', unixepoch())"

# Remove one
wrangler d1 execute projektor --remote --command "DELETE FROM deployment_admins WHERE email = 'you@example.com'"
```

## How to run the member commands

The web app has no screen to invite or remove people, or to change their role. Use one of
these, signed in as an owner:

- **An MCP client** [connected to the workspace](/projektor/agents/mcp-connection/):
  `list_members`, `invite_member`, `update_member_role`, `remove_member`.
- **Your browser.** Open your instance, sign in, open the developer console and paste this.
  Change `projektor` to the workspace slug.

  ```js
  const slug = "projektor";
  const api = (method, path, body) =>
    fetch(`/api/workspaces/${slug}${path}`, {
      method,
      headers: { "X-Workspace-Slug": slug, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    }).then((r) => r.json());
  ```

  Then run what you need:

  ```js
  (await api("GET", "")).members; // each member's id, email and role
  await api("POST", "/members", { email: "person@example.com", role: "member" });
  await api("PATCH", "/members/USER_ID", { role: "viewer" });
  await api("DELETE", "/members/USER_ID");
  ```

Each command acts on **one workspace**. `await (await fetch("/api/workspaces")).json()` lists
the workspaces you belong to.

## Adding someone

1. In Cloudflare, let them sign in. Go to **Zero Trust** > **Access controls** >
   **Applications**, edit your Projektor application, and add their address to the Include
   rule of its Allow policy. Skip this if a rule already covers them, such as their email
   domain.
2. Invite them with `invite_member`, or rely on automatic joining.
3. Give them projects. Either add them to a group (**Groups** in the sidebar), or grant one
   project directly (open the project, then **Settings** > **Add project access**).
4. Ask them to sign in and confirm they see the projects.

Capitals in an email address don't matter: `Person@example.com` and `person@example.com`
are the same person. Instances used before this was so may still hold
[two accounts for one address](#two-accounts-for-one-address).

A new `member` or `viewer` sees **no projects** until you do step 3. Owners and admins see
all of them.

If they already joined automatically, the invite answers "Already a member". Change their
role instead.

An owner can invite any role. An admin can invite only a `member` or `viewer`.

### Project access

Access comes from groups and from direct grants, and the strongest grant wins. So **to take
someone off one project, check both**: every group they are in, and the project's direct
grants. Owners and admins manage groups. A project admin can also give workspace members a
direct grant on their project.

You can let a `member` or `viewer` create projects, with the toggle on the Groups screen or
`update_member_permissions`. Turning it off later does not remove access they already have,
including admin on the projects they created.

## Changing a role

1. Get their id with `list_members`.
2. Run `update_member_role` with `owner`, `admin`, `member` or `viewer`.

Only an owner can do this. It applies from their next request, to their tokens and connected
apps too.

What you can't change:

- You can't demote the last owner.
- Taking someone off the [administrator list](#deployment-administrators) doesn't demote
  them. Change the role as well.

## Removing someone

1. **Note what they have**, if you might need it later or need to replace a token: their role,
   groups and direct grants. On **Connect Agent**, look for workspace tokens with them as
   **Owner**. Those stop working at step 4, including ones a CI job or agent uses. Replace
   them first if the removal is planned.
2. **If they are a deployment administrator**, take them
   [off the list](#deployment-administrators).
3. **Cloudflare Access:** remove their address from the Allow policy. If a rule admits their
   whole domain, add an Exclude rule for their address, or disable them in your identity
   provider. Then end the session they already have: **Zero Trust** > **Team & Resources** >
   **Users**, select them, then **Action** > **Revoke**.
4. **Projektor:** run `remove_member` in **every** workspace they belong to. You can't remove
   yourself or the last owner.
5. **Rotate shared secrets they could have copied**: Cloudflare Access service tokens used by
   agents, workspace API tokens other people created, and feedback source tokens. Check their
   access to your Cloudflare account and deploy repository too.

### What `remove_member` ends

| | What happens |
|---|---|
| Their membership, groups and direct grants | Deleted. A later invite starts with no project access |
| API tokens they created for this workspace | Deleted. Agents and scripts using them stop |
| Their connected apps for this workspace | Disconnected |
| Their open live connections | Closed |
| Public share links they created | Stop working |
| **Personal tokens for all workspaces** | **Not deleted.** They lose this workspace, but see [below](#tokens-that-survive-a-removal) |
| Sign-in through Cloudflare Access | **Not affected.** That is step 3 |
| What they wrote | Stays |

If the answer says their connected apps could not be disconnected, the person is already
removed. Run the same command again with the same id.

### If you do only one step

- **Only Cloudflare Access.** Once their session is revoked they can't sign in to the web app,
  but they are still a member and nothing is revoked. Their API tokens and connected apps
  **keep working**, wherever those requests can still get past Access (with a service token, or
  on a path you bypass), until the
  [sign-in lapse](/projektor/architecture/access-control/#token-lifetimes-and-sign-in-lapse)
  ends them: 30 days after their last sign-in by default.
- **Only `remove_member`.** They lose that workspace at once. They can still sign in to the
  instance. If they belong to another workspace, they can use it and create new ones.

### Before you rely on a removal

Someone who would join automatically is **not** added back to the workspace you removed them
from. But:

- The removal covers one workspace. The domain map or automatic joining can still add them to
  another.
- A deployment administrator can [take ownership](#take-ownership-of-a-workspace) of any
  workspace, including one they were removed from. Take them off the list first.
- The removal covers one email address, however it is capitalised. If Access admits them under
  another address, they are a new person.
- Inviting them again clears the removal, and then the settings apply again. Only an owner
  can do it.

### Tokens that survive a removal

A personal token made without a workspace is not deleted. After removal it can't read the
workspace you removed them from. It still works in their other workspaces, and works here again
if you invite them back. It ends when it expires or when the sign-in lapse passes.

To end it now, [revoke it](#revoke-a-personal-token).

Someone who belongs to no workspace can't create one, so a removal from their last workspace
leaves them with nothing to use. Deployment administrators are the exception.

### Revoke a personal token

Both lists are on the **Connect Agent** page, and need a signed-in browser session. Revoking
stops the token at once.

- **Your own:** under **Your personal tokens**. Anyone signed in can do this.
- **Someone else's:** under **Everyone's personal tokens**, which only deployment
  administrators see. It lists each token's owner, including people who belong to no workspace.
  Being a workspace owner is not enough.

The revocation is in the [audit log](#check-the-result) of every workspace the token's owner
belongs to, with whoever revoked it. It is **not logged anywhere** if the owner belongs to no
workspace, so revoke before you remove them if you want the record.

## Urgent removal

**A leaked workspace API token** (`pk_…`, listed on **Connect Agent**): an owner or admin
revokes it there. It stops at once. Then check what it did.

**A leaked personal token for all workspaces:** its owner or a deployment
administrator [revokes it](#revoke-a-personal-token).

**A lost laptop or a taken-over account.** In this order:

1. Disable the account in your identity provider, or remove them from the Access policy.
2. Revoke their session in **Zero Trust** > **Team & Resources** > **Users**.
3. [Revoke their personal tokens](#revoke-a-personal-token).
4. Run `remove_member` in every workspace they belong to. This ends their workspace tokens
   and connected apps. If they are a deployment administrator, take them
   [off the list](#deployment-administrators).
5. Rotate shared secrets they could have copied.
6. [Check the audit log](#check-the-result) for what the account changed.

If the person is staying, invite them again once their account is secure, and give back their
groups and grants. Do step 3 first, or a surviving token works again.

If the account belongs to an owner, use a second owner for all of this.

## Check the result

1. Run `list_members` in each workspace. The person should be gone.
2. Open **Audit log** in the sidebar (owners and admins), or run `list_audit_log`. Expect a
   `member` removal, and a `credential` row for each workspace token and connected app it revoked.
3. Under **Zero Trust** > **Team & Resources** > **Users**, confirm they have no active
   session.

The log is per workspace. It does **not** show:

- personal tokens for all workspaces that survived the removal (a deployment admin sees them
  on **Connect Agent**)
- each group membership and direct grant that went with the member
- changes to your Access policy, or anything done directly in the database
- what the person read

See [The audit log](/projektor/architecture/access-control/#the-audit-log) for what it
records and how long it keeps it.

## Two accounts for one address

Projektor used to treat capitals as part of the address, so one person could end up with two
accounts, for example when an invite was typed with a capital their identity provider doesn't
use. They are never merged for you, because that could give someone access they didn't have.

List them. This needs access to the Cloudflare account; use your database name from
`wrangler.toml`:

```bash
wrangler d1 execute projektor --remote --command "
  SELECT u.email, u.id, date(u.last_sign_in_at, 'unixepoch') AS last_sign_in,
         (SELECT group_concat(w.slug || ':' || m.role, ', ')
            FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
           WHERE m.user_id = u.id) AS memberships
    FROM users u
   WHERE lower(u.email) IN (SELECT lower(email) FROM users GROUP BY lower(email) HAVING count(*) > 1)
   ORDER BY lower(u.email), u.created_at"
```

No rows means there is nothing to do. Until you tidy a pair, a sign-in uses the account spelled
exactly as the identity provider reports it, or else the lower case one, or else the older one.
An invite picks by the same rule from what you type.

For each pair:

1. Keep the account they sign in with: the one with the latest `last_sign_in`.
2. Note the other account's role, groups and direct grants, and what its tokens are used for.
3. Run `remove_member` with the other account's id in every workspace under `memberships`.
4. If the kept account needs those workspaces, invite it, typing the address exactly as the
   list shows it for that account. An owner has to do this. Then give it the groups and grants.

The emptied account stays in the list, with no memberships. Its personal tokens for all
workspaces survive; [revoke them](#revoke-a-personal-token).

## Check that your identity provider verifies email

Projektor matches people by the email address Cloudflare Access reports. It does not check
that the address was verified. If any sign-in method lets someone claim another person's
address, they become that person, and a deployment administrator's address lets them take
ownership of any workspace.

1. Go to **Zero Trust** > **Integrations** > **Identity providers** to see your sign-in
   methods, and check which ones your Projektor application accepts.
2. **One-time PIN** sends a code to the address, so it proves the person can read that
   mailbox.
3. For every other provider, confirm in that provider's own settings or documentation that it
   only releases verified addresses, and that users can't change their address to one they
   don't control. With a generic OIDC or SAML provider, also check which claim or attribute
   is configured as the email.
4. Remove any method you can't confirm.
