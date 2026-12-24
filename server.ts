// The server side: the store, the owners' object, and the HTTP routes. An MCP request is authenticated as the
// delegate's own person, on that route alone, and every tool then holds Roam's objects as that person: Roam's roles
// decide, not this plugin.
import { AllPeople, contribute, defineFacet, forbidden, str, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import {
	Authenticators,
	admitOwner,
	Http,
	type HttpRequest,
	type HttpRoute,
	People,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { Delegates, ProjectDescription } from "./contract.ts";
import { oauthRoutes, unauthorized } from "./oauth.ts";
import { delegatesPlugin, MCP_PATH } from "./plugin.ts";
import { respond } from "./protocol.ts";
import { DelegateStore, serveDelegateStore } from "./store.ts";

/** Roam keeps it, checks who reads and writes it, and removes it with its project. */
const DescriptionValue = delegatesPlugin.thingValue(ProjectDescription, "description-text", {
	version: 1,
	schema: str(),
	empty: "",
});

export default defineFacet((host) => {
	serveDelegateStore(host);

	thingServer(host, ProjectDescription, {
		values: [DescriptionValue],
		implement: ({ thing, self }) => {
			const value = DescriptionValue.at(self, thing);
			return {
				text: () => value.value,
				set: ({ text }, ctx) => value.update(() => text, ctx),
			};
		},
	});

	host.serve(
		Delegates,
		(_params, _principal, _admitted, self) => {
			const store = self.get(DelegateStore, {});
			const people = self.get(People, {});
			return {
				delegates: store.delegates,
				connect: async ({ name, workspace, role }, ctx) => {
					// Held as the owner who asks: Share there gives the role, as by hand.
					const here = await ctx.get(Workspace, { workspace });
					const share = withTicks(here, "share");
					if (share === undefined) throw forbidden("delegates: you may not share this place");
					const madeBy = { kind: "plugin", plugin: delegatesPlugin.name, name } as const;
					const person = await people.createPerson({ name, madeBy }, ctx);
					try {
						await share.setRole({ party: { kind: "person", person }, role }, ctx);
						const global = here.info.value.parent === null;
						const delegate = await store.add({ name, person, workspace, global }, ctx);
						return { delegate, code: await store.pair({ delegate }, ctx) };
					} catch (error) {
						// No person stays behind that no agent can sign in as.
						await (await ctx.get(AllPeople, {})).removePerson({ person }, ctx);
						throw error;
					}
				},
				renew: async ({ delegate }, ctx) => ({ delegate, code: await store.pair({ delegate }, ctx) }),
				disconnect: async ({ delegate }, ctx) => {
					const person = await store.remove({ delegate }, ctx);
					if (person !== null) await (await ctx.get(AllPeople, {})).removePerson({ person }, ctx);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);

	contribute(host, delegatesPlugin.id("http"), (self) => {
		const store = self.get(DelegateStore, {});
		const people = self.get(People, {});
		// Only what this authenticator signed in may use the route: an ordinary sign-in is no delegate.
		const delegates = new WeakSet<HttpRequest>();
		self.contribute(Authenticators, async (request, ctx) => {
			const token = tokenOf(request);
			if (token === undefined) return undefined;
			const person = await store.authenticate({ token }, ctx);
			if (person === null) return undefined;
			const named = await people.named({ person }, ctx);
			if (named === null) return undefined;
			delegates.add(request);
			return { kind: "person", ...named };
		});
		const post: HttpRoute = async (request, ctx) => {
			if (!delegates.has(request)) return unauthorized(request);
			return respond(request, ctx);
		};
		const noStream: HttpRoute = async () => ({ kind: "error", status: 405, headers: { Allow: "POST" } });
		self.contribute(Http, {
			routes: {
				...oauthRoutes,
				// Public, so that who is not signed in learns here where to do it.
				[`POST ${MCP_PATH}`]: { public: true, handler: post },
				[`GET ${MCP_PATH}`]: { public: true, handler: noStream },
			},
		});
	});
});

/** The request's access token: only on the one route, never through a relay that names someone else. */
function tokenOf(request: HttpRequest): string | undefined {
	if (request.method !== "POST" || request.path !== MCP_PATH || request.provenance.kind === "relayed")
		return undefined;
	return /^Bearer (dla_[A-Za-z0-9_-]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
}
