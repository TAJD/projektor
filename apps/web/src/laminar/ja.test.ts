import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GLOSSARY_TERMS } from "../islands/glossary-definitions";
import { METRIC_DEFINITIONS } from "../islands/metric-definitions";
import { JA_KEYS, ja } from "./ja";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

describe("ja", () => {
	it("辞書に無い文は英語のまま返す", () => {
		expect(ja("Not in the dictionary.")).toBe("Not in the dictionary.");
		expect(ja(undefined)).toBeUndefined();
	});

	it("Metrics の i の説明（定義と式）はすべて日本語になる", () => {
		for (const [id, def] of Object.entries(METRIC_DEFINITIONS)) {
			expect(ja(def.definition), `${id} definition`).not.toBe(def.definition);
			expect(ja(def.computation), `${id} computation`).not.toBe(def.computation);
			// 名前（label）は英語のまま。
			expect(ja(def.label)).toBe(def.label);
		}
	});

	it("ナビとタブの i の説明はすべて日本語になる", () => {
		for (const [id, term] of Object.entries(GLOSSARY_TERMS)) {
			expect(ja(term.definition), id).not.toBe(term.definition);
			expect(ja(term.label)).toBe(term.label);
		}
	});

	it("日本語は元の英語より長くしない", () => {
		for (const en of JA_KEYS) expect(ja(en).length, en).toBeLessThanOrEqual(en.length);
	});

	// 上流が英語の文を変えると辞書に当たらなくなる。鍵が今も上流のソースにあるかを見る。
	it("辞書の鍵はどれも上流のソースに今もある", () => {
		const sources = [
			"../islands/metric-definitions.ts",
			"../islands/glossary-definitions.ts",
			"../islands/MetricsDashboard.tsx",
			"../islands/charts/CodeHeatmap.tsx",
		]
			.map(read)
			// 上流は長い文を "…" +\n "…" で折る。つなぎ直してから探す。
			.map((s) => s.replace(/"\s*\+\s*\n\s*"/g, ""))
			.join("\n");
		const missing = JA_KEYS.filter((en) => !sources.includes(en));
		expect(missing).toEqual([]);
	});
});
