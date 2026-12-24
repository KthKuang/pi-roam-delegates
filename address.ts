// The address the owner copies for an agent.
import { isLoopback } from "@earendil-works/pi-roam/v1";
import { MCP_PATH } from "./plugin.ts";

/**
 * Where an agent reaches the plugin: at `host`, the origin of the host name set under Public address. Never at a
 * relay's address (Radius), though Roam prefers it for links: a relay signs people in first, which an agent can't do.
 * Without a host name, at the page's own origin while that is this computer, for an agent on it, else nowhere (null).
 */
export function agentAddress(host: string | null, page: string): string | null {
	const origin = host ?? (isLoopback(new URL(page)) ? page : null);
	return origin === null ? null : new URL(MCP_PATH, origin).href;
}
