import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../i18n";
import { Button } from "./Button";

const COPIED_FEEDBACK_MS = 2000;

function clearResetTimer(timer: { current: ReturnType<typeof setTimeout> | null }) {
	if (timer.current !== null) {
		clearTimeout(timer.current);
		timer.current = null;
	}
}

export function CopyButton({
	text,
	label,
	idleText = t("common.copy"),
}: Readonly<{ text: string; label: string; idleText?: string }>) {
	const [copied, setCopied] = useState(false);
	const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mounted = useRef(true);
	const latestText = useRef(text);
	const previousText = useRef(text);
	latestText.current = text;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			clearResetTimer(resetTimer);
		};
	}, []);

	useEffect(() => {
		if (previousText.current === text) return;
		previousText.current = text;
		clearResetTimer(resetTimer);
		setCopied(false);
	}, [text]);

	async function copy() {
		const requestedText = text;
		try {
			await navigator.clipboard.writeText(requestedText);
			if (!mounted.current || latestText.current !== requestedText) return;
			clearResetTimer(resetTimer);
			setCopied(true);
			resetTimer.current = setTimeout(() => {
				resetTimer.current = null;
				if (mounted.current) setCopied(false);
			}, COPIED_FEEDBACK_MS);
		} catch {
			if (!mounted.current || latestText.current !== requestedText) return;
			clearResetTimer(resetTimer);
			setCopied(false);
		}
	}

	return (
		<Button type="button" variant="outline" onClick={copy} aria-label={label}>
			{copied ? t("common.copied") : idleText}
		</Button>
	);
}
