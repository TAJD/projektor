import { useState } from "preact/hooks";
import { t } from "../../i18n";
import MarkdownEditor from "../LazyMarkdownEditor";
import type { Props as MarkdownEditorProps } from "../MarkdownEditor";
import { Button } from "../ui/Button";
import { BlockEditor } from "./BlockEditor";
import { useWiki } from "./context";

type Props = Pick<MarkdownEditorProps, "value" | "onChange" | "minHeight" | "onImageFile">;

/** A page's text, edited as blocks or as plain Markdown. Both hold the same `value`. */
export function ContentEditor({ value, onChange, minHeight, onImageFile }: Props) {
	const { wikiPages } = useWiki();
	const [mode, setMode] = useState<"blocks" | "markdown" | "failed">("blocks");
	return (
		<div>
			{mode === "failed" ? (
				<p role="status" class="text-ui text-text-muted mb-2">
					{t("wiki.blockEditorFailed")}
				</p>
			) : (
				<div class="flex justify-end mb-2">
					<Button
						variant="outline"
						size="sm"
						onClick={() => setMode(mode === "blocks" ? "markdown" : "blocks")}
					>
						{mode === "blocks" ? t("wiki.editAsMarkdown") : t("wiki.editAsBlocks")}
					</Button>
				</div>
			)}
			{mode === "blocks" ? (
				<BlockEditor
					key="blocks"
					value={value}
					onChange={onChange}
					pages={wikiPages}
					onFail={() => setMode("failed")}
				/>
			) : (
				// The key keeps Preact from reusing the other editor's elements (PROJ-1280).
				<div key="markdown">
					<MarkdownEditor
						value={value}
						onChange={onChange}
						minHeight={minHeight}
						onImageFile={onImageFile}
					/>
				</div>
			)}
		</div>
	);
}
