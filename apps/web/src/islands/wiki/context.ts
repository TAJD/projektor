import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { useWikiPageState } from "./state";

type WikiState = ReturnType<typeof useWikiPageState>;

const WikiContext = createContext<WikiState | null>(null);

export const WikiProvider = WikiContext.Provider;

export function useWiki(): WikiState {
	const state = useContext(WikiContext);
	if (!state) throw new Error("useWiki must be used inside WikiProvider");
	return state;
}
