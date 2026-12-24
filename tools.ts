// The tools. Each holds Roam's own objects as the delegate's person, exactly as that person's page would, and does only
// what the role there gives. Left out until someone needs them: deleting, sharing and roles, terminals, plugins.
import {
	ArchivedList,
	AssistantEntry,
	type Ctx,
	described,
	editor,
	idOf,
	int,
	type JsonValue,
	type KindName,
	NAME_MAX,
	type NativeWatchable,
	NO_THING,
	obj,
	oneOf,
	opt,
	PI_WORKSPACE,
	participant,
	Question,
	Request,
	type RequestId,
	RequestInbox,
	type RolePlaceRow,
	RolePlaces,
	type Rung,
	reaches,
	type Schema,
	type SessionId,
	ShareList,
	type Static,
	SystemEntry,
	sessionOf,
	str,
	ThingsList,
	until,
	uuidv7,
	viewer,
	Workspace,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	ROOT_MAIN,
	type SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { ProjectDescription } from "./contract.ts";

/** A refusal in words the calling delegate may read. */
export class Refused extends Error {}

type Tool = {
	readonly name: string;
	readonly description: string;
	readonly input: Schema;
	readonly reads: boolean;
	/** Whether MCP clients should take care with it: many ask their user first. They decide by tool, never by arguments. */
	readonly destructive: boolean;
	/** The lowest role anywhere with which the tool can do something: below it, it isn't listed. */
	readonly needs: Rung;
	readonly run: (args: unknown, ctx: Ctx) => Promise<JsonValue>;
};

function tool<S extends Schema>(
	name: string,
	{
		needs,
		reads = false,
		destructive = false,
		input,
		...rest
	}: Pick<Tool, "description" | "needs"> & { reads?: boolean; destructive?: boolean; input: S },
	run: (args: Static<S>, ctx: Ctx) => Promise<JsonValue>,
): Tool {
	// Cast: the arguments were checked against `input` before the call.
	return { name, needs, reads, destructive, input, ...rest, run: (args, ctx) => run(args as Static<S>, ctx) };
}

const WAIT_MAX = 50;
const TEXT_MAX = 4_000;
const HOUR_MS = 3_600_000;
/** The type of a session's request for Admin. Its declaration (`AskElevation`) is exported to workers and pages only. */
const ADMIN_REQUEST = "pi.things.elevation";
const id = (what: string) => described(str({ min: 1, max: 200 }), what);
const Text = described(str({ min: 1, max: 100_000 }), "What to say to the session's agent.");
const Name = str({ min: 1, max: NAME_MAX });

export const TOOLS: readonly Tool[] = [
	tool(
		"list_projects",
		{
			description:
				"The projects you may see, with your role in each. `description`, where there is one, says what a project is for and how to ask for it.",
			needs: viewer,
			reads: true,
			input: obj({}),
		},
		async (_args, ctx) => {
			const rows = (await places(ctx)).filter((row) => row.kind === Project.name);
			return {
				projects: await Promise.all(
					rows.map(async (row) => ({
						...shownPlace(row, "project"),
						description: await descriptionOf(row.workspace, ctx),
					})),
				),
			};
		},
	),
	tool(
		"list_sessions",
		{
			description: "Sessions, the last active first. `attention` is working, needs-you, failed or none.",
			needs: viewer,
			reads: true,
			input: obj({
				project: opt(id("Only this project's sessions.")),
				archived: opt(described(oneOf("only"), "`only`: the archived ones instead.")),
			}),
		},
		async ({ project, archived }, ctx) => {
			if (archived === "only") {
				const under = (project ?? PI_WORKSPACE) as WorkspaceId;
				const held = await ctx.get(ArchivedList, { workspace: under, screen: uuidv7() });
				const { rows } = await first(held.list, ctx);
				return {
					sessions: rows
						.filter((row) => row.kind === SessionWorkspace.name)
						.map((row) => ({
							session: row.workspace,
							name: row.name,
							project: row.parent,
							archived_at: time(row.archivedAt),
						})),
				};
			}
			const rows = (await places(ctx)).filter(
				(row) =>
					row.kind === SessionWorkspace.name && (project === undefined || parentOf(row)?.workspace === project),
			);
			rows.sort((a, b) => (b.activity?.touchedAt ?? 0) - (a.activity?.touchedAt ?? 0));
			return { sessions: rows.map((row) => shownPlace(row, "session")) };
		},
	),
	tool(
		"create_project",
		{
			description: "Makes a project on a folder of the owner's machine. Its sessions start in that folder.",
			needs: editor,
			input: obj({
				name: Name,
				folder: described(str({ min: 1, max: 4096 }), "The folder's full path on the owner's machine."),
			}),
		},
		async ({ name, folder }, ctx) => {
			const project = await make(PI_WORKSPACE, Project.name, name, { folder }, ctx);
			await addOwners(project, ctx);
			return { project, name };
		},
	),
	tool(
		"create_session",
		{
			description:
				"Starts a session in a project and, with a prompt, sets its agent to work. Answers at once: follow it with get_session.",
			needs: editor,
			input: obj({ project: id("The project to start it in."), name: opt(Name), prompt: opt(Text) }),
		},
		async ({ project, name, prompt }, ctx) => {
			const input: JsonValue = name === undefined && prompt !== undefined ? { nameFromFirstMessage: true } : {};
			const made = await make(project as WorkspaceId, SessionWorkspace.name, name ?? "New session", input, ctx);
			if (prompt !== undefined) await say(made, prompt, "steer", undefined, ctx);
			return { session: made, state: prompt === undefined ? "idle" : "working" };
		},
	),
	tool(
		"send_message",
		{
			description: "Says something to a session's agent. An idle agent starts to work on it.",
			needs: participant,
			input: obj({
				session: id("The session."),
				text: Text,
				when_working: opt(
					described(
						oneOf("now", "after"),
						"To an agent at work: `now` (the default) at its next step, `after` once it is done.",
					),
				),
				request_id: opt(described(str({ min: 1, max: 100 }), "A retry with the same id is taken once.")),
			}),
		},
		async ({ session, text, when_working, request_id }, ctx) => {
			await say(session as WorkspaceId, text, when_working === "after" ? "followUp" : "steer", request_id, ctx);
			return { sent: true };
		},
	),
	tool(
		"get_session",
		{
			description:
				"A session's state and its agent's newest answer, or why it failed; with wait_seconds, once its agent stops working.",
			needs: viewer,
			reads: true,
			input: obj({
				session: id("The session."),
				wait_seconds: opt(
					described(
						int({ min: 0, max: WAIT_MAX }),
						"How long to wait while it works. Ask again if it still does.",
					),
				),
			}),
		},
		async ({ session, wait_seconds = 0 }, ctx) => {
			const { here, talk } = await conversation(session as WorkspaceId, ctx);
			const read = withTicks(talk, "read");
			if (read === undefined) throw new Refused("You may not read this session.");
			// Cast: Durable's own shape, sent as `unknown`.
			const viewOf = (value: unknown) => value as ConversationView | null;
			let view = viewOf(await first(read.view, ctx));
			if (wait_seconds > 0 && working(view)) {
				const deadline = AbortSignal.timeout(wait_seconds * 1000);
				const signal = ctx.abortSignal === undefined ? deadline : AbortSignal.any([ctx.abortSignal, deadline]);
				try {
					view = viewOf(await until(read.view, (now) => !working(viewOf(now)), withAbortSignal(signal, ctx)));
				} catch (error) {
					if (!deadline.aborted) throw error;
					view = viewOf(read.view.value);
				}
			}
			const { items } = await read.entries({ limit: 100, order: "descending" }, ctx);
			const failed = live(view)?.runFailure;
			const last = (items as EntryRecord[]).findLast((entry) => finalAnswer(entry) !== undefined); // a page's newest is last
			return {
				session,
				name: here.info.value.name,
				state: working(view)
					? "working"
					: failed === undefined
						? "idle"
						: failed.reason === "aborted"
							? "stopped"
							: "failed",
				...(failed === undefined
					? {}
					: {
							failure: failed.reason,
							failure_detail: failed.detail === undefined ? null : clipped(failed.detail),
						}),
				answer: last === undefined ? null : clipped(finalAnswer(last)!),
				questions: (await questions(ctx)).filter((question) => question.place === session),
			};
		},
	),
	tool(
		"read_session",
		{
			description: "A session's transcript, the newest entries last. Page back with `before`, the first entry's id.",
			needs: viewer,
			reads: true,
			input: obj({
				session: id("The session."),
				limit: opt(int({ min: 1, max: 100 })),
				before: opt(described(int({ min: 1 }), "Only entries older than this one.")),
			}),
		},
		async ({ session, limit = 20, before }, ctx) => {
			const { talk } = await conversation(session as WorkspaceId, ctx);
			const read = withTicks(talk, "read");
			if (read === undefined) throw new Refused("You may not read this session.");
			if (before === 1) return { entries: [], more: false };
			const query = {
				limit,
				order: "descending",
				...(before === undefined ? {} : { maxEntry: before - 1 }),
			} as const;
			const page = await read.entries(query as Parameters<typeof read.entries>[0], ctx);
			const entries = (page.items as EntryRecord[]).map(shownEntry).filter((entry) => entry !== undefined);
			return { entries, more: page.more };
		},
	),
	tool(
		"stop_session",
		{
			description: "Stops what a session's agent is doing now.",
			needs: participant,
			destructive: true,
			input: obj({ session: id("The session.") }),
		},
		async ({ session }, ctx) => {
			const stop = withTicks((await conversation(session as WorkspaceId, ctx)).talk, "stop");
			if (stop === undefined) throw new Refused("You may not stop this session.");
			await stop.abort(ctx);
			return { stopped: true };
		},
	),
	tool(
		"rename",
		{
			description: "Renames a project or a session.",
			needs: editor,
			input: obj({ id: id("The project or session."), name: Name }),
		},
		async ({ id: workspace, name }, ctx) => {
			const rename = withTicks(await ctx.get(Workspace, { workspace: workspace as WorkspaceId }), "rename");
			if (rename === undefined) throw new Refused("You may not rename this.");
			await rename.setName({ name }, ctx);
			return { id: workspace, name };
		},
	),
	tool(
		"archive",
		{
			description: "Puts a session or a project away with everything in it. restore brings it back.",
			needs: editor,
			destructive: true,
			input: obj({ id: id("The project or session.") }),
		},
		async ({ id: workspace }, ctx) => {
			const { parent } = (await ctx.get(Workspace, { workspace: workspace as WorkspaceId })).info.value;
			if (parent === null) throw new Refused("Only a project or a session can be archived.");
			return setArchived(parent, workspace as WorkspaceId, true, ctx);
		},
	),
	tool(
		"restore",
		{
			description: "Brings an archived session or project back.",
			needs: editor,
			input: obj({ id: id("The archived project or session.") }),
		},
		async ({ id: workspace }, ctx) => {
			const held = await ctx.get(ArchivedList, { workspace: PI_WORKSPACE, screen: uuidv7() });
			const row = (await first(held.list, ctx)).rows.find((each) => each.workspace === workspace);
			if (row === undefined) throw new Refused("Nothing archived has this id.");
			return setArchived(row.parent, row.workspace, false, ctx);
		},
	),
	tool(
		"list_questions",
		{
			description:
				"What sessions ask and wait for. `answer_with` names the tool that answers; where it is null, only a person can, in Roam.",
			needs: viewer,
			reads: true,
			input: obj({}),
		},
		async (_args, ctx) => ({ questions: await questions(ctx) }),
	),
	tool(
		"answer_question",
		{
			description: "Answers a session's question; where it offers choices, with one of them.",
			needs: participant,
			input: obj({ question: id("The question."), answer: described(str({ min: 1, max: 4_000 }), "The answer.") }),
		},
		async ({ question, answer }, ctx) => {
			const held = await ctx.get(Request, { request: question as RequestId });
			const row = await withTicks(held, "view")?.read({}, ctx);
			// Its own tool, so that a client told to always allow this one still asks about that.
			if (row?.type === ADMIN_REQUEST) throw new Refused("This asks for Admin: use decide_admin_request.");
			if (row?.type !== Question.name) throw new Refused("Only a person may decide this, in Roam.");
			const respond = withTicks(held, "respond");
			if (respond === undefined) throw new Refused("This question is not yours to answer.");
			await respond.answer({ answer: { text: answer } }, ctx);
			return { answered: true };
		},
	),
	tool(
		"decide_admin_request",
		{
			description:
				"Approves or declines a session's request for Admin. Until an approval ends, the session's agents may share that place and everything in it with other people, and change its instructions and tools. Ask your user before you approve.",
			// Who makes a session is Admin there, so an Editor gets these requests.
			needs: editor,
			destructive: true,
			input: obj({
				question: id("The request, from list_questions."),
				decision: oneOf("approve", "decline"),
				hours: opt(described(int({ min: 1, max: 24 }), "How long an approval lasts; 1 unless given.")),
			}),
		},
		async ({ question, decision, hours = 1 }, ctx) => {
			const held = await ctx.get(Request, { request: question as RequestId });
			const row = await withTicks(held, "view")?.read({}, ctx);
			if (row?.type !== ADMIN_REQUEST) throw new Refused("This is no request for Admin.");
			const respond = withTicks(held, "respond");
			if (respond === undefined) throw new Refused("This request is not yours to decide.");
			if (decision === "decline") {
				await respond.decline({}, ctx);
				return { approved: false, until: null };
			}
			const ends = Date.now() + hours * HOUR_MS;
			await respond.answer({ answer: { workspace: row.workspace, until: ends } }, ctx);
			return { approved: true, until: time(ends) };
		},
	),
];

/** The tools the delegate's highest role anywhere can use, as MCP lists them. */
export async function offered(ctx: Ctx): Promise<JsonValue[]> {
	const roles = (await places(ctx)).map((row) => row.role);
	return TOOLS.filter((each) => roles.some((role) => reaches(role, each.needs))).map(
		({ name, description, input, reads, destructive }) => ({
			name,
			description,
			// Cast: Chord's schemas are plain JSON Schema.
			inputSchema: input as unknown as JsonValue,
			annotations: {
				readOnlyHint: reads,
				destructiveHint: destructive,
				openWorldHint: false,
			},
		}),
	);
}

const first = <T>(source: NativeWatchable<T>, ctx: Ctx): Promise<T> => until(source, () => true, ctx);
const time = (at: number) => new Date(at).toISOString();
const clipped = (text: string) =>
	text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX)}\n[cut: ${text.length} characters]`;

/** Every place where the delegate has a role, each with its role, its path and its activity. */
async function places(ctx: Ctx): Promise<RolePlaceRow[]> {
	const all = { under: PI_WORKSPACE, kind: "", containers: false, makes: "", activity: true };
	return [...(await first((await ctx.get(RolePlaces, all)).list, ctx)).rows];
}

const parentOf = (row: RolePlaceRow) => row.path.at(-2);

function shownPlace(row: RolePlaceRow, what: "project" | "session"): Record<string, JsonValue> {
	const parent = parentOf(row);
	return {
		[what]: row.workspace,
		name: row.name,
		role: row.role,
		...(what === "session" && parent !== undefined ? { project: parent.workspace, project_name: parent.name } : {}),
		...(row.activity === undefined
			? {}
			: { attention: row.activity.attention, last_active: time(row.activity.touchedAt) }),
	};
}

/** What `project` says to delegates, null while it says nothing. */
async function descriptionOf(project: WorkspaceId, ctx: Ctx): Promise<string | null> {
	// `here`: one made at Global by mistake is no project's.
	const held = await ctx.get(ThingsList, { workspace: project, kind: ProjectDescription.name, from: "here" });
	const [row] = (await first(held.list, ctx)).rows;
	const thing = row && idOf(ProjectDescription, row);
	if (thing === undefined) return null;
	const read = withTicks(await ctx.get(ProjectDescription.contract, { workspace: project, thing }), "read");
	return read?.text.value.trim() || null;
}

async function make(at: WorkspaceId, kind: KindName, name: string, input: JsonValue, ctx: Ctx): Promise<WorkspaceId> {
	const here = await ctx.get(Workspace, { workspace: at });
	const makes = withTicks(here, "make");
	if (makes === undefined || !withTicks(here, "present")?.makes.value.includes(kind))
		throw new Refused("You may not make this here: it takes the role Editor.");
	return (await makes.makeWorkspace({ kind, name, input } as Parameters<typeof makes.makeWorkspace>[0], ctx))
		.workspace;
}

/**
 * Gives the Pi's owners the role Admin by name in a project the delegate made. They may do anything there already, but
 * Roam brings what its sessions ask only to people with a role of their own there: until then, to the delegate alone.
 */
async function addOwners(project: WorkspaceId, ctx: Ctx): Promise<void> {
	const share = withTicks(await ctx.get(Workspace, { workspace: project }), "share");
	const { rows } = await first((await ctx.get(ShareList, { workspace: project, thing: NO_THING })).list, ctx);
	for (const { owner, party } of rows) if (owner) await share?.setRole({ party, role: "admin" }, ctx);
}

async function setArchived(
	parent: WorkspaceId,
	workspace: WorkspaceId,
	archived: boolean,
	ctx: Ctx,
): Promise<JsonValue> {
	const move = withTicks(await ctx.get(Workspace, { workspace: parent }), "move");
	if (move === undefined) throw new Refused("You may not archive or restore here: it takes the role Editor.");
	return { id: workspace, ...(await move.archiveWorkspace({ workspace, archived }, ctx)) };
}

/** A session's place and its main conversation, held as the delegate's person. */
async function conversation(workspace: WorkspaceId, ctx: Ctx) {
	const here = await ctx.get(Workspace, { workspace });
	if (here.info.value.kind !== SessionWorkspace.name) throw new Refused("This id is no session's.");
	const present = withTicks(here, "present");
	const summary = present && ((await first(present.activity, ctx)).summary as SessionSummary | null);
	const session: SessionId = sessionOf(workspace);
	return { here, talk: await ctx.get(AgentConversation, { session, conversation: summary?.main ?? ROOT_MAIN }) };
}

async function say(
	at: WorkspaceId,
	text: string,
	whenBusy: "steer" | "followUp",
	requestId: string | undefined,
	ctx: Ctx,
) {
	const send = withTicks((await conversation(at, ctx)).talk, "send");
	if (send === undefined) throw new Refused("You may not write here: it takes the role Participant.");
	await send.submit({ parts: [text], whenBusy, requestId: requestId ?? uuidv7() }, ctx);
}

/** `detail` is the text that came with a failure, such as the model provider's own words. */
type Live = { readonly run?: unknown; readonly runFailure?: { readonly reason: string; readonly detail?: string } };
const live = (view: ConversationView | null) => view?.docs["pi.live"] as Live | undefined;

/** Whether the agent works, or is about to: a run, or an input still queued for one. */
function working(view: ConversationView | null): boolean {
	const queued = view?.docs["pi.inbox"] as { readonly items: readonly unknown[] } | undefined;
	return live(view)?.run !== undefined || (queued?.items.length ?? 0) > 0;
}

/** An assistant message that ended its run with words. */
function finalAnswer(entry: EntryRecord): string | undefined {
	const message = AssistantEntry.is(entry) ? entry.model?.[0] : undefined;
	if (message?.role !== "assistant" || message.stopReason !== "stop") return undefined;
	const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
	return text.trim() === "" ? undefined : text;
}

function shownEntry(entry: EntryRecord): JsonValue | undefined {
	const message = entry.model?.[0];
	if (message === undefined || SystemEntry.is(entry)) return undefined;
	const author = inputAuthor(entry);
	const all =
		typeof message.content === "string" ? [{ type: "text", text: message.content } as const] : message.content;
	// An input's first part names its sender for the model; `from` says it here.
	const parts = author === undefined ? all : all.slice(1);
	const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
	const calls = parts.flatMap((part) => (part.type === "toolCall" ? [part.name] : []));
	return {
		id: entry.id,
		from: author !== undefined && "name" in author ? author.name : message.role,
		text: clipped(text),
		...(calls.length === 0 ? {} : { tools: calls }),
	};
}

type Asked = {
	readonly question: string;
	readonly place: string;
	readonly place_name: string;
	readonly asks: string;
	readonly choices?: string[];
	readonly why: string;
	readonly answer_with: "answer_question" | "decide_admin_request" | null;
};

/** What waits for the delegate's person in the Inbox. */
async function questions(ctx: Ctx): Promise<Asked[]> {
	const { rows } = await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 100 }, ctx);
	return rows.map((row) => {
		const question = row.type === Question.name ? (row.input as Static<typeof Question.input>) : undefined;
		return {
			question: row.request,
			place: row.workspace,
			place_name: row.place,
			asks: question?.question ?? row.description,
			...(question?.choices === undefined ? {} : { choices: question.choices }),
			why: row.why,
			answer_with:
				question !== undefined ? "answer_question" : row.type === ADMIN_REQUEST ? "decide_admin_request" : null,
		};
	});
}
