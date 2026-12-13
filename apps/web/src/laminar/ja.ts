// Laminar: 画面の「文」の日本語の辞書（1 か所に集める）。
// 鍵は上流の英語の文そのもの。上流のファイルでは文を書き換えず、表示する所で ja() に通すだけにする。
// 上流が英語の文を変えたら辞書に当たらず英語のまま出る（壊れない）。ja.test.ts が当たらない文を見つける。
// 「名前」（画面・指標・状態の名前、表の見出し、短いボタン）は訳さない。文の中でも名前は英語のまま書く。
// 何を書き換えたかは docs/FORK.md の「画面の文の日本語」。

const JA: Record<string, string> = {
	// ── Metrics の i の説明（apps/web/src/islands/metric-definitions.ts） ──
	"How long an issue waits from becoming ready to work through to done.":
		"Issue が ready になってから done になるまでの時間。",
	"Lead time = done − ready, for issues completed in the window.":
		"Lead time = done − ready（期間内に完了した Issue）。",
	"How long active work on an issue takes, once someone starts it.":
		"誰かが着手してから、Issue の作業にかかる時間。",
	"Cycle time = done − claimed, for issues completed in the window.":
		"Cycle time = done − claimed（期間内に完了した Issue）。",
	"How many issues are actively in progress at once, across the window.":
		"期間中、同時に進行中の Issue の数。",
	"Count of issues in the in_progress status, sampled daily.":
		"in_progress の Issue の数（毎日数える）。",
	"How many issues the factory finishes per bucket.": "区間ごとに完了した Issue の数。",
	"Count of issues reaching done per bucket (day or week).":
		"区間（日または週）ごとに done になった Issue の数。",
	"What fraction of completed work each bucket was bug fixes, not new work.":
		"区間ごとの完了した作業のうち、新しい作業でなくバグ修正の割合。",
	"Bug share = bug-typed issues completed ÷ all issues completed, per bucket; buckets with no completions are gapped, not zero.":
		"Bug share = 完了した bug の Issue ÷ 完了した全 Issue（区間ごと）。完了が無い区間は 0 でなく空ける。",
	"How long an issue sits in review before a human signs off.":
		"Issue が review に入ってから、人が承認するまでの時間。",
	"Review latency = done − first entered review, for issues completed in the window.":
		"Review latency = done − 最初に review に入った時刻（期間内に完了した Issue）。",
	"How many review decisions a completed issue needed.":
		"完了した Issue に review の判断が何回要ったか。",
	"Times sent back out of review, plus one for the sign-off if it went through review, per completed issue.":
		"完了した Issue ごとの、review から差し戻された回数（review を通ったなら承認の 1 回を足す）。",
	"What share of a completed issue's cycle time an agent held the work unattended.":
		"完了した Issue の Cycle time のうち、エージェントが人の手なしで作業を持っていた割合。",
	"Autonomy ratio = lease-held time ÷ total cycle time, per completed issue that held an agent lease.":
		"Autonomy ratio = lease を持っていた時間 ÷ Cycle time 全体（エージェントの lease があった完了 Issue ごと）。",
	"How many issues sit in each status category over time — a widening band shows where work is backing up.":
		"状態の区分ごとの Issue の数の推移。帯が広がる所で作業が詰まっている。",
	"Stacked counts of issues in backlog/todo, in progress, in review, and done, sampled per bucket.":
		"backlog/todo・in progress・in review・done の Issue の数を、区間ごとに積み上げたもの。",
	"How long an issue spends being actively worked, before review.":
		"review の前に、Issue が実際に作業されていた時間。",
	"Time in progress = entered review (or done, if review was skipped) − claimed, for issues completed in the window.":
		"Time in progress = review に入った時刻（review を飛ばしたなら done）− claimed（期間内に完了した Issue）。",
	"Whether the backlog is growing or shrinking, bucket by bucket.":
		"区間ごとに、Backlog が増えているか減っているか。",
	"Net = issues created − issues completed, per bucket; a positive net means the backlog is growing.":
		"Net = 作られた Issue − 完了した Issue（区間ごと）。正なら Backlog が増えている。",
	"What share of an issue's total time from ready to done was actual agent work, versus waiting.":
		"Issue の ready から done までの時間のうち、待ちでなく実際にエージェントが作業した割合。",
	"Flow efficiency = lease-held time ÷ lead time (ready → done), for leased issues completed in the window.":
		"Flow efficiency = lease を持っていた時間 ÷ Lead time（ready → done）。期間内に完了した lease のある Issue。",
	"How long issues that are still open have already been in progress or review — stuck work shows up here before it finishes.":
		"まだ開いている Issue が、進行中か review にどれだけ留まっているか。詰まった作業は終わる前にここに出る。",
	"Age since claim for every currently open in_progress/in_review issue, plotted against this window's cycle-time p50/p90.":
		"開いている in_progress/in_review の各 Issue の claim からの経過時間を、この期間の Cycle time の p50/p90 と並べたもの。",
	"How often an agent died mid-work and its claim on an issue had to be reclaimed.":
		"エージェントが作業の途中で止まり、Issue の claim を取り戻すことになった回数。",
	"Count of issue leases reclaimed because the holding agent stopped heartbeating, in the window.":
		"持っていたエージェントの heartbeat が止まって取り戻された Issue の lease の数（期間内）。",
	"How often an agent went silent while holding file claims, instead of finishing or releasing them.":
		"エージェントがファイルの claim を持ったまま、終えも手放しもせず黙った回数。",
	"Count of agent sessions, in the window, whose claims were reclaimed after they stopped heartbeating or are still held by the stale session.":
		"期間内に、heartbeat が止まって claim を取り戻されたか、止まった session がまだ claim を持っているエージェントの session の数。",
	"How often review sent work back for rework instead of approving it.":
		"review が承認せず、作業を差し戻した回数。",
	"Count of issues moved from in review back to in progress, in the window.":
		"in review から in progress に戻された Issue の数（期間内）。",
	"How often a claim was denied because the project's agent WIP cap was already full.":
		"プロジェクトのエージェントの WIP 上限が埋まっていて、claim が断られた回数。",
	"Count of claim_issue calls rejected for exceeding the project's agent WIP limit, in the window.":
		"プロジェクトのエージェントの WIP 上限を超えて断られた claim_issue の数（期間内）。",
	"Which parts of the codebase are seeing the most work, by file claims.":
		"ファイルの claim から見た、作業の多いコードの場所。",
	"Directories/paths sized by distinct issues that claimed files there, from file-claim history in the window.":
		"ディレクトリ・パスの大きさは、期間内のファイルの claim の履歴で、そこのファイルを claim した Issue の数。",
	"Which parts of the codebase cause agents to collide over file claims, blocking parallelism.":
		"エージェントがファイルの claim でぶつかり、並行作業を止めているコードの場所。",
	"Directories/paths sized by distinct issues whose claim_files attempt was rejected or overridden there, in the window.":
		"ディレクトリ・パスの大きさは、期間内にそこで claim_files が断られたか上書きされた Issue の数。",

	// ── Metrics の見出しの下の文（MetricsDashboard.tsx・charts/CodeHeatmap.tsx） ──
	"Bugs as a share of completed throughput — a rising trend is a quality signal, not just a volume one":
		"完了した Throughput のうちバグの割合。上がり続けるのは量でなく品質の兆し",
	"Age since claim for every currently open issue, against this window's cycle-time p50/p90 — stuck items show up before they finish and skew the percentiles":
		"開いている各 Issue の claim からの経過時間を、この期間の Cycle time の p50/p90 と比べる。詰まった Issue は終わって百分位を歪める前にここに出る",
	"Issue counts per status category over time — a widening band is where the factory is choking":
		"状態の区分ごとの Issue の数の推移。帯が広がる所で詰まっている",
	"Review latency has its own breakdown under Efficiency & collaboration, below":
		"Review latency の内訳は下の Efficiency & collaboration にある",
	"Issues created vs completed per bucket, with the net — is the backlog growing or burning?":
		"区間ごとの作られた Issue と完了した Issue、その差。Backlog は増えているか減っているか",
	"Lease-held time ÷ lead time — how much of the wait, not just the work, was agent-driven":
		"lease を持っていた時間 ÷ Lead time。作業だけでなく待ちも含め、エージェントが動かした割合",
	"Directories sized by distinct issues whose claim was rejected or overridden there — click a row to drill in":
		"そこで claim が断られたか上書きされた Issue の数でディレクトリの大きさを決める。行を押すと中を見る",
	"Directories sized by distinct issues claiming files there — click a row to drill in":
		"そこのファイルを claim した Issue の数でディレクトリの大きさを決める。行を押すと中を見る",
	"How much work agents finished on their own, and how long reviews took.":
		"エージェントが自分で終えた作業の量と、review にかかった時間。",
	"Warning signs in how agents claim, hold and hand back work.":
		"エージェントが作業を claim し、持ち、返すやり方に出る警告。",
	"Which parts of the codebase agents are working in.": "エージェントが作業しているコードの場所。",

	// ── ナビとタブの i の説明（apps/web/src/islands/glossary-definitions.ts） ──
	"A fixed time window (often 1-2 weeks) used to plan and track a batch of issues together.":
		"Issue をまとめて計画し追うための決まった期間（多くは 1〜2 週間）。",
	"A large body of work broken down into several smaller, related issues.":
		"関連する小さな Issue に分けた大きな作業。",
	"Teams of members that share the same project access permissions.":
		"同じプロジェクトの権限を持つメンバーのまとまり。",
	"API keys that let external tools or AI agents act on your behalf.":
		"外部のツールや AI エージェントがあなたの代わりに動くための API キー。",
};

/** 上流の英語の文を日本語にする。辞書に無ければ英語のまま返す。 */
export function ja(en: string): string;
export function ja(en: string | undefined): string | undefined;
export function ja(en: string | undefined): string | undefined {
	if (en === undefined) return undefined;
	return JA[en] ?? en;
}

/** 試験用: 辞書の鍵（上流の英語の文）の一覧。 */
export const JA_KEYS: readonly string[] = Object.keys(JA);
