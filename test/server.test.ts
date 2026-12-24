// The plugin end to end, over HTTP as a delegate reaches it, against a real Roam server.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import {
	AllPeople,
	BACKGROUND_CONTEXT,
	type IdOf,
	NO_THING,
	PI_WORKSPACE,
	RequestInbox,
	ShareList,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callAnswer, type PagePerson, person as someone } from "@earendil-works/pi-roam/v1/testing";
import { DESCRIPTION_MAX, Delegates, ProjectDescription } from "../contract.ts";
import { type Json, mcp } from "./mcp.ts";
import { type Place, place } from "./place.ts";

let p: Place;
afterEach(() => p?.close());

const names = (reply: { body: Json }): string[] => reply.body.result.tools.map((tool: { name: string }) => tool.name);

it("runs a project and a session from start to archive", async () => {
	p = await place(["Hello from the session.", "Second answer."]);
	const { client } = await p.connect("Grok", "editor");

	const hello = await client.post("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "t", version: "1" },
	});
	assert.equal(hello.body.result.protocolVersion, "2025-06-18");
	assert.equal((await client.post("notifications/initialized", {}, null)).status, 202);
	const { tools } = (await client.post("tools/list")).body.result;
	assert.deepEqual(
		tools.filter((each: Json) => each.annotations.destructiveHint).map((each: Json) => each.name),
		["stop_session", "archive", "decide_admin_request"],
	);

	const { project } = await client.call("create_project", { name: "Subtitles", folder: p.folder });
	const { session, state } = await client.call("create_session", { project, prompt: "Say hello." });
	assert.equal(state, "working");
	const done = await client.call("get_session", { session, wait_seconds: 30 });
	assert.equal(done.state, "idle");
	assert.equal(done.answer, "Hello from the session.");

	await client.call("send_message", { session, text: "Again.", request_id: "one" });
	await client.call("send_message", { session, text: "Again.", request_id: "one" }); // a retry: taken once
	assert.equal((await client.call("get_session", { session, wait_seconds: 30 })).answer, "Second answer.");
	const { entries } = await client.call("read_session", { session });
	assert.deepEqual(
		entries.map((entry: Json) => [entry.from, entry.text]),
		[
			["Grok", "Say hello."],
			["assistant", "Hello from the session."],
			["Grok", "Again."],
			["assistant", "Second answer."],
		],
	);

	await client.call("rename", { id: session, name: "Greeting" });
	const listed = (await client.call("list_sessions", { project })).sessions;
	assert.deepEqual(
		listed.map((row: Json) => [row.session, row.name, row.project]),
		[[session, "Greeting", project]],
	);

	await client.call("archive", { id: session });
	assert.deepEqual((await client.call("list_sessions", { project })).sessions, []);
	assert.equal((await client.call("list_sessions", { archived: "only" })).sessions[0].session, session);
	await client.call("restore", { id: session });
	assert.equal((await client.call("list_sessions", { project })).sessions.length, 1);
});

it("serves MCP 2026-07-28 next to the versions before it", async () => {
	p = await place(["ok"]);
	const { client } = await p.connect("ChatGPT", "editor");
	const version = "io.modelcontextprotocol/protocolVersion";

	const hello = await client.modern("server/discover");
	assert.equal(hello.status, 200);
	// A client that finds no version of its own here may give up, not fall back to `initialize`.
	assert.deepEqual(hello.body.result.supportedVersions, ["2026-07-28"]);
	assert.deepEqual(hello.body.result.capabilities, { tools: {} });
	const listed = await client.modern("tools/list");
	assert.deepEqual(names(listed), names(await client.post("tools/list")));
	for (const { body } of [hello, listed])
		assert.deepEqual([body.result.ttlMs, body.result.cacheScope], [0, "private"]);
	const called = await client.modern("tools/call", {
		name: "create_project",
		arguments: { name: "A", folder: p.folder },
	});
	assert.equal(typeof called.body.result.structuredContent.project, "string");
	const wrong = await client.modern("tools/call", { name: "create_project", arguments: {} });
	assert.equal(wrong.body.result.isError, true);
	for (const { status, body } of [hello, listed, called, wrong]) {
		assert.deepEqual([status, body.result.resultType], [200, "complete"]);
		assert.equal(body.result._meta["io.modelcontextprotocol/serverInfo"].name, "pi-roam-delegates");
	}
	const encoded = `=?base64?${Buffer.from("list_projects").toString("base64")}?=`;
	assert.equal((await client.modern("tools/call", { name: "list_projects" }, { "mcp-name": encoded })).status, 200);

	const refusal = async (...request: Parameters<typeof client.modern>) => {
		const { status, body } = await client.modern(...request);
		return [status, body.error.code];
	};
	for (const header of ["mcp-protocol-version", "mcp-method", "mcp-name"])
		for (const value of [undefined, "other"])
			assert.deepEqual(await refusal("tools/call", { name: "list_projects" }, { [header]: value }), [400, -32020]);
	assert.deepEqual(await refusal("tools/list", {}, { [version]: undefined }), [400, -32602]);
	assert.deepEqual(
		await refusal("tools/list", {}, { "io.modelcontextprotocol/clientCapabilities": undefined }),
		[400, -32602],
	);
	assert.deepEqual(await refusal("tools/call", { name: "no_such_tool" }), [200, -32602]);
	for (const gone of ["ping", "initialize"]) assert.deepEqual(await refusal(gone), [404, -32601]);
	const later = await client.modern(
		"tools/list",
		{},
		{ "mcp-protocol-version": "2099-01-01", [version]: "2099-01-01" },
	);
	assert.equal(later.status, 400);
	assert.equal(later.body.error.code, -32022);
	assert.deepEqual(later.body.error.data, { supported: ["2026-07-28"], requested: "2099-01-01" });

	// A client before it sees nothing new, and `initialize` never agrees on a version that has no `initialize`.
	assert.equal((await client.post("server/discover")).body.error.code, -32601);
	assert.deepEqual(Object.keys((await client.post("tools/list")).body.result), ["tools"]);
	const old = await client.post("initialize", { protocolVersion: "2026-07-28", capabilities: {} });
	assert.equal(old.body.result.protocolVersion, "2025-11-25");
});

it("stops a session at work", async () => {
	p = await place([callAnswer("bash", { command: "sleep 60" }), "never said"]);
	const { client } = await p.connect("Grok", "editor");
	const { project } = await client.call("create_project", { name: "Slow", folder: p.folder });
	const { session } = await client.call("create_session", { project, prompt: "Take your time." });
	assert.equal((await client.call("get_session", { session, wait_seconds: 1 })).state, "working");
	await client.call("stop_session", { session });
	assert.equal((await client.call("get_session", { session, wait_seconds: 20 })).state, "stopped");
});

it("says why a session failed", async () => {
	// An answer the test's model can't read, so it throws, as a provider that refuses a request does.
	p = await place([callAnswer("bash", {}).replace("{}", "no JSON")]);
	const { client } = await p.connect("Grok", "editor");
	const { project } = await client.call("create_project", { name: "Broken", folder: p.folder });
	const { session } = await client.call("create_session", { project, prompt: "Hello." });
	const failed = await client.call("get_session", { session, wait_seconds: 30 });
	assert.deepEqual([failed.state, failed.failure, failed.answer], ["failed", "model_error", null]);
	assert.match(failed.failure_detail, /"no JSON" is not valid JSON/);
});

it("answers what a session asks", async () => {
	const code = `return await tools.pi__things__workspace__ask({ question: "Which color?", choices: ["Red", "Blue"], why: "The logo." });`;
	p = await place([callAnswer("codemode", { code }), "I asked.", "Blue it is."]);
	const { client } = await p.connect("Grok", "editor");
	const { project } = await client.call("create_project", { name: "Logo", folder: p.folder });
	const { session } = await client.call("create_session", { project, prompt: "Draw the logo." });
	const asked = await client.call("get_session", { session, wait_seconds: 30 });
	assert.deepEqual(
		asked.questions.map((each: Json) => [each.asks, each.choices, each.answer_with]),
		[["Which color?", ["Red", "Blue"], "answer_question"]],
	);
	// The owner may answer too, though the delegate made the project.
	assert.deepEqual(await ownersInbox(), [asked.questions[0].question]);
	await client.refused("decide_admin_request", { question: asked.questions[0].question, decision: "approve" });
	await client.call("answer_question", { question: asked.questions[0].question, answer: "Blue" });
	let now = await client.call("get_session", { session, wait_seconds: 30 });
	for (let tries = 0; now.answer !== "Blue it is." && tries < 50; tries++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		now = await client.call("get_session", { session, wait_seconds: 30 });
	}
	assert.equal(now.answer, "Blue it is.");
	assert.deepEqual((await client.call("list_questions")).questions, []);
});

/** A script's turn in which the session asks for Admin: at itself (-1), or at the project around it (-2). */
const asksAdmin = (at: -1 | -2) =>
	callAnswer("codemode", {
		code: `const place = (await tools.pi__things__workspace__workspaces({})).at(${at});
return await tools.pi__things__workspace__ask_elevation({ workspace: place.workspace, why: "To share it." });`,
	});

/** The requests in the owner's Inbox. */
const ownersInbox = () =>
	p.as(p.owner, async (ctx) =>
		(await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 100 }, ctx)).rows.map((row) => row.request),
	);

/** The role of the sessions' agents at `workspace`, and when their Admin there ends. */
const agentsAt = (workspace: WorkspaceId) =>
	p.as(p.owner, async (ctx) => {
		const { list } = await ctx.get(ShareList, { workspace, thing: NO_THING });
		const agents = (await until(list, () => true, ctx)).rows.filter((row) => row.party.kind === "agent");
		return agents.map((row) => [row.role, row.elevation?.until ?? null] as const);
	});

it("decides a session's request for Admin", async () => {
	p = await place([asksAdmin(-1), "I asked.", "Thanks.", asksAdmin(-2), "I asked for more.", "Fine."]);
	const { client } = await p.connect("Grok", "editor");
	const { project } = await client.call("create_project", { name: "Logo", folder: p.folder });
	const { session } = await client.call("create_session", { project, prompt: "Get Admin." });
	assert.equal((await client.call("get_session", { session, wait_seconds: 30 })).answer, "I asked.");

	const first = await client.call("list_questions");
	assert.deepEqual(
		first.questions.map((each: Json) => [each.place, each.asks, each.why, each.answer_with]),
		[[session, "Admin for an agent", "To share it.", "decide_admin_request"]],
	);
	const [{ question }] = first.questions;
	assert.deepEqual(await ownersInbox(), [question]);
	// Never through the tool a client may be told to always allow.
	await client.refused("answer_question", { question, answer: "Yes" });
	assert.deepEqual(await agentsAt(session), [["editor", null]]);

	const { approved, until: ends } = await client.call("decide_admin_request", { question, decision: "approve" });
	assert.equal(approved, true);
	const left = Date.parse(ends) - Date.now();
	assert.ok(left > 59 * 60_000 && left <= 60 * 60_000, `an hour, not ${left} ms`);
	assert.deepEqual(await agentsAt(session), [["admin", Date.parse(ends)]]);
	assert.deepEqual(await ownersInbox(), []);

	// Asked for the whole project and declined: nothing changes there.
	await client.call("get_session", { session, wait_seconds: 30 });
	await client.call("send_message", { session, text: "Get more.", when_working: "after" });
	let more: Json[] = [];
	for (let tries = 0; more.length === 0 && tries < 100; tries++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		more = (await client.call("list_questions")).questions;
	}
	assert.deepEqual(
		more.map((each) => each.place),
		[project],
	);
	assert.deepEqual(await client.call("decide_admin_request", { question: more[0].question, decision: "decline" }), {
		approved: false,
		until: null,
	});
	assert.deepEqual(await agentsAt(project), []);
	assert.deepEqual(await ownersInbox(), []);
});

it("leaves Admin of the owner's project to the owner", async () => {
	p = await place([asksAdmin(-2), "I asked."]);
	const project = await p.as(p.owner, async (ctx) => {
		const makes = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "make")!;
		return (await makes.makeWorkspace({ kind: Project.name, name: "Logo", input: { folder: p.folder } }, ctx))
			.workspace;
	});
	const { client } = await p.connect("Grok", "editor", project);
	const { session } = await client.call("create_session", { project, prompt: "Get Admin." });
	assert.equal((await client.call("get_session", { session, wait_seconds: 30 })).answer, "I asked.");
	const [question] = await ownersInbox();
	assert.deepEqual((await client.call("list_questions")).questions, []);
	await client.refused("decide_admin_request", { question, decision: "approve" });
	assert.deepEqual(await ownersInbox(), [question]);
});

it("lets Roam's roles decide", async () => {
	p = await place(["ok"]);
	const { client: all } = await p.connect("Everywhere", "editor");
	const { project: a } = await all.call("create_project", { name: "A", folder: p.folder });
	const { project: b } = await all.call("create_project", { name: "B", folder: p.folder });
	const { session: inA } = await all.call("create_session", { project: a, name: "In A", prompt: "Hi" });
	const { session: inB } = await all.call("create_session", { project: b, name: "In B", prompt: "Hi" });

	// An Editor of one project: sessions there, nothing of the other, no new projects.
	const { client: one } = await p.connect("One project", "editor", a);
	assert.deepEqual(
		(await one.call("list_projects")).projects.map((row: Json) => row.name),
		["A"],
	);
	assert.deepEqual(
		(await one.call("list_sessions")).sessions.map((row: Json) => row.name),
		["In A"],
	);
	await one.call("create_session", { project: a, name: "Mine" });
	await one.refused("get_session", { session: inB });
	await one.refused("send_message", { session: inB, text: "Hi" });
	await one.refused("create_session", { project: b, prompt: "Hi" });
	await one.refused("create_project", { name: "C", folder: p.folder });
	await one.refused("archive", { id: a });

	// A Participant talks and stops; a Viewer only reads.
	const { client: talks } = await p.connect("Talks", "participant", a);
	await talks.call("send_message", { session: inA, text: "Hello" });
	await talks.refused("create_session", { project: a, prompt: "Hi" });
	const { client: reads } = await p.connect("Reads", "viewer", a);
	assert.deepEqual(names(await reads.post("tools/list")), [
		"list_projects",
		"list_sessions",
		"get_session",
		"read_session",
		"list_questions",
	]);
	assert.equal((await reads.call("get_session", { session: inA, wait_seconds: 30 })).answer, "ok");
	await reads.refused("send_message", { session: inA, text: "Hi" });
	await reads.refused("stop_session", { session: inA });
});

it("tells delegates what a project is for", async () => {
	p = await place(["ok"]);
	const { client: all } = await p.connect("Everywhere", "editor");
	const { project: a } = await all.call("create_project", { name: "A", folder: p.folder });
	await all.call("create_project", { name: "B", folder: p.folder });
	const told = async (client: typeof all) =>
		Object.fromEntries((await client.call("list_projects")).projects.map((row: Json) => [row.name, row.description]));
	const makeAt = (workspace: WorkspaceId) =>
		p.as(p.owner, async (ctx) => {
			const makes = withTicks(await ctx.get(Workspace, { workspace }), "make")!;
			const { thing } = await makes.makeThing({ kind: ProjectDescription.name, name: "D", input: {} }, ctx);
			return thing as IdOf<typeof ProjectDescription>;
		});
	/** Writes the description as `who`, false where their role doesn't give Edit. */
	const write = (who: PagePerson, workspace: WorkspaceId, thing: IdOf<typeof ProjectDescription>, text: string) =>
		p.as(who, async (ctx) => {
			const edit = withTicks(await ctx.get(ProjectDescription.contract, { workspace, thing }), "edit");
			await edit?.set({ text }, ctx);
			return edit !== undefined;
		});

	assert.deepEqual(await told(all), { A: null, B: null });
	const ofA = await makeAt(a);
	assert.deepEqual(await told(all), { A: null, B: null }); // made, and still empty
	await write(p.owner, a, ofA, "  Adds subtitles. Send the video's full path.\n");
	const said = "Adds subtitles. Send the video's full path.";
	assert.deepEqual(await told(all), { A: said, B: null });
	for (const role of ["editor", "participant", "viewer"] as const)
		assert.deepEqual(await told((await p.connect(role, role, a)).client), { A: said });

	// One at Global is no project's, though Roam hands it down to all of them.
	const global = await p.as(
		p.owner,
		async (ctx) => (await ctx.get(Workspace, { workspace: PI_WORKSPACE })).info.value,
	);
	await write(p.owner, global.workspace, await makeAt(global.workspace), "Everything.");
	assert.deepEqual(await told(all), { A: said, B: null });

	// One per project, changed by its Editors alone, and short.
	await assert.rejects(makeAt(a));
	const reader = await someone(p.server, { name: "Reader", in: [a], role: "participant" }, BACKGROUND_CONTEXT);
	assert.equal(await write(reader, a, ofA, "Mine."), false);
	await assert.rejects(write(p.owner, a, ofA, "x".repeat(DESCRIPTION_MAX + 1)));
	const editor = await someone(p.server, { name: "Editor", in: [a], role: "editor" }, BACKGROUND_CONTEXT);
	assert.equal(await write(editor, a, ofA, "Cuts videos."), true);
	assert.deepEqual(await told(all), { A: "Cuts videos.", B: null });
});

it("lists the delegates for owners and lets go of one", async () => {
	p = await place(["ok"]);
	const { client, delegate } = await p.connect("Grok", "editor");
	const { project } = await client.call("create_project", { name: "Kept", folder: p.folder });
	await p.connect("One project", "viewer", project);
	const delegates = () =>
		p.as(p.owner, async (ctx) => until((await ctx.get(Delegates, {})).delegates, () => true, ctx));
	assert.deepEqual(
		(await delegates()).map((row) => [row.name, row.global, row.workspace === project, row.lastUsedAt > 0]),
		[
			["Grok", true, false, true],
			["One project", false, true, false],
		],
	);

	// Removed as a person, in All people: its token goes with it, and what it made stays.
	const person = (await delegates())[0]!.person;
	await p.as(p.owner, async (ctx) => (await ctx.get(AllPeople, {})).removePerson({ person }, ctx));
	assert.equal((await client.post("ping")).status, 401);
	assert.deepEqual(
		(await delegates()).map((row) => row.name),
		["One project"],
	);
	assert.ok(!(await delegates()).some((row) => row.delegate === delegate));
	const { client: next } = await p.connect("Next", "viewer");
	assert.deepEqual(
		(await next.call("list_projects")).projects.map((row: Json) => row.name),
		["Kept"],
	);

	// For owners alone.
	await assert.rejects(
		p.as(await someone(p.server, { name: "Reader" }, BACKGROUND_CONTEXT), async (ctx) => ctx.get(Delegates, {})),
	);
});

it("takes only a delegate's token, on its one route", async () => {
	p = await place(["ok"]);
	const { client, delegate, tokens } = await p.connect("Grok", "viewer");
	const token = tokens.access;
	const at = `http://127.0.0.1:${p.server.port}`;
	assert.equal((await mcp(p.server.port, undefined).post("tools/list")).status, 401);
	assert.equal(
		(await mcp(p.server.port, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`).post("tools/list")).status,
		401,
	);
	// An ordinary sign-in, the owner's own, is no delegate's token, nor is what only renews one.
	assert.equal((await mcp(p.server.port, tokens.refresh).post("tools/list")).status, 401);
	assert.equal((await mcp(p.server.port, p.server.token(p.owner)).post("tools/list")).status, 401);
	assert.equal((await fetch(`${at}/x/delegates`, { headers: { authorization: `Bearer ${token}` } })).status, 405);
	// The token opens nothing else of Roam's.
	const other = await fetch(`${at}/_pi-roam/signed-in`, { headers: { authorization: `Bearer ${token}` } });
	assert.equal(other.status, 401);

	assert.equal((await client.post("ping")).status, 200);
	const people = () =>
		p.as(p.owner, async (ctx) => {
			const { list } = await ctx.get(AllPeople, {});
			return (await until(list, () => true, ctx)).rows.map((row) => row.name);
		});
	assert.ok((await people()).includes("Grok"));
	await p.as(p.owner, async (ctx) => (await ctx.get(Delegates, {})).disconnect({ delegate }, ctx));
	assert.equal((await client.post("ping")).status, 401);
	assert.ok(!(await people()).includes("Grok"));
});
