import type { ComponentChildren, JSX } from "preact";

export interface TableProps extends Omit<JSX.TableHTMLAttributes<HTMLTableElement>, "class"> {
	class?: string;
	children: ComponentChildren;
}

export function Table({ class: extraClass, children, ...rest }: TableProps) {
	const classes = ["w-full border-collapse text-sm", extraClass].filter(Boolean).join(" ");
	return (
		<table class={classes} {...rest}>
			{children}
		</table>
	);
}

export interface TableHeadProps {
	children: ComponentChildren;
}

export function TableHead({ children }: TableHeadProps) {
	return <thead>{children}</thead>;
}

export interface TableBodyProps extends JSX.HTMLAttributes<HTMLTableSectionElement> {
	children: ComponentChildren;
}

export function TableBody({ children, ...rest }: TableBodyProps) {
	return <tbody {...rest}>{children}</tbody>;
}

export interface TableRowProps extends JSX.HTMLAttributes<HTMLTableRowElement> {
	class?: string;
	children: ComponentChildren;
}

export function TableRow({ class: extraClass, children, ...rest }: TableRowProps) {
	return (
		<tr class={extraClass} {...rest}>
			{children}
		</tr>
	);
}

const TH_CLASS =
	"text-left px-3 py-2 border-b-2 border-border font-semibold text-text-base whitespace-nowrap";

export interface TableHeaderCellProps
	extends Omit<JSX.ThHTMLAttributes<HTMLTableCellElement>, "class"> {
	class?: string;
	children?: ComponentChildren;
}

export function TableHeaderCell({ class: extraClass, children, ...rest }: TableHeaderCellProps) {
	const classes = [TH_CLASS, extraClass].filter(Boolean).join(" ");
	return (
		<th class={classes} {...rest}>
			{children}
		</th>
	);
}

const TD_BASE = "px-3 py-2 border-b border-border align-middle [tr:last-child_&]:border-b-0";
const TD_MUTED = "font-mono text-ui text-text-muted";

export interface TableCellProps extends Omit<JSX.TdHTMLAttributes<HTMLTableCellElement>, "class"> {
	class?: string;
	muted?: boolean;
	children?: ComponentChildren;
}

export function TableCell({ class: extraClass, muted, children, ...rest }: TableCellProps) {
	const classes = [TD_BASE, muted && TD_MUTED, extraClass].filter(Boolean).join(" ");
	return (
		<td class={classes} {...rest}>
			{children}
		</td>
	);
}
