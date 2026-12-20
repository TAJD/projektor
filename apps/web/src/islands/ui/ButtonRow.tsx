import { type ComponentChildren, createContext } from "preact";

export const ButtonSizeContext = createContext<"sm" | undefined>(undefined);

/** A row of controls. Its buttons take the row's size unless they set their own. */
export function ButtonRow({
	size,
	class: rowClass = "flex items-center gap-2",
	children,
}: Readonly<{ size?: "sm"; class?: string; children: ComponentChildren }>) {
	return (
		<div class={rowClass}>
			<ButtonSizeContext.Provider value={size}>{children}</ButtonSizeContext.Provider>
		</div>
	);
}
