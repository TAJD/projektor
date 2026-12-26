import type { HonoEnv } from "@projektor/types";
import { type Context, Hono } from "hono";
import { jsonBody } from "../http/body";
import { serviceErrToResponse } from "../http/error-adapter";
import {
	type AuthUser,
	authMiddleware,
	invalidateUserCache,
	isPublicViewer,
	requireInteractiveHuman,
} from "../middleware/auth";
import { requestWorkspaceSlug, tokenConfinedToOtherWorkspace } from "../middleware/workspace";
import { isDeploymentAdmin } from "../services/types";
import { readUserDisplayName, updateUserDisplayName } from "../services/user-profile";
import {
	createUserToken,
	deleteUserToken,
	getUserWorkspaces,
	listAllUserTokens,
	listUserTokens,
	revokeAnyUserToken,
} from "../services/user-tokens";
import { getWorkspaceMembership } from "../services/workspaces";

const router = new Hono<HonoEnv>();

function isSafeRedirectPath(url: string): boolean {
	return url.startsWith("/") && !url.startsWith("//");
}

router.get("/login", (c) => {
	const requested = c.req.query("redirect_url") ?? "/";
	const redirectUrl = isSafeRedirectPath(requested) ? requested : "/";
	return c.redirect(redirectUrl, 302);
});

router.get("/me", authMiddleware, async (c) => {
	const user = c.get("user") as AuthUser;
	const workspaceSlug = requestWorkspaceSlug(c);
	const [workspaces, stored, membership] = await Promise.all([
		getUserWorkspaces({ db: c.env.DB, userId: user.id }, c.get("tokenWorkspaceId") ?? undefined),
		readUserDisplayName({ db: c.env.DB, userId: user.id }),
		workspaceSlug
			? getWorkspaceMembership(c.env.DB, user.id, workspaceSlug)
			: Promise.resolve(null),
	]);
	// Read the display name from D1 rather than the auth middleware's copy: that
	// copy is cached per isolate for five minutes, so a name saved on another
	// isolate would otherwise look unsaved or keep prompting here until it expired.
	const name = stored?.name ?? user.name;
	const nameSource = stored ? stored.nameSource : (user.nameSource ?? null);
	const needsDisplayName =
		c.get("authKind") === "human" && !isPublicViewer(user) && nameSource === "fallback";
	const currentWorkspace =
		membership && !tokenConfinedToOtherWorkspace(membership, c.get("tokenWorkspaceId"))
			? membership
			: null;
	return c.json({
		user: { id: user.id, email: user.email, name },
		workspaces,
		currentWorkspace,
		needsDisplayName,
		deploymentAdmin: isDeploymentAdmin(c.env, user.email),
	});
});

const PROFILE_HUMAN_SESSION_REQUIRED =
	"Profile display name can only be updated from a signed-in browser session, not with an API token or connected app.";

router.patch("/me", authMiddleware, async (c) => {
	const denied = requireInteractiveHuman(c, PROFILE_HUMAN_SESSION_REQUIRED);
	if (denied) return denied;
	const user = c.get("user") as AuthUser;
	try {
		const result = await updateUserDisplayName(
			{ db: c.env.DB, userId: user.id },
			await jsonBody(c)
		);
		await invalidateUserCache(user.email, c.env.KV);
		return c.json(result);
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
});

// PROJ-903: personal access tokens are minted, listed and revoked only from an interactive
// human session (Cloudflare Access JWT or the dev bypass). A bearer token or OAuth grant
// must not be able to mint a PAT: a PAT minted without workspaceId is valid in every
// workspace the user belongs to, so a token confined to workspace A could otherwise
// escape its confinement (and widen its scopes), and the new secret would land in an
// agent's context. The shared PUBLIC_READ_ONLY viewer is "human" but anonymous, so it
// is refused too. Chosen over "confine the minted token to the caller": there is no
// machine use case for minting PATs, and the narrower rule has less to get wrong.
const HUMAN_SESSION_REQUIRED =
	"Personal access tokens can only be created, listed or revoked from a signed-in browser session, not with an API token or connected app.";

router.post("/tokens", authMiddleware, async (c) => {
	const denied = requireInteractiveHuman(c, HUMAN_SESSION_REQUIRED);
	if (denied) return denied;
	const user = c.get("user") as { id: string };
	try {
		const result = await createUserToken(
			{ db: c.env.DB, userId: user.id, authKind: c.get("authKind") },
			await jsonBody(c)
		);
		return c.json(result, 201);
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
});

function tokenCtx(c: Context<HonoEnv>) {
	const user = c.get("user") as AuthUser;
	return {
		db: c.env.DB,
		userId: user.id,
		authKind: c.get("authKind"),
		deploymentAdmin: isDeploymentAdmin(c.env, user.email),
		workspaceHub: c.env.WORKSPACE_HUB,
		waitUntil: (p: Promise<unknown>) => c.executionCtx.waitUntil(p),
	};
}

async function humanOnly(c: Context<HonoEnv>, run: () => Promise<unknown>) {
	const denied = requireInteractiveHuman(c, HUMAN_SESSION_REQUIRED);
	if (denied) return denied;
	try {
		return c.json(await run());
	} catch (e) {
		return serviceErrToResponse(c, e);
	}
}

router.get("/tokens", authMiddleware, (c) => humanOnly(c, () => listUserTokens(tokenCtx(c))));

router.delete("/tokens/:id", authMiddleware, (c) =>
	humanOnly(c, () => deleteUserToken(tokenCtx(c), c.req.param("id") ?? ""))
);

router.get("/admin/tokens", authMiddleware, (c) =>
	humanOnly(c, () => listAllUserTokens(tokenCtx(c), c.req.query()))
);

router.delete("/admin/tokens/:id", authMiddleware, (c) =>
	humanOnly(c, () => revokeAnyUserToken(tokenCtx(c), c.req.param("id") ?? ""))
);

export { router as authRouter };
