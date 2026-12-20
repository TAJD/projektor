import { useEffect, useState } from "preact/hooks";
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
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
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
					<strong>{usage.totalRows.toLocaleString()}</strong> rows total
					{usage.sizeBytes != null && (
						<>
							{" · "}
							<strong>{formatBytes(usage.sizeBytes)}</strong> database size
						</>
					)}
				</p>
				{resource.usageNote && <p class="m-0 mt-1 text-sm text-text-muted">{resource.usageNote}</p>}
				<details class="mt-2">
					<summary class="text-sm text-text-muted cursor-pointer">
						Rows per table ({usage.tables.length})
					</summary>
					<Table class="mt-2">
						<TableHead>
							<TableRow class="text-left text-text-muted">
								<TableHeaderCell class="font-normal pr-4 py-1">Table</TableHeaderCell>
								<TableHeaderCell class="font-normal py-1">Rows</TableHeaderCell>
							</TableRow>
						</TableHead>
						<TableBody>
							{usage.tables.map((t) => (
								<TableRow key={t.name} class="border-t border-border">
									<TableCell class="pr-4 py-1 font-mono text-xs">{t.name}</TableCell>
									<TableCell class="py-1">{t.rows.toLocaleString()}</TableCell>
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
				<strong>{usage.keys.toLocaleString()}</strong> keys
				{usage.truncated && " (more than 1,000 — count capped at one list call)"}
			</p>
		);
	}
	if (resource.id === "r2" && resource.usage && "objects" in resource.usage) {
		const usage = resource.usage;
		return (
			<p class="m-0 text-sm text-text-base">
				<strong>{usage.objects.toLocaleString()}</strong> objects ·{" "}
				<strong>{formatBytes(usage.totalBytes)}</strong> total
				{usage.truncated && " (more than 1,000 — count capped at one list call)"}
			</p>
		);
	}
	return (
		<p class="m-0 text-sm text-text-muted">
			{resource.usageNote ?? "Usage is not visible from inside the app."}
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

	if (forbidden)
		return (
			<p class="text-text-muted">
				Resource usage covers the whole deployment, so only its admins (the emails in ADMIN_EMAILS)
				can see it.
			</p>
		);
	if (error) return <FormError>Failed to load resource limits: {error}</FormError>;
	if (!data) return <Loading />;

	return (
		<div data-testid="resource-limits">
			{data.resources.map((resource) => (
				<section
					key={resource.id}
					data-testid={`resource-${resource.id}`}
					class="mb-6 border border-border rounded-lg bg-surface p-4"
				>
					<h2 class="m-0 mb-1 text-base font-bold text-text-base">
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
							Source:{" "}
							<a
								href={data.limitsSources[resource.id]}
								target="_blank"
								rel="noreferrer"
								class="text-text-muted"
							>
								Cloudflare docs
							</a>
						</p>
					)}
				</section>
			))}
			<p class="text-xs text-text-muted">
				Free-plan limits as of {data.limitsAsOf}. Usage measured at{" "}
				{formatDateTime(data.generatedAt)} and refreshed every 6 hours; limits are Cloudflare's
				published Free-plan numbers, not live quotas.
			</p>
		</div>
	);
}
