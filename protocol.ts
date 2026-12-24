// MCP over Streamable HTTP: one JSON-RPC message per POST, one JSON answer. No MCP sessions, no event stream.
// Two generations of clients on the one route, since some agents speak only one of them: a modern request names its
// version in its own `_meta`, a legacy client opens with `initialize`.
import {
	type Ctx,
	checkValue,
	isChordError,
	type JsonValue,
	PluginError,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { HttpFailure, type HttpRequest, type HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { offered, Refused, TOOLS } from "./tools.ts";

const MODERN = "2026-07-28";
// Agreed on by `initialize` alone, so no modern answer lists them.
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const SERVER_KEY = "io.modelcontextprotocol/serverInfo";
const SERVER = { name: "pi-roam-delegates", version: "0.1.0" };
const CAPABILITIES = { tools: {} };
const INSTRUCTIONS = [
	"Runs projects and sessions of a Pi Roam. A project is a folder on the owner's machine; a session in it has an",
	"agent that works there with the project's own skills and instructions.",
	"Start with list_projects and go by each project's description, where it has one. To have work done: create_session",
	"with a prompt, then get_session with wait_seconds until its state is no longer working. A session may ask something:",
	"see list_questions.",
].join(" ");
const NO_STORE = { "Cache-Control": "no-store" };
// The tools depend on the delegate's roles, which an owner may change at any time.
const UNCACHED = { ttlMs: 0, cacheScope: "private" };

type Id = string | number;
type Fields = Record<string, JsonValue>;
type Body = { result: Fields } | { error: { code: number; message: string; data?: Fields } };

const isObject = (value: JsonValue | undefined): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const answer = (id: Id | null, body: Body, status = 200): HttpResponse => ({
	kind: "json",
	status,
	headers: NO_STORE,
	value: { jsonrpc: "2.0", id, ...body },
});
const failure = (id: Id | null, code: number, message: string, status = 200, data?: Fields) =>
	answer(id, { error: { code, message, ...(data === undefined ? {} : { data }) } }, status);

export async function respond(request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
	let message: JsonValue;
	try {
		message = await request.json();
	} catch (error) {
		if (error instanceof HttpFailure && error.status === 413) return { kind: "error", status: 413 };
		return failure(null, -32700, "Parse error", 400);
	}
	if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string")
		return failure(null, -32600, "Invalid request", 400);
	const { id, method, params = {} } = message;
	// A notification never runs anything, whatever it names.
	if (id === undefined) return { kind: "html", status: 202, headers: NO_STORE, body: "" };
	if (typeof id !== "string" && typeof id !== "number") return failure(null, -32600, "Invalid id", 400);
	if (!isObject(params)) return failure(id, -32602, "Invalid params");
	const version = request.headers.get("mcp-protocol-version");
	const meta = isObject(params._meta) ? params._meta : {};
	if (meta[VERSION_KEY] !== undefined || version === MODERN) return modern(request, id, method, params, meta, ctx);
	if (version !== null && !LEGACY.includes(version)) return failure(id, -32600, "Unsupported protocol version", 400);

	switch (method) {
		case "initialize": {
			const asked = params.protocolVersion;
			return answer(id, {
				result: {
					protocolVersion: typeof asked === "string" && LEGACY.includes(asked) ? asked : LEGACY[0]!,
					capabilities: CAPABILITIES,
					serverInfo: SERVER,
					instructions: INSTRUCTIONS,
				},
			});
		}
		case "ping":
			return answer(id, { result: {} });
		case "tools/list":
			return answer(id, { result: { tools: await offered(ctx) } });
		case "tools/call":
			return answer(id, await call(params, ctx));
		default:
			return failure(id, -32601, "Method not found");
	}
}

async function modern(
	request: HttpRequest,
	id: Id,
	method: string,
	params: Fields,
	meta: Fields,
	ctx: Ctx,
): Promise<HttpResponse> {
	const version = meta[VERSION_KEY];
	if (typeof version !== "string") return failure(id, -32602, `Invalid params: _meta needs ${VERSION_KEY}`, 400);
	// What is between may route by the headers alone, so they must say what the body says.
	const header = (name: string) => request.headers.get(name);
	const mismatch = (name: string) => failure(id, -32020, `${name} is missing or differs from the body`, 400);
	if (header("mcp-protocol-version") !== version) return mismatch("MCP-Protocol-Version");
	if (version !== MODERN)
		return failure(id, -32022, "Unsupported protocol version", 400, { supported: [MODERN], requested: version });
	if (!isObject(meta[CAPABILITIES_KEY]))
		return failure(id, -32602, `Invalid params: _meta needs ${CAPABILITIES_KEY}`, 400);
	if (header("mcp-method") !== method) return mismatch("Mcp-Method");
	if (method === "tools/call" && decoded(header("mcp-name")) !== params.name) return mismatch("Mcp-Name");

	const complete = (result: Fields) =>
		answer(id, { result: { ...result, resultType: "complete", _meta: { [SERVER_KEY]: SERVER } } });
	switch (method) {
		case "server/discover":
			return complete({
				supportedVersions: [MODERN],
				capabilities: CAPABILITIES,
				instructions: INSTRUCTIONS,
				...UNCACHED,
			});
		case "tools/list":
			return complete({ tools: await offered(ctx), ...UNCACHED });
		case "tools/call": {
			const body = await call(params, ctx);
			return "result" in body ? complete(body.result) : answer(id, body);
		}
		default:
			return failure(id, -32601, "Method not found", 404);
	}
}

/** The name in an `Mcp-Name` header: one a header can't hold as it is comes wrapped in Base64. */
function decoded(header: string | null): string | null {
	const wrapped = /^=\?base64\?(.*)\?=$/.exec(header ?? "")?.[1];
	return wrapped === undefined ? header : Buffer.from(wrapped, "base64").toString();
}

async function call(params: Fields, ctx: Ctx): Promise<Body> {
	const { name, arguments: args = {} } = params;
	const tool = TOOLS.find((each) => each.name === name);
	if (tool === undefined) return { error: { code: -32602, message: "Unknown tool" } };
	const wrong = checkValue(tool.input, args);
	if (wrong !== undefined) return outcome(`Wrong arguments: ${JSON.stringify(wrong)}`, true);
	try {
		return outcome(await tool.run(args, ctx));
	} catch (error) {
		if (error instanceof Refused) return outcome(error.message, true);
		if (isChordError(error, "forbidden"))
			return outcome("Not allowed, or there is nothing with this id. Your role here decides what you may do.", true);
		// Another error may hold paths or people's words: its kind only.
		if (isChordError(error) || error instanceof PluginError) return outcome(`Refused: ${error.code}`, true);
		if (!ctx.abortSignal?.aborted) reportError("delegates", error, ctx);
		return outcome("This call failed on the server.", true);
	}
}

function outcome(value: JsonValue, isError = false): Body {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	return {
		result: {
			content: [{ type: "text", text }],
			...(isObject(value) ? { structuredContent: value } : {}),
			...(isError ? { isError } : {}),
		},
	};
}
