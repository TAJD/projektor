# 学校のスクラムの記録（/bot/scrum・MCP get_scrum / scrum_write）

ideaboost-whiteboard の `/bot/scrum` と同じ形の口。`POST /bot/scrum`（= `/api/school/scrum`、MCP `scrum_write`）で `{requestId, ops[], read?}` を全部書くか何も書かないかで書き、`GET`（MCP `get_scrum`）で Sprint・PBI・Task と Sprint ごとのまとめを読む。実装は `apps/api/src/school/scrum/`。

## 取り込み済みの記録との照合（二重にしない）
- ref は custom field `ideaboost_ref`、担当の GitHub login は `github_assignees`（カンマ区切り）に置く。取り込み（ideaboost-whiteboard `scripts/scrum-import-laminar.mjs`）と同じ置き場所なので、取り込み済みの ref を書くとその issue を直し、新しく作らない。
- Sprint は `school_sprints` の番号、無ければプロジェクト SCRUM の「Sprint <番号>」という名前で探す。名前で見つけた Sprint は、書いたときに番号の行を足す。
- 移行（取り込み済みの issue を別の表へ写す）はしない。取り込みの照合キーと口の照合キーを同じ 1 つにしたため。

## 値の消し方・Status・担当
- `points`・`estimate`・`size`・`genre` に `null`、`assignees` に `[]` を送ると消える。Projektor は null の custom field を読み飛ばすので、口が値の行を消し、issue の revision を進める。
- 壁打ち中は Status `discussing`（区分は todo）として、着手可能（`todo`）と分けて持つ。見送りは `dropped`（区分は cancelled）。
- `school_people`（login → Laminar の利用者）に行があるときだけ、Laminar の担当も login から付ける。中身は D1 にだけ入れ、コードと git には書かない。空なら Laminar の担当には触らない。
- 入れ方：`{op:"person", login, email}` か `{op:"person", login, userId}`（まとめて送れる。同じ login は置き換え、`{op:"unperson", login}` で消す）。メールは D1 の `school_people_emails` にだけ置き、`GET /bot/scrum` の `people` は `{login, linked}` だけを返す（結果・エラーにもメールを出さない）。
- まだ Laminar に居ないメールは待たせておき、その人が初めてログインしてワークスペースに入った後、次の `/bot/scrum` の読み書きか Sprint の画面の読み込みで結ばれる（ログインの処理そのものには手を入れていない）。
- 結ばれたとき（と person / unperson を送ったとき）は、取り込み済みを含むプロジェクトの全 issue で `github_assignees` から Laminar の担当を付け直す（結ばれた login が 1 人も居ない issue はそのまま）。

## 決まり
- 同じ requestId と同じ本文は `alreadyProcessed`、別の本文は `request_id_reused`。`revision` が古ければ `conflict`。途中で基盤の失敗が起きたら `result_unknown`（自動で送り直さず、読み直して判断する）。
- ワークスペースごとに 1 本ずつ書く（30 秒で外れるロック、重なれば `busy`）。
- revision は issue の `updated_at`（秒）なので、同じ秒の 2 回目の変更は競合として見えない。

## 重み（貢献の割合）
- PBI の op に `weights: [{login, share}]`。6 人まで・login は重ならない・share の合計は 100（±0.01）。`null` か `[]` で消す。
- 今の値は `school_weights.weights`、最初に付けた値は `school_weights.first`（上書きしない）。
- Sprint の最初の値は `baseline {sprint}` で写す（PBI の SP と重み、Task の見積）。**写しは置き換えない**（今のボードの `replace` は受けない）。後から「全員同じ」に直しても、写しと `first` は残る。
- `baseline` が送られていなくても、開始日の次の日以降の最初の書き込みの前に、その時点の値で写す（開始日＝計画の日は待つ）。
- 運用：Sprint の初日（計画が終わった後）に bot が `{"op":"baseline","sprint":<番号>}` を送る。
  送り忘れても 2 日目の最初の書き込みで自動で写る。写しは `GET /bot/scrum/baseline?sprint=<番号>` で確かめる。
  写しに重みが無い PBI は、画面では最初に付けた重み（`first`）を開始の値として出す。

## 時間で数えるバーンダウン（`GET /bot/scrum/flow?sprint=<番号>`、MCP `get_scrum_flow`）
- 日ごとの値は、変更の記録 `school_events` を再生して出す（`apps/api/src/school/scrum/events.ts`）。SCRUM プロジェクトの issue と見積・SP に SQLite の trigger を付け、Status 区分・Sprint・親・種類・見積・SP が変わるたびに 1 行残す。UI・MCP・/bot/scrum・取り込みのどこから書いても残る。
  - Projektor の `activity` を使わない理由：作った時の値が無く、消した値も残らず、前の値も無いので、Sprint への出入りや途中で足した Task が「最初からあった」と区別できない。
  - trigger より前からある issue は、作った時刻に今の値で 1 組（`source = 'seed'`）。閉じたものは閉じた時刻（done_at）まで開いていた扱い。
- 今のボードの履歴は `event` op で入れる（`source = 'board'`）。形は今のボードの `GET /bot/scrum/history` の 1 件に、item の代わりに `ref`（ideaboost_ref）を付けたもの：`{op:"event", seq, at(ミリ秒), actor?, ref, sprint?, field, old?, new?}`。
  - 使うのは create・delete・pbi・sprint・estimate・points・status・state・reason。ほかの field（title など）と、Laminar に無い ref の event は読み飛ばす（`changed: []`）。
  - 同じ `seq` は 1 回だけ残る（送り直しても増えない）。`pbi` は親の ref（文字列）で送る。今のボードの id（数）だけのときは、今の親を使う。
  - 再生では、ボードの「完了」か completed で閉じたものを済み、「見送り」か not_planned で閉じたものを見送りとする（今のボードの itemComplete / itemDropped と同じ）。
- `GET /bot/scrum/history?since=<seq>&limit=` で記録を読む（MCP `get_scrum_history`）。
- 返すもの：
  - `days`：学校日（`school_days`、無い日は平日を学校日）ごとに、その日の終わり（今日は今）の `total`（見送りを除く見積）・`done`・`remaining`・`deferred`（見送りの見積）・`unestimated`・`openUnestimated`・`tasks`・`points`・`added`・`removed`。まだ来ていない日・記録の前の日は `null`（0 にしない）。
  - `points`：今のボードの `/bot/scrum/flow` と同じ形（開始から各暦日の終わりと今、`at` はミリ秒、`totalHours`・`remainingHours`・`deferredHours`・`openUnestimated` ほか）。照合用。
  - `now`：今の値。`velocity`：Sprint ごとの完了 PBI の SP（見送りは数えない、Projektor の速度と同じ数え方）と、終わった直近 3 Sprint の平均。`pbis`：重みの今と開始の値。
- 学校日の暦は `days {days:[{date, school, event?}]}` op で入れる。デイリーと同じ表 `school_days`。
- Sprint の日：開始日（計画の日。前の Sprint のレビューの日と同じ）を 0 日目とし、その次の学校日からレビューの日までを 1〜n 日目とする（学校の Sprint は 6 日）。0 日目の値が理想線の起点になる。デイリーの「N 日目」（`apps/api/src/school/daily/calendar.ts` の `sprintDay`）もこれに合わせ、開始日を 0 日目と数える。
- バーンダウンの図は使い回せる部品 `apps/web/src/school/scrum/Burndown.tsx`（`<Burndown days={flow.days} />`、範囲・済み・薄い理想線）。レビュー用まとめなど他の画面もこれを使う。
- 画面の絞り込み（ジャンル・人）は `apps/web/src/school/scrum/filters.tsx`。URL の `?genre=`・`?who=` に持ち、Sprint の画面とプロジェクトの画面で続く。人の名前はデイリーのメンバーの呼び名（D1、flow の `names`）、無ければ login。
- プロジェクトの Overview（SCRUM だけ）の上に `apps/web/src/school/scrum/SchoolOverview.tsx`：今（今のボードの決め方。残りが理想線より全体の 10% 以内なら順調・25% 以内なら注意・それより上は遅れ、ここまでの速さで終わるかを 1 文）・予定（今の Sprint の開始から 2/8 まで。plan のレーン「スプリント」に Sprint の期間）・ひと（Task の時間は担当で等分、担当が無ければ PBI の担当）。タブは URL の `?school=`。

## 予定（plan）
- `plan {ref, lane, title, date}`（節目）か `plan {ref, lane, title, start, end}`（帯）。同じ ref は上書き。`unplan {ref}` で消す。lane は スプリント・ハッカソン・アプリ・発信・その他。200 件まで。
- `GET /bot/scrum` の `plan` に `{ref, kind, lane, title, start, end, updatedAt}` で返す（今のボードと同じ形）。

## まとめ（summary）
- Sprint ごとのまとめに、今のボードと同じく `deferredHours`・`deferred`（見送りの見積と件数）と `openUnestimated`（見積なしで終わっていない Task、見送りを含む）を足した。

## PR の跡
- `pr {repo, number, state, title?, refs:[ref]}`：GitHub の PR（open・merged・closed）と、それが何の PBI・Task のためかを ref で残す（表 `school_prs`・`school_pr_links`）。同じ repo と number は 1 つの PR で、送り直すと状態を直し、つながりを置き換える。Laminar に無い ref は読み飛ばす。
- 入れ方は webhook でなく bot の op にした。webhook は GitHub 側に新しい秘密（webhook secret）を人が作って入れる必要があり、bot はもう /bot/scrum の鍵を持っているため。
- `GET /bot/scrum` の PBI・Task に `prs: [{repo, number, state}]`（ある時だけ）。flow の `pbis[].prs` は PBI とその Task の PR を 1 つずつ数えた `{open, merged, closed}`。画面は PBI の行に件数と状態だけを出す。
- 人が書かなくても入るように、Worker の Cron（`17 * * * *`、1 時間に 1 回。`deploy/laminar/entry.ts`・`apps/api/src/school/scrum/pr-sync.ts`）が GitHub の REST API を鍵なしで読む。対象は表 `school_pr_repos`（最初の 1 回に 5 つを入れる。行を足し引きすれば変わる）。1 回の読みで、更新の新しい順に 100 件を見る（初回だけ 300 件）。鍵なしは 1 時間 60 回までで、304 も数えられるため、ETag は付けるが回数は 1 時間 1 回に決めた。非公開のリポジトリは 404 になり、`status = 'unreadable'` として残す。GitHub に断られたときは `limited <コード> left=<残り回数>` として残し、読めたページは使う。bot の PR は取り込まない。
- 結び先の推定は、今のボード（ideaboost-whiteboard `web/work-guess.js`、ADR 029）と同じ強い順で決める。1. bot が `pr` op で書いた結び先（「無し」も含む。`school_pr_meta.by_bot`）。2. 本文・ブランチ名の idea-boost の番号が、ref `github:<n>` の PBI・Task を指す。3. 本文が指す idea-boost の PR の結び先（1 段だけ）。4. 作者が今の Sprint で作業中の PBI がちょうど 1 つ（開いている PR か、Sprint の間に開いた・閉じた PR だけ）。ボードの 5（AI の推定）とコミットの番号は移していない。推定は保存せず、毎回決め直す（表 `school_pr_guesses`）。
- 鍵なしでは読めないリポジトリ（Workers の共有の出口で断られる公開リポジトリ・非公開のもの）は、mini が押し込む：`POST /bot/scrum/prs {repos:[{repo, prs}]}`（`prs` は GitHub の `GET /repos/{repo}/pulls` の形そのまま、1 リポジトリ 500 件まで）。Cron の読みと同じ表へ入れ（同じ repo と number は上書き）、同じ推定で結ぶ。本文は番号を拾うだけで残さない。返り値はリポジトリごとの PR の件数・結ばれた件数・結ばれなかった件数。押し込んだリポジトリは `status = 'pushed <日付>'` になり、Cron が断られてもその表示は変えない。mini 側は ideaboost-whiteboard の `scripts/laminar-prs.mjs`（`npm run scrum:sync-laminar` の最後に流れる）。
- 他のリポジトリの `#n` は、そのリポジトリの番号として扱い、idea-boost の番号とは見なさない（idea-boost への URL は見る）。6 桁以上は色の指定と重なるので数えない。
- flow の `loose`：どれにも結ばれていない PR を作者ごとに出す（開いているものと、Sprint の間に開いた・閉じたもの）。ひとの画面で、作者の下に「どれにも結ばれていない」と並べる。flow の `pbis[].tasks` が 0 で PR も無い PBI には、PR の欄に赤い点を 1 つ出す（跡なし。`apps/web/src/school/scrum/trail.tsx`）。
