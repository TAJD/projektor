import { defineConfig } from "vitest/config";

const ciReportDir = process.env.CI_REPORT_DIR;

export default defineConfig({
	test: {
		...(ciReportDir
			? {
					reporters: [
						"default",
						["github-actions", { jobSummary: { enabled: false } }],
						["json", { outputFile: `${ciReportDir}/db.json` }],
					],
					includeTaskLocation: true,
				}
			: {}),
		environment: "node",
	},
});
