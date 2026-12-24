// The maker of the plugin's names. A module of its own that imports nothing of the plugin's.
import { plugin } from "@earendil-works/pi-roam/v1";

export const delegatesPlugin = plugin("kthkuang.delegates");

/**
 * Where delegates send their MCP requests; their sign-in is below it. Shorter than `delegatesPlugin.route()` makes it,
 * since people read and copy this address. Only a plugin named just `delegates` could want the same path. Every agent
 * keeps the address it signed in at, so changing it disconnects them all.
 */
export const MCP_PATH = "/x/delegates";
