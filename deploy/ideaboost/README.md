# ideaboost-scrum の配信

- 出し方: リポジトリの直下で `bash deploy/ideaboost/deploy.sh`（画面を作り、D1 の migration を当て、Worker を出す）。
- 置き場所: Worker `ideaboost-scrum`、ホスト `scrum.junhat6.com` だけ。workers.dev とプレビュー URL は切ってある。
- 入口: Cloudflare Access のアプリ `ideaboost-scrum` が先にホストを覆う。人はメンバーのポリシー（今の作業ボードと同じ `ideaboost-members`）、bot は service token（ポリシー `ideaboost-scrum-bot`）で通る。
- bot の書き込み: Access の service token（`CF-Access-Client-Id`・`CF-Access-Client-Secret`）と、アプリの `pk_` トークン（`Authorization: Bearer`）の両方を付ける。片方だけでは通らない（Access の 302、またはアプリの 401）。
- 秘密は `wrangler secret put` だけで置く: `JWT_SECRET`・`ADMIN_EMAILS`・`CF_ACCESS_TEAM_DOMAIN`・`CF_ACCESS_AUDIENCE`。
- 本番では `/bootstrap` は閉じている（`ENVIRONMENT=production`）。workspace を作り直すときだけ、`--var ENVIRONMENT:development` と一時の `BOOTSTRAP_SECRET` で出し、作ったら secret を消して出し直す。
