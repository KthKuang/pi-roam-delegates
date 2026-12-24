// A real Roam server for one case: the built-in plugins and this one, workers as processes, a model with a script.
import { cp, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type DelegateRole, Delegates } from "../contract.ts";
import { agent, describeAgent, type Tokens } from "./agent.ts";
import { type Mcp, mcp } from "./mcp.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * Copies the plugin to `to` as another Pi would have it, without `node_modules`: the Pi Roam installed there holds the
 * built-in plugins, and Roam refuses a plugin with another one inside.
 */
async function copyPlugin(to: string): Promise<void> {
	for (const name of await readdir(ROOT))
		if (name !== "node_modules" && !name.startsWith("."))
			await cp(join(ROOT, name), join(to, name), { recursive: true });
}

export type Place = {
	readonly server: TestServer;
	readonly owner: PagePerson;
	/** A folder of the case's own, for projects. */
	readonly folder: string;
	as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T>;
	/** Makes a delegate as the owner does in Settings; its id and the code for its agent. */
	offer(name: string, role: DelegateRole, workspace?: WorkspaceId): Promise<{ delegate: string; code: string }>;
	/** Makes one and signs an agent in as it; its client, its id and its tokens. */
	connect(
		name: string,
		role: DelegateRole,
		workspace?: WorkspaceId,
	): Promise<{ delegate: string; tokens: Tokens; client: Mcp }>;
	close(): Promise<void>;
};

export async function place(script: readonly string[]): Promise<Place> {
	const own = await realpath(await mkdtemp(join(tmpdir(), "delegates-")));
	const folder = join(own, "project");
	const plugin = join(own, "delegates");
	await mkdir(folder);
	await copyPlugin(plugin);
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER, plugin] }, context);
	const owner = await machineOwner(server, context);
	const as: Place["as"] = async (who, fn) => (await server.client(who, context)).root(fn, context);
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(server, { workspace: pi, by: owner, script }, context);
	// As the owner would in Settings: the model new sessions start with.
	await as(owner, async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: PI_WORKSPACE, kind: SessionDefaultsKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the defaults' row", ctx))).rows;
		const held = await ctx.get(SessionDefaultsKind.contract, {
			workspace: pi,
			thing: idOf(SessionDefaultsKind, row!)!,
		});
		await withTicks(held, "edit")!.setFields(
			{ model: { provider, model: ids.model("faux-1"), thinking: "off" } },
			ctx,
		);
	});
	const offer: Place["offer"] = (name, role, workspace = pi) =>
		as(owner, async (ctx) => (await ctx.get(Delegates, {})).connect({ name, workspace, role }, ctx));
	return {
		server,
		owner,
		folder,
		as,
		offer,
		connect: async (...asked) => {
			const { delegate, code } = await offer(...asked);
			describeAgent();
			const tokens = await agent(server.port).signIn(code);
			return { delegate, tokens, client: mcp(server.port, tokens.access) };
		},
		close: async () => {
			await server.close(context);
			await rm(own, { recursive: true, force: true });
		},
	};
}
