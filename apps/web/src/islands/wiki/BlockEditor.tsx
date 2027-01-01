import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { BlockEditor as Editor, PageRef, Upload } from "../../block-editor";
import { t } from "../../i18n";

interface Props {
	value: string;
	onChange: (markdown: string) => void;
	pages: readonly PageRef[];
	upload?: Upload;
	onFail: () => void;
}

/** Hosts the block editor, which is downloaded only once this is on the page. */
export function BlockEditor(props: Props) {
	const host = useRef<HTMLDivElement>(null);
	const latest = useRef(props);
	latest.current = props;
	// The Markdown the editor holds, to tell its own changes from a restored draft.
	const held = useRef(props.value);
	const open = useRef<(() => void) | null>(null);
	// One array for the editor's lifetime: the page list can arrive after it opens.
	const pages = useRef<PageRef[]>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		pages.current.splice(0, Number.POSITIVE_INFINITY, ...props.pages);
	}, [props.pages]);

	useEffect(() => {
		let closed = false;
		let editor: Editor | undefined;
		const fail = (error: unknown) => {
			if (closed) return;
			console.error("The block editor failed to open", error);
			latest.current.onFail();
		};
		import("../../block-editor")
			.then(({ createBlockEditor }) => {
				if (closed || !host.current) return;
				const element = host.current;
				open.current = () => {
					try {
						editor?.destroy();
						editor = undefined;
						held.current = latest.current.value;
						editor = createBlockEditor(element, {
							markdown: held.current,
							pages: pages.current,
							upload: latest.current.upload,
							onChange: (markdown) => {
								held.current = markdown;
								latest.current.onChange(markdown);
							},
						});
					} catch (error) {
						fail(error);
					}
				};
				open.current();
				setLoading(false);
			})
			.catch(fail);
		return () => {
			closed = true;
			open.current = null;
			editor?.destroy();
		};
	}, []);

	// In the same step as the render: a key pressed in between would look like a stale value.
	useLayoutEffect(() => {
		if (props.value !== held.current) open.current?.();
	}, [props.value]);

	return (
		<>
			{loading && (
				<p role="status" class="text-ui text-text-muted">
					{t("ui.loadingEditor")}
				</p>
			)}
			<div ref={host} />
		</>
	);
}
