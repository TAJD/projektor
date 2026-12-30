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
import {
	addAdministrator,
	getDeploymentOverview,
	listDeploymentActivity,
	removeAdministrator,
	takeOwnership,
} from "../services/deployment";
import { isDeploymentAdmin, needsFirstAdministrator } from "../services/deployment-admins";
import { readUserDisplayName, updateUserDisplayName } from "../services/user-profile";
import {
	createUserToken,
	deleteUserToken,
	getUserWorkspaces,
	listAllUserTokens,
	listUserTokens,
	revokeAnyUserToken,
} from "../services/user-tokens";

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
	const [workspaces, stored] = await Promise.all([
		getUserWorkspaces({ db: c.env.DB, userId: user.id }, c.get("tokenWorkspaceId") ?? undefined),
		readUserDisplayName({ db: c.env.DB, userId: user.id }),
	]);
	// Read the display name from D1 rather than the auth middleware's copy: that
	// copy is cached per isolate for five minutes, so a name saved on another
	// isolate would otherwise look unsaved or keep prompting here until it expired.
	const name = stored?.name ?? user.name;
	const nameSource = stored ? stored.nameSource : (user.nameSource ?? null);
	const needsDisplayName =
		c.get("authKind") === "human" && !isPublicViewer(user) && nameSource === "fallback";
	const deploymentAdmin = await isDeploymentAdmin(c.env, user.email);
	// Only someone with nowhere to go needs to hear that nobody can set the instance up.
	const needsAdministrator =
		workspaces.length === 0 &&
		c.get("authKind") === "human" &&
		!isPublicViewer(user) &&
		(await needsFirstAdministrator(c.env));
	return c.json({
		user: { id: user.id, email: user.email, name },
		workspaces,
		needsDisplayName,
		deploymentAdmin,
		needsAdministrator,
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
		isDeploymentAdmin: () => isDeploymentAdmin(c.env, user.email),
		workspaceHub: c.env.WORKSPACE_HUB,
		waitUntil: (p: Promise<unknown>) => c.executionCtx.waitUntil(p),
	};
}

async function humanOnly(
	c: Context<HonoEnv>,
	run: () => Promise<unknown>,
	refusal = HUMAN_SESSION_REQUIRED
) {
	const denied = requireInteractiveHuman(c, refusal);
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

const DEPLOYMENT_SESSION_REQUIRED =
	"The deployment can only be managed from a signed-in browser session, not with an API token or connected app.";

function deploymentCtx(c: Context<HonoEnv>) {
	const user = c.get("user") as AuthUser;
	return { db: c.env.DB, env: c.env, userId: user.id, email: user.email };
}

// The session cookie can travel with another site's form post, which needs no preflight.
function fromAnotherSite(c: Context<HonoEnv>): boolean {
	const origin = c.req.header("Origin");
	const allowed = (c.env.CORS_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim());
	if (origin && allowed.includes(origin)) return false;
	const site = c.req.header("Sec-Fetch-Site");
	if (site) return site !== "same-origin" && site !== "none";
	return !!origin && origin !== new URL(c.req.url).origin;
}

function deployment(c: Context<HonoEnv>, run: () => Promise<unknown>) {
	if (c.req.method !== "GET" && fromAnotherSite(c)) {
		return c.json({ error: "Requests from other sites are refused." }, 403);
	}
	return humanOnly(c, run, DEPLOYMENT_SESSION_REQUIRED);
}

router.get("/admin/deployment", authMiddleware, (c) =>
	deployment(c, () => getDeploymentOverview(deploymentCtx(c)))
);

router.get("/admin/deployment/activity", authMiddleware, (c) =>
	deployment(c, () => listDeploymentActivity(deploymentCtx(c), c.req.query("before")))
);

router.post("/admin/administrators", authMiddleware, (c) =>
	deployment(c, async () => addAdministrator(deploymentCtx(c), await jsonBody(c)))
);

router.delete("/admin/administrators/:email", authMiddleware, (c) =>
	deployment(c, () => removeAdministrator(deploymentCtx(c), c.req.param("email") ?? ""))
);

router.post("/admin/workspaces/:id/ownership", authMiddleware, (c) =>
	deployment(c, () => takeOwnership(deploymentCtx(c), c.req.param("id") ?? ""))
);

export { router as authRouter };
