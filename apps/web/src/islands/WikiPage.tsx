import { useCallback } from "preact/hooks";
import AccessPending from "./AccessPending";
import { WikiPageShell } from "./wiki/Shell";
import { assembleWikiPageProps, useWikiPageState } from "./wiki/state";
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
	const {
		gate,
		slug,
		projectId,
		pageTree,
		treeLoading,
		filters,
		stale,
		searchQuery,
		setSearchQuery,
		searchResults,
		searchLoading,
		pageData,
		createForm,
		undoToast,
		setUndoToast,
		confirmDialog,
	} = state;
	const { navigateTo, startCreate, createProps, articleProps } = assembleWikiPageProps(
		state,
		workspaceSlug
	);
	const dismissUndoToast = useCallback(() => setUndoToast(null), [setUndoToast]);

	if (gate.pending) return <AccessPending />;

	return (
		<>
			<WikiPageShell
				workspaceSlug={workspaceSlug}
				projectId={projectId}
				searchQuery={searchQuery}
				onSearchQueryChange={setSearchQuery}
				searchResults={searchResults}
				searchLoading={searchLoading}
				treeLoading={treeLoading}
				pageTree={pageTree}
				slug={slug}
				onNavigate={navigateTo}
				onCreate={() => startCreate(null)}
				filters={filters}
				stale={stale}
				mainContentProps={{
					creating: createForm.creating,
					createProps,
					slug,
					loading: pageData.loading,
					error: pageData.error,
					page: pageData.page,
					articleProps,
				}}
			/>
			{confirmDialog}
			<UndoToastView toast={undoToast} onDismiss={dismissUndoToast} />
		</>
	);
}
