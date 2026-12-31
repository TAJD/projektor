type Transport = { resolveId: (id: string, importer?: string) => Promise<unknown> };

/**
 * @cloudflare/vitest-plugin imports the app again for every SELF.fetch and every new Durable
 * Object, and vitest resolves each import in its main process even when the module is
 * loaded. All test files share that one process, so requests queued behind its other work,
 * for seconds at a time. Paths don't change during a run: ask once per test file.
 */
export function rememberResolvedModules(): void {
	const { transport } = (
		globalThis as unknown as {
			__vitest_mocker__: { moduleRunner: { vitestOptions: { transport: Transport } } };
		}
	).__vitest_mocker__.moduleRunner.vitestOptions;
	const resolveId = transport.resolveId.bind(transport);
	const resolved = new Map<string, unknown>();
	transport.resolveId = async (id, importer) => {
		const key = JSON.stringify([id, importer]);
		if (!resolved.has(key)) resolved.set(key, await resolveId(id, importer));
		return resolved.get(key);
	};
}
