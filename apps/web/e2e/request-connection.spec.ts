import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "./fixtures";

test("the request fixture never reuses a connection (PROJ-1307) @desktop", async ({ request }) => {
	let connections = 0;
	const server = createServer((_req, res) => res.end()).on("connection", () => connections++);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	try {
		await request.get(url);
		await request.get(url);
	} finally {
		server.closeAllConnections();
		server.close();
	}
	expect(connections).toBe(2);
});
