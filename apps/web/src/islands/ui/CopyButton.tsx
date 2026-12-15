import { useState } from "preact/hooks";
import { Button } from "./Button";

export function CopyButton({
	text,
	label,
	idleText = "Copy",
}: Readonly<{ text: string; label: string; idleText?: string }>) {
	const [copied, setCopied] = useState(false);
	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			setCopied(false);
		}
	}
	return (
		<Button type="button" variant="outline" size="sm" onClick={copy} aria-label={label}>
			{copied ? "Copied" : idleText}
		</Button>
	);
}
