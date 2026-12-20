import type { RefObject } from "preact";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { XMarkIcon } from "../ui/icons";

export default function SearchBox({
	searchQuery,
	setSearchQuery,
	isSearchActive,
	searchInputRef,
}: {
	searchQuery: string;
	setSearchQuery: (v: string) => void;
	isSearchActive: boolean;
	searchInputRef: RefObject<HTMLInputElement>;
}) {
	return (
		<div class="flex items-center gap-1 max-sm:w-full">
			<Input
				inputRef={searchInputRef}
				type="search"
				value={searchQuery}
				onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
				placeholder="Search…"
				aria-label="Search issues"
				class={`max-sm:w-full transition-[width] duration-200 ${isSearchActive ? "w-72" : "w-56"}`}
			/>
			{isSearchActive && (
				<Button
					variant="ghost"
					size="icon"
					aria-label="Clear search"
					onClick={() => {
						setSearchQuery("");
						searchInputRef.current?.focus();
					}}
				>
					<XMarkIcon className="h-4 w-4" aria-hidden="true" />
				</Button>
			)}
		</div>
	);
}
