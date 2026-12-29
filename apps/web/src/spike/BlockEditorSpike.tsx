import { useEffect, useRef, useState } from "preact/hooks";
import { apiFetch } from "../utils/api-client";
import type { MountedEditor, PageRef } from "./editor";
import "./spike.css";

const SAMPLE = `# Try the block editor

Click anywhere and type. This page is **never saved**.

- [ ] Tick this
- [x] Already done

| Tables | open as Markdown |
|---|---|
| for | now |

\`\`\`mermaid
graph LR
  Write --> Save
\`\`\`

Last paragraph.
`;

function changedLines(before: string, after: string) {
	const a = before.split("\n");
	const b = after.split("\n");
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let end = 0;
	while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end))
		end++;
	return { removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end) };
}

export default function BlockEditorSpike({ workspaceSlug }: { workspaceSlug?: string }) {
	const host = useRef<HTMLDivElement>(null);
	const [source, setSource] = useState("");
	const [output, setOutput] = useState("");
	const [error, setError] = useState("");
	const [ms, setMs] = useState(0);

	useEffect(() => {
		let mounted: MountedEditor | undefined;
		let gone = false;
		(async () => {
			const slug = new URLSearchParams(location.search).get("slug");
			const [pages, content, { mountEditor }] = await Promise.all([
				apiFetch<PageRef[]>("/api/wiki", { workspaceSlug }).catch(() => []),
				slug
					? apiFetch<{ content: string }>(`/api/wiki/${encodeURIComponent(slug)}`, {
							workspaceSlug,
						}).then((p) => p.content)
					: SAMPLE,
				import("./editor"),
			]);
			if (gone || !host.current) return;
			const started = performance.now();
			mounted = mountEditor(host.current, content, Array.isArray(pages) ? pages : []);
			setMs(Math.round(performance.now() - started));
			const md = content.replace(/\r\n/g, "\n");
			setSource(md);
			setOutput(mounted.markdown());
			mounted.editor.on("update", () => mounted && setOutput(mounted.markdown()));
		})().catch((e) => setError(String(e)));
		return () => {
			gone = true;
			mounted?.editor.destroy();
		};
	}, [workspaceSlug]);

	const diff = changedLines(source, output);
	const changed = source !== output;
	return (
		<div class="spike">
			<p class="spike-banner" role="note">
				Trial editor. Nothing here is saved. Open a real page with <code>?slug=page-slug</code>.
			</p>
			{error && <p role="alert">{error}</p>}
			<div ref={host} class="spike-host" />
			<details class="spike-output">
				<summary data-testid="spike-status">
					{changed
						? `${diff.removed.length} lines replaced by ${diff.added.length}`
						: "No changes to the Markdown"}
				</summary>
				<pre data-testid="spike-diff">
					{changed &&
						[...diff.removed.map((l) => `- ${l}`), ...diff.added.map((l) => `+ ${l}`)].join("\n")}
				</pre>
				<pre data-testid="spike-markdown">{output}</pre>
			</details>
			<p class="spike-meta" data-testid="spike-ms">
				Opened in {ms} ms
			</p>
		</div>
	);
}
