// A throwaway Roam to point a real MCP client or a browser at: `node … test/demo.ts <file>` writes the address, a code
// for the client's sign-in and an invite link to <file> (0600) and runs until Ctrl+C or SIGTERM. Nothing of it is kept.
// The client's own description is read over the network, as in a real Roam.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PI_WORKSPACE, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { MCP_PATH } from "../plugin.ts";
import { place } from "./place.ts";

const out = process.argv[2];
if (out === undefined) throw new Error("name the file to write to");
const p = await place(["Hello from the demo session."]);
const skill = join(p.folder, ".agents", "skills", "demo-subtitles");
await mkdir(skill, { recursive: true });
await writeFile(
	join(skill, "SKILL.md"),
	"---\nname: demo-subtitles\ndescription: Make demo subtitles for a video.\n---\n\nDemo only.\n",
);
const { project, url } = await p.as(p.owner, async (ctx) => {
	const makes = withTicks(await ctx.get(Workspace, { workspace: PI_WORKSPACE }), "make")!;
	const input = { folder: p.folder };
	const made = await makes.makeWorkspace({ kind: Project.name, name: "Subtitles", input }, ctx);
	const share = withTicks(await ctx.get(Workspace, { workspace: made.workspace }), "share")!;
	const { url } = await share.invite({ note: "Browser agent", role: "editor", uses: 1 }, ctx);
	return { project: made.workspace, url };
});
const { code } = await p.offer("Demo agent", "editor");
const at = `http://127.0.0.1:${p.server.port}`;
await writeFile(out, JSON.stringify({ mcp: `${at}${MCP_PATH}`, code, project, invite: `${at}${url}` }), {
	mode: 0o600,
});
console.log(`demo Roam on ${at}`);
// The server's own work may not hold the process: this does, until it is told to end.
const alive = setInterval(() => {}, 60_000);
const end = async () => {
	clearInterval(alive);
	await p.close();
	console.log("demo Roam closed");
	process.exit(0);
};
process.once("SIGTERM", end);
process.once("SIGINT", end);
