// What an owner sees and does: this Pi's delegates (agents from outside it, over MCP), connecting one and
// disconnecting it. A delegate is a person of this Pi (it shows in Share and in All people), so its role decides what
// it may do.
import {
	arr,
	bool,
	EpochMs,
	method,
	NAME_MAX,
	nul,
	obj,
	oneOf,
	PersonId,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { delegatesPlugin } from "./plugin.ts";

/**
 * A delegate as its owners see it: `workspace`, where it was connected (`global`: at the top place, so everywhere).
 * `connection` is null until an agent signs in as it, then names the agent's host (`claude.ai`) and since when.
 * `lastUsedAt` is 0 until its first request.
 */
export const DelegateRow = obj({
	delegate: str(),
	name: str(),
	person: PersonId,
	workspace: WorkspaceId,
	global: bool(),
	connection: union([nul(), obj({ client: str(), since: EpochMs })]),
	createdAt: EpochMs,
	lastUsedAt: EpochMs,
});
export type DelegateRow = Static<typeof DelegateRow>;

/** Never Admin: Admin holds Share, and with it a delegate could widen its own access or let others in. */
export const DelegateRole = oneOf("viewer", "participant", "editor");
export type DelegateRole = Static<typeof DelegateRole>;

/** A delegate and the code its agent's sign-in page asks for: good once, for ten minutes. */
const Offer = obj({ delegate: str(), code: str() });

export const Delegates = delegatesPlugin.remote("access", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { delegates: arr(DelegateRow) },
	methods: {
		/** Makes a person named `name` with `role` at `workspace`, and a code that lets one agent sign in as them. */
		connect: method(obj({ name: str({ min: 1, max: NAME_MAX }), workspace: WorkspaceId, role: DelegateRole }), Offer),
		/** Another code for `delegate`, instead of its last one. Whoever is connected stays so until it is used. */
		renew: method(obj({ delegate: str() }), Offer),
		/** Ends the sign-in and removes the person. What it made stays. */
		disconnect: method(obj({ delegate: str() })),
	},
});
