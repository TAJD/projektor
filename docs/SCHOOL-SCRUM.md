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

## 決まり
- 同じ requestId と同じ本文は `alreadyProcessed`、別の本文は `request_id_reused`。`revision` が古ければ `conflict`。途中で基盤の失敗が起きたら `result_unknown`（自動で送り直さず、読み直して判断する）。
- ワークスペースごとに 1 本ずつ書く（30 秒で外れるロック、重なれば `busy`）。
- revision は issue の `updated_at`（秒）なので、同じ秒の 2 回目の変更は競合として見えない。
