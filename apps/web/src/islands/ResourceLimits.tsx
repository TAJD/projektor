import { useEffect, useState } from "preact/hooks";
import { formatNumber, t } from "../i18n";
import { formatDateTime } from "../lib/date";
import { ApiError, apiFetch } from "../utils/api-client";
import { FormError } from "./ui/FormError";
import { Loading } from "./ui/Loading";
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "./ui/Table";

interface LimitEntry {
	label: string;
	value: string;
}

interface D1Usage {
	tables: Array<{ name: string; rows: number }>;
	totalRows: number;
	sizeBytes: number | null;
}

interface KvUsage {
	keys: number;
	truncated: boolean;
}

interface R2Usage {
	objects: number;
	totalBytes: number;
	truncated: boolean;
}

interface ResourceLimitsResource {
	id: string;
	name: string;
	binding: string | null;
	usage: D1Usage | KvUsage | R2Usage | null;
	usageNote: string | null;
	limits: LimitEntry[];
}

interface ResourceLimitsResult {
	generatedAt: number;
	limitsAsOf: string;
	limitsSources: Record<string, string>;
	resources: ResourceLimitsResource[];
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) {
		return `${formatNumber(bytes / 1024, {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		})} KiB`;
	}
	if (bytes < 1024 * 1024 * 1024) {
		return `${formatNumber(bytes / (1024 * 1024), {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		})} MiB`;
	}
	return `${formatNumber(bytes / (1024 * 1024 * 1024), {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})} GiB`;
}

/**
 * Measured usage for one resource. D1/KV/R2 are measured live by the Worker;
 * anything else reports the API's usageNote — usage that is not visible from
 * inside the app — instead of a guessed number.
 */
function ResourceUsage({ resource }: { resource: ResourceLimitsResource }) {
	if (resource.id === "d1" && resource.usage && "totalRows" in resource.usage) {
		const usage = resource.usage;
		return (
			<div>
				<p class="m-0 text-sm text-text-base">
					<strong>{formatNumber(usage.totalRows)}</strong> {t("settings.resources.rowsTotal")}
					{usage.sizeBytes != null && (
						<>
							{" · "}
							<strong>{formatBytes(usage.sizeBytes)}</strong> {t("settings.resources.databaseSize")}
						</>
					)}
				</p>
				{resource.usageNote && <p class="m-0 mt-1 text-sm text-text-muted">{resource.usageNote}</p>}
				<details class="mt-2">
					<summary class="text-sm text-text-muted cursor-pointer">
						{t("settings.resources.rowsPerTable", { count: usage.tables.length })}
					</summary>
					<Table class="mt-2">
						<TableHead>
							<TableRow class="text-left text-text-muted">
								<TableHeaderCell class="font-normal pr-4 py-1">
									{t("settings.resources.tableColumn")}
								</TableHeaderCell>
								<TableHeaderCell class="font-normal py-1">
									{t("settings.resources.rowsColumn")}
								</TableHeaderCell>
							</TableRow>
						</TableHead>
						<TableBody>
							{usage.tables.map((table) => (
								<TableRow key={table.name} class="border-t border-border">
									<TableCell class="pr-4 py-1 font-mono text-xs">{table.name}</TableCell>
									<TableCell class="py-1">{formatNumber(table.rows)}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</details>
			</div>
		);
	}
	if (resource.id === "kv" && resource.usage && "keys" in resource.usage) {
		const usage = resource.usage;
		return (
			<p class="m-0 text-sm text-text-base">
				<strong>{formatNumber(usage.keys)}</strong> {t("settings.resources.keys")}
				{usage.truncated && <> {t("settings.resources.countCapped")}</>}
			</p>
		);
	}
	if (resource.id === "r2" && resource.usage && "objects" in resource.usage) {
		const usage = resource.usage;
		return (
			<p class="m-0 text-sm text-text-base">
				<strong>{formatNumber(usage.objects)}</strong> {t("settings.resources.objects")}
				{" · "}
				<strong>{formatBytes(usage.totalBytes)}</strong> {t("settings.resources.total")}
				{usage.truncated && <> {t("settings.resources.countCapped")}</>}
			</p>
		);
	}
	return (
		<p class="m-0 text-sm text-text-muted">
			{resource.usageNote ?? t("settings.resources.usageHidden")}
		</p>
	);
}

export default function ResourceLimits({ workspaceSlug }: { workspaceSlug?: string }) {
	const [data, setData] = useState<ResourceLimitsResult | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [forbidden, setForbidden] = useState(false);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const result = await apiFetch<ResourceLimitsResult>("/api/admin/resource-limits", {
					workspaceSlug,
				});
				if (!cancelled) setData(result);
			} catch (e) {
				if (cancelled) return;
				if (e instanceof ApiError && e.status === 403) setForbidden(true);
				else setError(String(e));
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [workspaceSlug]);

	if (forbidden) return <p class="text-text-muted">{t("settings.resources.adminOnly")}</p>;
	if (error) return <FormError>{t("settings.resources.loadFailed", { error })}</FormError>;
	if (!data) return <Loading text={t("common.loading")} />;

	return (
		<div data-testid="resource-limits">
			{data.resources.map((resource) => (
				<section
					key={resource.id}
					data-testid={`resource-${resource.id}`}
					class="mb-6 border border-border rounded-lg bg-surface p-4"
				>
					<h2 class="section-title m-0 mb-1">
						{resource.name}
						{resource.binding && (
							<code class="ml-2 text-xs font-normal text-text-muted">{resource.binding}</code>
						)}
					</h2>
					<ResourceUsage resource={resource} />
					<ul class="m-0 mt-3 pl-5 text-sm text-text-base">
						{resource.limits.map((limit) => (
							<li key={limit.label}>
								<span class="text-text-muted">{limit.label}:</span> {limit.value}
							</li>
						))}
					</ul>
					{data.limitsSources[resource.id] && (
						<p class="m-0 mt-2 text-xs text-text-muted">
							{t("settings.resources.source")}{" "}
							<a
								href={data.limitsSources[resource.id]}
								target="_blank"
								rel="noreferrer"
								class="text-text-muted"
							>
								{t("settings.resources.sourceLink")}
							</a>
						</p>
					)}
				</section>
			))}
			<p class="text-xs text-text-muted">
				{t("settings.resources.footnote", {
					asOf: data.limitsAsOf,
					measuredAt: formatDateTime(data.generatedAt),
				})}
			</p>
		</div>
	);
}
