# Laminar の配信

- 出し方: main へのマージで `.github/workflows/deploy-laminar.yml` が自動で `deploy.sh` を流す（画面を作り、名前と印を Laminar にし、D1 の migration を当て、Worker を出す）。手で `bash deploy/laminar/deploy.sh` を流すのは緊急時だけ（[docs/FORK.md](../../docs/FORK.md) の「出し方」）。
- 置き場所: Worker `ideaboost-scrum`（D1・KV・R2 も同じ名前。作り直しを避けて最初の名前のまま）。ホストは `laminar.junhat6.com`。workers.dev とプレビュー URL は切ってある。
- 旧ホスト `scrum.junhat6.com` は残す。画面は `laminar.junhat6.com` へ 301、`/api`・`/bot`・`/mcp` と認証の経路は両方のホストで答える（`entry.ts`）。
- 入口: Cloudflare Access のアプリ `ideaboost-scrum` が両方のホストを先に覆う。人はメンバーのポリシー（今の作業ボードと同じ `ideaboost-members`）、bot は service token（ポリシー `ideaboost-scrum-bot`）で通る。
- bot の書き込み: Access の service token（`CF-Access-Client-Id`・`CF-Access-Client-Secret`）と、アプリの `pk_` トークン（`Authorization: Bearer`）の両方を付ける。片方だけでは通らない（Access の 302、またはアプリの 401）。
- 秘密は `wrangler secret put` だけで置く: `JWT_SECRET`・`ADMIN_EMAILS`・`CF_ACCESS_TEAM_DOMAIN`・`CF_ACCESS_AUDIENCE`。
- 本番では `/bootstrap` は閉じている（`ENVIRONMENT=production`）。workspace を作り直すときだけ、`--var ENVIRONMENT:development` と一時の `BOOTSTRAP_SECRET` で出し、作ったら secret を消して出し直す。
