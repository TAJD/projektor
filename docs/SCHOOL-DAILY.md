# デイリーを今のボードから Laminar へ切り替える

オーナーが Laminar のデイリーを見てから行う。教室のマイクと管理簿の中継は別々に切り替えられる。今のボードには何もしない。

1. 教室のマイク: Zero Trust でサービストークンを新しく作り、Laminar の Access アプリのポリシー（Service Auth）に足す。その client ID を `wrangler secret put SCHOOL_MIC_CLIENT_ID --name ideaboost-scrum` で入れる（値は画面・ログに出さない）。
2. 教室の PC の agent: `IDEABOOST_ORIGIN` を `https://laminar.junhat6.com` に、Access のヘッダーを 1. のトークンに替えて再起動する。デイリーの画面の時計の横の点が「聞き取り中」になれば切り替わっている。
3. 管理簿の中継: Laminar の Access に `/relay/daily-sheet` だけを外に出す Bypass のアプリを足す。mini の `~/.config/ideaboost-daily-sheet/config.json` の `relayUrl` を `https://laminar.junhat6.com/relay/daily-sheet` にして、`launchctl kickstart -k gui/$(id -u)/com.junhat6.ideaboost-daily-sheet` で読み直す（合言葉は同じ）。それから `printf 1 | wrangler secret put DAILY_SHEET_ON --name ideaboost-scrum` で、終わった画面に「管理簿へ入れる」を出す（それまでは出さない。押しても受け取られないため）。
4. 戻し方: agent の `IDEABOOST_ORIGIN` と Access のヘッダー、中継の `relayUrl` を元に戻して再起動し、`wrangler secret delete DAILY_SHEET_ON --name ideaboost-scrum` でボタンを消す。Laminar 側の secret とポリシーは残しても動かない（マイクのトークンが来なければ `/api/daily/*` は 404、受け取りに来なければ頼みは 3 日で消える）。
