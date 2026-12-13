# Laminar（Projektor の fork）の持ち方

## 上流の追従（merge の手順）

上流 Projektor は「ソースは触らず、リリースの事前ビルド（`v*` タグの成果物）を設定だけのリポジトリからデプロイする」前提（`apps/docs/src/content/docs/contributing/releasing.md`）。この fork は学校の機能を足すためにソースを持ち、`deploy/laminar/deploy.sh` でソースからビルドして出す。そのため次の形で上流に追いつく。

1. `git fetch upstream && git switch -c sync/upstream-YYYYMMDD origin/main && git merge upstream/main`（rebase はしない。fork の履歴を保つ）。
2. 衝突は下の「上流のファイルを書き換えた所」の表の行にだけ出る想定。表の「何を」どおりに足し直す。
3. migration の番号が上流と重なっても、ファイル名が違えば両方当たる（学校のものは `NNNN_school_*.sql`）。`apps/api/src/test/migrations.ts` の import は両方残す。
4. `pnpm --filter @projektor/api test`・`pnpm --filter @projektor/web test`・`pnpm turbo type-check` が通ってから PR で main へ入れる。出すのは下の「出し方」のとおり自動。

## 出し方

- main への push（PR のマージ）ごとに `.github/workflows/deploy-laminar.yml` が `deploy/laminar/deploy.sh` を流す（画面のビルド、D1 の migration、Worker）。出した後に `/api/health` と `/api/config/brand` を見て、だめなら赤になる。
- 同時には 1 本だけ流れ、途中で止めない。待っている版は新しい方だけ残るので、途中の版は飛ぶことがあるが、最新の main は必ず出る。
- **手では出さない。** 手で出すと、後から自動で出る版と前後して古い版で上書きすることがある。手で出すのは自動が壊れたときの緊急時だけで、そのときも最新の origin/main から出し、終わったら Actions の「Deploy Laminar」を `workflow_dispatch` で流し直して揃える。
- 秘密は GitHub の environment `production`（main からだけ使える）に置く: `CLOUDFLARE_API_TOKEN`（Workers Editor・D1 Write・Account Settings Read だけのトークン。1Password Automation の `laminar-cloudflare-deploy`）、`CF_ACCESS_CLIENT_ID`・`CF_ACCESS_CLIENT_SECRET`（bot 用の Access の service token。health を見るため）。

## 名前（Laminar）

上流のソースは「Projektor」のまま。名前は設定から入れる。
- 動いている画面と API: `deploy/laminar/wrangler.jsonc` の `BRAND_NAME=Laminar`・`BRAND_MARK=L`（上流の `/api/config/brand` の仕組み）。
- 最初の表示（ビルド済みの HTML・JS・manifest・アイコン）: `deploy/laminar/brand.mjs` がデプロイ前に `apps/web/dist` を書き換える。フォント名の「Projektor Mono」は残す。L のアイコンは `deploy/laminar/brand/`。
- ホストは `laminar.junhat6.com`。旧 `scrum.junhat6.com` の画面は 301 で移し、`/api`・`/bot`・`/mcp` と認証の経路は両方で答える（`deploy/laminar/entry.ts`）。Worker・D1・KV・R2 の名前は最初の `ideaboost-scrum` のまま。
- `LICENSE` の著作権表示は上流のまま残す（MIT の条件）。

## 置き場所の決まり

- API・記録: `apps/api/src/school/`（デイリーは `apps/api/src/school/daily/`）。画面: `apps/web/src/school/`（デイリーは `apps/web/src/school/daily/`）。
- 表は上流の `packages/db/src/schema` に足さず、`apps/api/src/school/**/schema.ts` に drizzle の定義を置く。SQL は `packages/db/migrations/NNNN_school_*.sql`。
- 学校の表には外部キーを付けない（`ON DELETE` を付けると上流の FK 掃除の許可リストを書き換えることになるため）。どの読み書きも `workspace_id` で絞る。
- 学校の画面用の口（`/api/school/daily`）は MCP に出さず、自前の小さな Hono アプリ（認証・workspace の middleware 込み）にまとめ、本体からは `app.all` 1 本で渡す。上流の operation 一覧・OpenAPI・その許可リストの試験に混ぜない（それらは上流の API の REST と MCP の揃いを守るためのもの）。エージェントにも使わせる学校の口（`/bot/scrum`・`get_scrum`/`scrum_write`。形と取り込み済みの記録との照合は [SCHOOL-SCRUM.md](SCHOOL-SCRUM.md)）は operation として登録する。
- 実名・メールアドレス・呼び名・Discord の ID は git に書かず、記録（D1）にだけ入れる。試験データは作り物だけ。

## 上流のファイルを書き換えた所

| ファイル | 何を | なぜ |
|---|---|---|
| `apps/api/src/index.ts` | `seedSchoolDefaults` の import と呼び出し | workspace を作るときに学校の既定値（見送りの Status・estimate_hours・size）を入れる |
| `apps/api/src/services/workspaces.ts` | `seedSchoolDefaults` の import と呼び出し | 同上（workspace 作成の経路） |
| `apps/api/src/index.ts` | `mountSchoolDaily` の import と `mountSchoolDaily(app)` の 1 行 | デイリーの API（`/api/school/daily`）を載せる |
| `apps/api/src/index.ts` | `schoolScrumRouter` の import、`/api/school/scrum` と `/api/school/scrum/*` の middleware と `/bot/*` の rate limit・認証、route 2 行 | 学校のスクラムの記録の口（flow・baseline・history を含む） |
| `apps/api/src/mcp/catalog.ts`・`apps/api/src/routes/mcp.ts`・`apps/api/src/openapi.ts` | `schoolTools`／`schoolScrumOperations` の import と 1 行 | MCP の `get_scrum`・`scrum_write` と OpenAPI |
| `apps/api/src/routes/mcp.ts` | MCP の説明文の「Projektor」を `BRAND_NAME` に置き換える 1 行 | MCP に Laminar と名乗らせる |
| `apps/api/src/test/openapi.test.ts` | REST の表に `GET/POST /bot/scrum` と `GET /bot/scrum/flow`・`/baseline`・`/history`、`POST /bot/scrum/prs` の行 | 口の別名を表に載せる |
| `apps/web/src/islands/SprintManager.tsx` | `SchoolSprintPanel`・`SchoolSprintList`・`visibleGoal` の import、`SprintManagerContent` の `schoolTop`（SCRUM では学校のパネルを一番上に）、SCRUM の一覧を `SchoolSprintList`（終わった Sprint を畳む）で包む分岐、SCRUM では上流のベロシティと「is currently active」を出さない条件、目標を `visibleGoal` で出す | 学校の Sprint の画面。取り込みの仮の目標文（未確定）を出さないため |
| `bundle-budget.json` | `worker.js` の予算 | 学校の口の分だけ Worker が大きくなった |
| `README.md` | 先頭に Laminar の説明 | fork であることと追従の決まり |
| `apps/api/src/test/migrations.ts` | `0085_school_daily.sql` の import と配列への 1 行 | 試験の D1 に学校の表を作る |
| `apps/web/src/pages/projects/view.astro` | `SchoolOverview` の import と `<SchoolOverview client:load … />` の 1 行 | 学校のプロジェクトを開いて最初に今・予定・ひとを見せる（他のプロジェクトでは何も出さない） |
| `apps/web/src/layouts/Base.astro` | サイドバーの `Daily` の 1 行、アイコンの型に `'daily'`、マイクのアイコンの SVG | サイドバーにデイリーの入口を 1 つ足す |
| `bundle-budget.json` | 最初に読む JS・CSS の基準に `DailyScrum.js` と `daily.css` を足す | 上流の CI の容量検査は、基準に無いファイルを失敗にする。上流と合わせるときに衝突したら、上流側を取ってからこの行を足し直す |

上流に無いファイル（足しただけ）: `apps/api/src/school/**`、`apps/web/src/school/**`、`apps/web/src/pages/daily.astro`、`apps/web/src/pages/review.astro`、`packages/db/migrations/0085_school_daily.sql`、`deploy/laminar/**`、この文書。

デイリーを今のボードから切り替える手順（教室のマイク・管理簿の中継）は [SCHOOL-DAILY.md](SCHOOL-DAILY.md)。

## 学校の画面の置き場所

- レビュー用まとめ: `apps/web/src/school/review/`（画面は `/review?sprint=<番号>`、Sprint の画面の学校の欄の「レビュー用」から開く）。PBI・SP・ベロシティ・バーンダウン（`school/scrum/Burndown.tsx`）・デモゴール（PBI 本文の見出しから）・残ったタスク・反省・スライド用のコピー。反省は `apps/api/src/school/review/`（表 `school_review_notes`、`GET /api/school/review/notes?sprint=N`、`POST /api/school/review/notes {ops:[{op:"note", sprint, field, text, revision?}]}`。field は `good`・`change`・`reason:<Task の ref>`）。

## Wiki の直し（上流のファイルを書き換えた所）

日本語で使いやすくするための直し。上流と合わせるときに衝突したら、上流側を取ってから「何を」どおりに足し直す。

| ファイル | 何を | なぜ |
|---|---|---|
| `apps/api/src/services/sql.ts` | 語の判定を Unicode にし、CJK の語を前方一致で送る。`searchTerms`・`HAS_CJK` を出す | 日本語だけの検索語が捨てられ 0 件になっていた |
| `apps/api/src/services/wiki.ts` | CJK を含む検索は `wiki_pages` の LIKE で探す（`buildSearchWikiSubstringQuery`）。絞り込みを `searchWikiFilterSql` に分けた。木と一覧を `sort_order` → 題名の順にする（`wikiSiblingOrder`）。`sort_order` の書き込み | 語の途中に当たる検索、子ページの並び |
| `apps/api/src/services/wiki-frontmatter.ts`・`apps/api/src/schemas/wiki.ts`・`packages/db/src/schema/wiki.ts` | frontmatter の `order`（整数）と列 `sort_order` | 子ページの並び |
| `apps/api/src/services/wiki-links.ts` | 題名で見つからない `[[x]]` をスラッグで解決する | 日本語の題名のページをスラッグで書ける |
| `apps/api/src/operations/wiki.ts` | 作成の説明に `order` を足す | 同上（エージェントに知らせる） |
| `apps/web/src/utils/markdown.ts` | 画面でも `[[slug]]` を解決する | 同上 |
| `apps/web/src/islands/WikiPage.tsx` | スラッグ欄が空で題名からも作れないときは、スラッグを送らずサーバーに任せる | 日本語の題名で作成できなかった |
| `apps/api/src/test/migrations.ts`・`apps/api/src/test/wiki-frontmatter.test.ts` | `0086_laminar_wiki_sort_order.sql` の import と、meta の `sortOrder` | 試験を合わせる |

足しただけ: `packages/db/migrations/0086_laminar_wiki_sort_order.sql`、`apps/api/src/test/laminar-wiki.test.ts`。

## 画面の文の日本語（上流のファイルを書き換えた所）

上流に i18n の仕組みは無い。画面の「文」（説明・空の画面・エラー・確認・入力の補助）だけを日本語にし、「名前」（画面・指標・状態の名前、表の見出し、短いボタン）は英語のまま残す。言語の切り替えは無い。

- 辞書は `apps/web/src/laminar/ja.ts` の 1 か所。鍵は上流の英語の文そのもので、上流のファイルでは文を書き換えず、表示する所で `ja()` に通すだけにする。
- 上流が英語の文を変えると、その文は英語のまま出る（壊れない）。`apps/web/src/laminar/ja.test.ts` が、辞書の鍵が上流のソースから消えたことを知らせる。上流と合わせるときに衝突したら、上流側を取ってから下の表の `ja()` を足し直す。

| ファイル | 何を |
|---|---|
| `apps/web/src/islands/MetricHelp.tsx` | `ja` の import、i の説明（定義と式）と見出しの下の文を `ja()` に通す |
| `apps/web/src/islands/GlossaryHelp.tsx` | `ja` の import、ナビとタブの i の説明を `ja()` に通す |
| `apps/web/src/islands/MetricsDashboard.tsx` | `ja` の import、4 枚の数の上の文と、畳んだ欄の説明を `ja()` に通す |

足しただけ: `apps/web/src/laminar/ja.ts`・`apps/web/src/laminar/ja.test.ts`。

## 上流の workflow を fork で止めている所

上流のリリース・配布・文書サイトの workflow は、fork では要らず、動くと失敗する（上流の環境や権限を前提にしている）。消さずに、job に `if: github.repository == 'TAJD/projektor'` を付けて動かなくしている。上流と合わせるときに衝突したら、上流側を取ってからこの条件を足し直す。

| ファイル | 止めている job |
|---|---|
| `.github/workflows/docs.yml` | `build`（`deploy` は `needs` で一緒に止まる） |
| `.github/workflows/release-prepare.yml` | `prepare` |
| `.github/workflows/release-tag.yml` | `tag`（元の条件に足した） |
| `.github/workflows/release.yml` | `ci`（`release` は `needs` で一緒に止まる） |

`ci.yml` は PR の検査としてそのまま使う。fork だけの workflow は `.github/workflows/deploy-laminar.yml`（足しただけ）。

## 上流の表に付けた trigger
`apps/api/src/school/scrum/events.ts` は、上流の `issues` と `custom_field_values` に AFTER trigger（`school_ev_*`）を付ける。書くのは `school_events` だけで、上流の表の値は変えない。SCRUM プロジェクトの issue だけが対象。上流の migration が `issues` を作り直して trigger が消えても、次の要求で付け直す（`CREATE TRIGGER IF NOT EXISTS`）。
