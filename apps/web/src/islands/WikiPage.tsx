import { useCallback } from "preact/hooks";
import AccessPending from "./AccessPending";
import { WikiProvider } from "./wiki/context";
import { WikiPageShell } from "./wiki/Shell";
import { useWikiPageState } from "./wiki/state";
import { UndoToastView } from "./wiki/UndoToast";

interface Props {
	workspaceSlug?: string;
	projectId?: string;
	slug?: string;
}

export default function WikiPage({
	workspaceSlug,
	projectId: projectIdProp,
	slug: slugProp,
}: Props) {
	const state = useWikiPageState(workspaceSlug, projectIdProp, slugProp);
	const { gate, undoToast, setUndoToast, confirmDialog } = state;
	const dismissUndoToast = useCallback(() => setUndoToast(null), [setUndoToast]);

	if (gate.pending) return <AccessPending />;

	return (
		<WikiProvider value={state}>
			<WikiPageShell />
			{confirmDialog}
			<UndoToastView toast={undoToast} onDismiss={dismissUndoToast} />
		</WikiProvider>
	);
}
