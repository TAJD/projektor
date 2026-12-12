// Ported from ideaboost-whiteboard web/daily-recognizer.js: counting spoken characters (punctuation and
// spaces excluded), used to cut a caption at the point a speaker switch was heard.
// 区切りの途中で番を替えたときの切り分け（番を替えた直後の字幕）。確定前の文字と確定した文字は句読点や空白の
// 入り方が違うことがあるので、位置は「句読点・空白を除いた文字の数」で数える。
const MARK = /[\s、。，．,.!?！？…・「」『』（）()]/u;
/** 句読点・空白を除いた文字の数。 */
export function spokenLength(text) {
	let n = 0;
	for (const c of text || "") if (!MARK.test(c)) n++;
	return n;
}
/** 句読点・空白を除いて n 文字より後ろ（先頭の句読点・空白は外す）。 */
export function afterSpoken(text, n) {
	const chars = [...(text || "")];
	let i = 0;
	for (let seen = 0; i < chars.length && seen < n; i++) if (!MARK.test(chars[i])) seen++;
	while (i < chars.length && MARK.test(chars[i])) i++;
	return chars.slice(i).join("");
}
