// How an agent signs in as a delegate, step by step, against a real Roam server; its clock is moved, never waited for.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { until } from "@earendil-works/pi-roam/v1";
import { Delegates } from "../contract.ts";
import { MCP_PATH } from "../plugin.ts";
import { agent, CLIENT, describeAgent, REDIRECT } from "./agent.ts";
import { mcp } from "./mcp.ts";
import { type Place, place } from "./place.ts";

const MINUTE = 60_000;
const now = Date.now;

let p: Place;
afterEach(async () => {
	Date.now = now;
	await p?.close();
});

/** Moves the clock to `ms` after the real one, in this process and so in the server. */
const later = (ms: number) => {
	Date.now = () => now() + ms;
};
const works = async (token: string) => (await mcp(p.server.port, token).post("ping")).status === 200;
const connection = () =>
	p.as(p.owner, async (ctx) => {
		const [row] = await until((await ctx.get(Delegates, {})).delegates, () => true, ctx);
		return row!.connection;
	});

it("leads an agent from the MCP address to the sign-in", async () => {
	p = await place(["ok"]);
	const { origin } = agent(p.server.port);
	const mcpAddress = `${origin}${MCP_PATH}`;
	const told = async (headers: Record<string, string> = {}) => {
		const response = await fetch(mcpAddress, { method: "POST", headers, body: "{}" });
		assert.equal(response.status, 401);
		return response.headers.get("www-authenticate")!;
	};
	const read = async (address: string) =>
		(await fetch(address, { headers: { accept: "application/json" } })).json() as Promise<Record<string, unknown>>;

	const [, where] = /^Bearer resource_metadata="([^"]+)"$/.exec(await told())!;
	assert.match(await told({ authorization: "Bearer dla_old" }), /, error="invalid_token"$/);
	const resource = await read(where!);
	assert.equal(resource.resource, mcpAddress);
	const [issuer] = resource.authorization_servers as [string];
	// As RFC 8414 has it: the well-known part goes between the host and the issuer's path.
	const server = await read(issuer.replace(origin, `${origin}/.well-known/oauth-authorization-server`));
	assert.equal(server.issuer, issuer);
	assert.equal(server.authorization_endpoint, `${issuer}/authorize`);
	assert.equal(server.token_endpoint, `${issuer}/token`);
	assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
	assert.deepEqual(server.token_endpoint_auth_methods_supported, ["none"]);
	assert.equal(server.client_id_metadata_document_supported, true);
});

it("asks the owner for a code and answers only the agent that asked", async () => {
	p = await place(["ok"]);
	describeAgent();
	const grok = agent(p.server.port);

	// While no code waits, the page reads no one's description.
	const idle = await grok.visit();
	assert.equal(idle.status, 400);
	assert.match(idle.text, /No code is waiting/);

	const { code } = await p.offer("Grok", "viewer");
	const shown = await grok.visit();
	assert.equal(shown.status, 200);
	assert.match(shown.text, /Connect agent\.example to Pi\?/);
	assert.match(shown.text, /“An &#60;agent&#62;”/);
	assert.match(shown.headers.get("content-security-policy")!, /frame-ancestors 'none'/);

	// What can't be trusted is told to the owner and sent nowhere, whatever the code.
	for (const change of [
		{ client_id: "https://other.example/client.json" },
		{ client_id: undefined },
		{ redirect_uri: "https://agent.example/elsewhere" },
		{ redirect_uri: undefined },
		{ response_type: "token" },
		{ code_challenge: undefined },
		{ code_challenge_method: "plain" },
		{ resource: "https://other.example/mcp" },
	])
		for (const sent of [undefined, { code }]) {
			const { status, headers } = await grok.visit(sent, change);
			assert.deepEqual([status, headers.get("location")], [400, null], JSON.stringify(change));
		}

	const wrong = await grok.visit({ code: "0000-0000-0000" });
	assert.equal(wrong.status, 400);
	assert.match(wrong.text, /That code is wrong/);
	const cancelled = new URL((await grok.visit({ answer: "cancel" })).headers.get("location")!);
	assert.equal(cancelled.searchParams.get("error"), "access_denied");

	// Typed by hand: small letters, no dashes.
	const answer = await grok.enter(code.toLowerCase().replaceAll("-", " "));
	assert.equal(answer.get("state"), "st&te");
	assert.equal(answer.get("iss"), `${grok.origin}${MCP_PATH}`);
	assert.equal(await connection(), null);
	assert.equal((await grok.exchange(answer.get("code")!)).status, 200);
	assert.equal((await connection())?.client, "agent.example");
	assert.match((await grok.visit({ code })).text, /No code is waiting/);

	// A program on this computer takes any free port.
	const { code: next } = await p.offer("Local", "viewer");
	const local = { redirect_uri: "http://127.0.0.1:4321/back" };
	assert.match((await grok.visit(undefined, local)).text, /a program on the computer/);
	const back = await grok.enter(next, local);
	assert.equal((await grok.exchange(back.get("code")!, local)).status, 200);
});

it("gives tokens once, to whoever began", async () => {
	p = await place(["ok"]);
	describeAgent();
	const grok = agent(p.server.port);
	const answer = async () => (await grok.enter((await p.offer("Grok", "viewer")).code)).get("code")!;
	const refused = async (tried: ReturnType<typeof grok.exchange>, error = "invalid_grant") => {
		const { status, body } = await tried;
		assert.deepEqual([status, body], [400, { error }]);
	};

	const code = await answer();
	await refused(grok.exchange(code, { resource: "https://other.example/mcp" }), "invalid_target");
	await refused(grok.exchange(code, { grant_type: "password" }), "unsupported_grant_type");
	const { status, body } = await grok.exchange(code);
	assert.equal(status, 200);
	assert.deepEqual([body.token_type, body.expires_in], ["Bearer", 3600]);
	assert.ok(await works(body.access_token));
	await refused(grok.exchange(code));

	await refused(grok.exchange(await answer(), { code_verifier: "x".repeat(43) }));
	await refused(grok.exchange(await answer(), { client_id: "https://other.example/client.json" }));
	await refused(grok.exchange(await answer(), { redirect_uri: "http://127.0.0.1/back" }));
	const slow = await answer();
	later(MINUTE + 1);
	await refused(grok.exchange(slow));
	const { code: unused } = await p.offer("Late", "viewer");
	later(12 * MINUTE);
	assert.match((await grok.visit({ code: unused })).text, /No code is waiting/);
});

it("renews tokens and lets go when an old one comes back", async () => {
	p = await place(["ok"]);
	const { tokens: first } = await p.connect("Grok", "viewer");
	const grok = agent(p.server.port);
	const renewed = async (token: string) => {
		const { status, body } = await grok.refresh(token);
		assert.equal(status, 200, JSON.stringify(body));
		return { access: body.access_token as string, refresh: body.refresh_token as string };
	};

	later(61 * MINUTE);
	assert.equal(await works(first.access), false);
	// Twice at once, or again after a lost answer: each works, and the agent may go on from either.
	const [one, two] = await Promise.all([renewed(first.refresh), renewed(first.refresh)]);
	assert.ok((await works(one.access)) && (await works(two.access)));
	later(122 * MINUTE);
	const third = await renewed(one.refresh);
	assert.ok(await works(third.access));
	// For another client it is nothing.
	assert.equal((await grok.refresh(third.refresh, { client_id: REDIRECT })).status, 400);
	assert.ok(await works(third.access));

	// A used one that comes back late may be in a thief's hands, and so may what followed it.
	later(124 * MINUTE);
	assert.deepEqual((await grok.refresh(one.refresh)).body, { error: "invalid_grant" });
	assert.equal(await works(third.access), false);
	assert.equal((await grok.refresh(third.refresh)).status, 400);
	assert.equal(await connection(), null);
});

it("signs out an agent that stayed away for three months", async () => {
	p = await place(["ok"]);
	const { tokens } = await p.connect("Grok", "viewer");
	later(91 * 24 * 60 * MINUTE);
	assert.equal((await agent(p.server.port).refresh(tokens.refresh)).status, 400);
	assert.equal(await connection(), null);
});

it("connects a delegate again with a new code", async () => {
	p = await place(["ok"]);
	const { delegate, tokens } = await p.connect("Grok", "viewer");
	const renew = () => p.as(p.owner, async (ctx) => (await ctx.get(Delegates, {})).renew({ delegate }, ctx));
	const { code: replaced } = await renew();
	const { code } = await renew();
	const grok = agent(p.server.port);
	assert.match((await grok.visit({ code: replaced })).text, /That code is wrong/);

	const back = await grok.enter(code);
	assert.ok(await works(tokens.access)); // until the new agent is in
	const { body } = await grok.exchange(back.get("code")!);
	assert.ok(await works(body.access_token));
	assert.equal(await works(tokens.access), false);
	assert.equal((await grok.refresh(tokens.refresh)).status, 400);
	assert.ok(await works(body.access_token));

	// A code and an answer still on their way end with the delegate.
	const { code: last } = await renew();
	const { code: other } = await p.offer("Other", "viewer");
	const waiting = (await grok.enter(last)).get("code")!;
	const { code: unused } = await renew();
	await p.as(p.owner, async (ctx) => (await ctx.get(Delegates, {})).disconnect({ delegate }, ctx));
	assert.equal(await works(body.access_token), false);
	assert.equal((await grok.exchange(waiting)).status, 400);
	assert.match((await grok.visit({ code: unused })).text, /That code is wrong/);
	assert.ok((await grok.enter(other)).get("code"));
	await assert.rejects(renew());
});

it("believes only a description that names its own address", async () => {
	p = await place(["ok"]);
	const { code } = await p.offer("Grok", "viewer");
	const grok = agent(p.server.port);
	for (const document of [
		{ client_id: "https://other.example/client.json", redirect_uris: [REDIRECT] },
		{ client_id: CLIENT },
		{ client_id: CLIENT, redirect_uris: [REDIRECT, 1] },
	]) {
		describeAgent(document);
		assert.match((await grok.visit({ code })).text, /can’t tell who is asking/);
	}
	describeAgent();
	assert.ok((await grok.enter(code)).get("code"));
});
