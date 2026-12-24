// The page's texts, in English only for now: a Roam page in another language shows them in English too. What agents
// read (the tools and their answers) is in tools.ts, and the page an agent opens to sign in is in sign-in-page.ts.
import { delegatesPlugin } from "./plugin.ts";

/** English like the text around it: Roam's `formatTime` follows the page's language, which may be another one. */
const USED = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const messages = delegatesPlugin.messages({
	en: {
		title: "Delegates",
		none: "None",
		what: "Agents outside this Pi that run its projects and sessions for you over MCP. Each is a person here, and its role decides what it may do.",
		connect: "Connect a delegate",
		name: "Name",
		nameDefault: "Delegate",
		namePlaceholder: "What it is called here",
		where: "Where",
		choosePlace: "Choose a place",
		global: "Global",
		globalPick: "Global (every project)",
		role: "Role",
		viewer: "Viewer",
		participant: "Participant",
		editor: "Editor",
		admin: "Admin",
		viewerMay: "Reads projects, sessions and their answers.",
		participantMay: "Reads and messages sessions, stops them and answers their questions.",
		editorMay:
			"Runs projects and sessions: makes, messages, stops, renames, archives and restores them. In what it made, it may also give sessions the role Admin for a while.",
		risk: "Whoever can message a session can have it run commands on this computer. Give a delegate only the places it needs.",
		go: "Get a code",
		howTo: (name: string) => `Add this address to ${name} as an MCP server. It opens a page that asks for the code.`,
		address: "MCP address",
		code: "Code",
		codeOnce: "The code works once, for 10 minutes. Whoever enters it connects their agent, so keep it to yourself.",
		onlyHere: "This address works only on this computer.",
		addHost: "For an agent elsewhere, first add a host name that reaches this Pi, under Global → Public address.",
		copyAddress: "Copy the address",
		copyCode: "Copy the code",
		copied: "Copied",
		connected: (name: string, client: string) => `${name} is connected, from ${client}.`,
		done: "Done",
		roleIn: (role: string, place: string) => `${role} in ${place}`,
		noRole: "No role at its place any more",
		notConnected: "Not connected",
		from: (client: string) => `From ${client}`,
		neverUsed: "Never used",
		lastUsed: (time: number) => `Last used ${USED.format(time)}`,
		newCode: "New code",
		newCodeWhat:
			"If the agent lost its access, or another one should take its place, get a new code. Nothing changes until it is used.",
		disconnect: "Disconnect",
		disconnectAsk: (name: string) => `Disconnect ${name}?`,
		disconnectWhat: "It loses its access at once and leaves this Pi. What it made stays.",
		description: "Guide for delegates",
		descriptionWhat:
			"Delegates read this to decide when and how to use this project. Say what it does, what it needs from them and what they get back.",
		descriptionNext: "Delegates read this to decide when and how to use this project. You write it in the next step.",
		descriptionNone: "No guide yet",
		descriptionPlace: "Only a project can have a guide for delegates.",
		save: "Save",
		tickRead: "Read",
		tickEdit: "Edit",
	},
});
