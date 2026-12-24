// Which addresses the plugin reads for a stranger, and where it sends an agent back to. No network: names that lead to
// this computer resolve without it.
import assert from "node:assert/strict";
import { it } from "node:test";
import { isPublic, mayReturnTo, readClient } from "../client.ts";

it("reads descriptions at public addresses only", async () => {
	for (const inside of ["127.0.0.1", "10.1.2.3", "100.100.1.1", "169.254.169.254", "172.20.0.1", "192.168.1.1"])
		assert.equal(isPublic(inside), false, inside);
	for (const inside of ["::1", "::", "fe80::1", "fd7a:115c:a1e0::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "ff02::1"])
		assert.equal(isPublic(inside), false, inside);
	for (const outside of ["160.79.104.10", "172.64.155.209", "2606:4700::6812:1dea"])
		assert.equal(isPublic(outside), true, outside);

	await assert.rejects(readClient("https://localhost/client.json"), /no public address/);
	for (const id of [
		"",
		"grok",
		"http://agent.example/client.json",
		"https://agent.example",
		"https://agent.example/",
		"https://agent.example/a/../client.json",
		"https://agent.example/client.json#part",
		"https://user@agent.example/client.json",
		"https://127.0.0.1/client.json",
		"https://[::1]/client.json",
	])
		await assert.rejects(readClient(id), /client id/, id);
});

it("returns only where the description says", () => {
	const client = {
		id: "https://agent.example/client.json",
		name: "Agent",
		redirects: ["https://agent.example/back", "http://localhost/back", "http://agent.example/back", "agent:back"],
	};
	for (const redirect of ["https://agent.example/back", "http://localhost/back", "http://localhost:4321/back"])
		assert.equal(mayReturnTo(client, redirect), true, redirect);
	for (const redirect of [
		"",
		"https://agent.example/back?x=1",
		"https://agent.example/back/",
		"https://agent.example:444/back",
		"https://agent.example.evil.example/back",
		"http://127.0.0.1:4321/back",
		"http://localhost:4321/other",
		"http://agent.example/back",
		"agent:back",
	])
		assert.equal(mayReturnTo(client, redirect), false, redirect);
});
