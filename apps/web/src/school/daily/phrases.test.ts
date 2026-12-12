// Ported from ideaboost-whiteboard tests/daily-scrum.test.ts (the speech rules). Names are made up.
import assert from "node:assert/strict";
import { test } from "vitest";
import { isLaterLine, laterItems, routeSegments, voiceCue } from "./phrases.js";
import { afterSpoken } from "./spoken.js";

test("あとで話す: 今日やること・困りごとの「あとで共有・相談したい」行だけを拾い、名前の出た人を添える。欠席は除く", () => {
	const members = [
		{ login: "a", names: ["じゅん"] },
		{ login: "b", names: ["そら", "sora0918"] },
		{ login: "c", names: ["みみ"] },
	];
	const items = laterItems(members, {
		a: {
			yesterday: "あとで共有したいと言っていた件を共有した",
			today: "LP の文言を直す（あとで そら と相談したい）\nあとで実装する\n#12 のレビュー",
			blockers: "デザインの方向をみんなに聞きたい",
			absent: false,
		},
		b: { today: "・デイリーの後で共有します", absent: false },
		c: { today: "あとで相談したい", absent: true },
	});
	assert.deepEqual(items, [
		{
			login: "a",
			field: "today",
			text: "LP の文言を直す（あとで そら と相談したい）",
			with: ["b"],
		},
		{
			login: "a",
			field: "blockers",
			text: "デザインの方向をみんなに聞きたい",
			with: [],
		},
		{ login: "b", field: "today", text: "デイリーの後で共有します", with: [] },
	]);
});

test("あとで話す: 「あとで」と言わない頼み方（実際の発表の言い方）も拾い、ただの作業の行は拾わない", () => {
	for (const line of [
		"12 時 40 分のリリースの確認（みんなにレビューしてほしい）",
		"週報のメールの件をボブと話しておいてほしい",
		"LP の文言を見てほしい",
	])
		assert.equal(isLaterLine(line), true, line);
	for (const line of ["あとで実装する", "共有ドキュメントを作る", "動画を見て構成を考える"])
		assert.equal(isLaterLine(line), false, line);
});

test("音声の前置きで欄を分け、前置きの無い続きは直前の欄へ、どれでもなければ振り分けない", async () => {
	assert.deepEqual(
		routeSegments(
			"昨日やったことはログインを直しました。今日やることは資料を作ります、困っていることは特にないです"
		),
		[
			{ field: "yesterday", text: "ログインを直しました。" },
			{ field: "today", text: "資料を作ります" },
			{ field: "blockers", text: "特にないです" },
		]
	);
	assert.deepEqual(routeSegments("終わっていることはレビューです"), [
		{ field: "yesterday", text: "レビューです" },
	]);
	assert.deepEqual(routeSegments("あと図も", "today"), [{ field: "today", text: "あと図も" }]);
	assert.deepEqual(routeSegments("よろしくお願いします"), [
		{ field: null, text: "よろしくお願いします" },
	]);
});

test("番を替えた時点での区切りの切り分けは、確定で句読点や空白が入っても同じ位置で分ける", async () => {
	const { spokenLength, afterSpoken } = await import("./spoken.js");
	const before = "今日やることは発表資料です";
	const n = spokenLength(before);
	assert.equal(afterSpoken("今日やることは発表資料です 昨日は企画書", n), "昨日は企画書");
	assert.equal(
		afterSpoken("今日やることは、発表資料です。昨日は企画書を直しました。", n),
		"昨日は企画書を直しました。"
	);
	// 確定が前の分より短い（言い直された）ときは、続きを作らない。
	assert.equal(afterSpoken("今日は発表", n), "");
	assert.equal(afterSpoken("、はい", 0), "はい");
});

test("声の切り替え: 文が決まった型で始まったときだけ、移る先と前後の言葉を返す（確定前は意味が変わりうる弱い型を待つ）", async () => {
	// 2026-12-10・12-11。呼び名は作り物。名前が文の途中に出てくるだけでは移らない（誤って移らないことを優先する）。
	const m = [
		{ login: "alice", names: ["ありす", "アリス"] },
		{ login: "bob", names: ["ボブ", "ぼぶ太"] },
		{ login: "ryu", names: ["りゅうた"] },
	];
	const pick = (c: ReturnType<typeof voiceCue>) =>
		c && {
			to: c.advance ? "(next)" : c.login,
			weak: c.weak,
			before: c.before,
			rest: c.rest,
		};
	type Want = null | { to: string; weak: boolean; before: string; rest: string };
	const cue = (to: string, rest = "", before = "", weak = false): Want => ({
		to,
		weak,
		before,
		rest,
	});
	const cases: [string, boolean, Want][] = [
		// 強い型（自己紹介）。
		["アリスが話します。昨日は API を作りました", true, cue("alice", "昨日は API を作りました")],
		["はい、ぼぶです。", true, cue("bob")],
		["ボブです、昨日は発表の準備", true, cue("bob", "昨日は発表の準備")],
		[
			"ありがとうございました。次はボブさんが話します",
			true,
			cue("bob", "", "ありがとうございました。"),
		],
		["ありすから発表します", true, cue("alice")],
		["ぼぶ太です", true, cue("bob")], // 長い呼び名を先に見る
		// 長音のゆれ・カタカナとひらがなは同じに見る。
		["リュータです", true, cue("ryu")],
		["りゅたが話します", true, cue("ryu")],
		// 呼ぶ型。
		["じゃあ次、ボブさんお願いします", true, cue("bob")],
		["それでは次りゅうたさんどうぞ", false, cue("ryu")],
		// 弱い型（呼び名だけの文・「以上です」）。
		["次、アリス。", false, cue("alice", "", "", true)],
		["アリス", true, cue("alice", "", "", true)],
		["今日は以上。以上です。", true, cue("(next)", "", "今日は以上。以上です。", true)],
		["以上です。ボブです、昨日は", false, cue("bob", "昨日は", "以上です。")],
		// 確定前は、続きで意味が変わりうる弱い型を待つ。
		["アリス", false, null],
		["以上です", false, null],
		["次はアリスと一緒に", false, null],
		["アリスが話し", false, null],
		// 文の途中・問いかけ・文の一部の「です」では移らない。
		["担当はアリスです", true, null],
		["アリスさんに聞いてください", true, null],
		["ボブですが、それは違います", true, null],
		["アリスですか", false, null],
		["アリスですよね?", true, null],
		["アリス?", true, null],
		["3つ以上です", true, null],
		["", true, null],
	];
	for (const [text, final, want] of cases)
		assert.deepEqual(pick(voiceCue(text, m, { final })), want, text);
	// 確定前の文字の切り分け: 合図の終わりまでの文字数（句読点・空白を除く）。
	const said = "えー、はい、ボブです昨日は";
	const { upto } = voiceCue(said, m, { final: false })!;
	assert.equal(upto, 8);
	assert.equal(afterSpoken(said, upto), "昨日は");
	// 2 文字未満の呼び名は使わない。
	assert.equal(voiceCue("Aです", [{ login: "a", names: ["A"] }]), null);
});
