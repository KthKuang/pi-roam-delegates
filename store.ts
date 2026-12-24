// The delegates and how their agents sign in: one small document, plus what lives only minutes, in memory. A pairing
// code the owner passes on becomes an authorization code, and that a grant: tokens an agent renews by itself. Only
// hashes are kept. It checks no caller; what serves it does.
import { createHash, randomBytes } from "node:crypto";
import {
	arr,
	bool,
	EpochMs,
	epochNow,
	epochPlus,
	type FacetHost,
	int,
	invalid,
	method,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	hashToken,
	matchesHash,
	newToken,
	PersonsRemoved,
	type PersonsRemovedStep,
} from "@earendil-works/pi-roam/v1/server";
import { DelegateRow } from "./contract.ts";
import { delegatesPlugin } from "./plugin.ts";

/** One agent's sign-in as a delegate. A refresh token works once; `used` ones stay for `RETRY_MS`. */
const Grant = obj({
	grant: str(),
	client: str(),
	since: EpochMs,
	access: arr(obj({ hash: str(), expiresAt: EpochMs })),
	refresh: arr(obj({ hash: str(), expiresAt: EpochMs, used: bool() })),
});
type Grant = Static<typeof Grant>;

const Stored = delegatesPlugin.document("delegates", {
	version: 2,
	schema: obj({
		delegates: arr(
			obj({
				delegate: str(),
				name: str(),
				person: PersonId,
				workspace: WorkspaceId,
				global: bool(),
				grant: union([nul(), Grant]),
				createdAt: EpochMs,
				lastUsedAt: EpochMs,
			}),
		),
	}),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ delegates: [] }),
	// Version 1 kept the hash of one fixed token per delegate. Its people stay; each signs in anew, with a code.
	migrate: (old) => ({
		delegates: (old as { delegates: (Omit<Row, "grant"> & { hash: string })[] }).delegates.map(
			({ hash: _hash, ...row }) => ({ ...row, grant: null }),
		),
	}),
});
type Row = Omit<DelegateRow, "connection"> & { grant: Grant | null };

/** What an agent asked for on the sign-in page, and must show again for its tokens (`challenge`: PKCE, S256). */
const Asked = { client: str(), redirect: str(), challenge: str() };
const Tokens = obj({ access: str(), refresh: str(), seconds: int() });
type Tokens = Static<typeof Tokens>;

export const DelegateStore = delegatesPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		delegates: arr(DelegateRow),
		add: method(obj({ name: str(), person: PersonId, workspace: WorkspaceId, global: bool() }), str()),
		remove: method(obj({ delegate: str() }), union([PersonId, nul()])),
		/** A pairing code for `delegate`, instead of its last one. */
		pair: method(obj({ delegate: str() }), str()),
		/** Whether any pairing code waits to be used. */
		pairing: method(obj({}), bool()),
		/** Uses up a pairing code; answers an authorization code, null for a wrong or old one. */
		authorize: method(obj({ code: str(), ...Asked }), union([str(), nul()])),
		/** Uses up an authorization code; its grant replaces the delegate's last one. `redirect` may be left out. */
		exchange: method(
			obj({ code: str(), client: str(), redirect: union([str(), nul()]), verifier: str() }),
			union([Tokens, nul()]),
		),
		/** Uses up a refresh token. One used before, or unknown to its grant, ends the grant: it may be stolen. */
		refresh: method(obj({ token: str(), client: str() }), union([Tokens, nul()])),
		authenticate: method(obj({ token: str() }), union([PersonId, nul()])),
	},
});

const NEVER = 0 as EpochMs;
const TOUCH_MS = 60_000;
const PAIRING_MS = 10 * 60_000;
const CODE_MS = 60_000;
const ACCESS_MS = 60 * 60_000;
/** Unused this long, an agent is signed out. */
const REFRESH_MS = 90 * 24 * 60 * 60_000;
/** How long a used refresh token still works: an answer may get lost, and an agent may renew twice at once. */
const RETRY_MS = 60_000;
/** 12 random bytes naming the grant, then 32 secret ones, both base64url. No dot, so never a Roam sign-in's token. */
const ACCESS = /^dla_([A-Za-z0-9_-]{16})[A-Za-z0-9_-]{43}$/;
const REFRESH = /^dlr_([A-Za-z0-9_-]{16})[A-Za-z0-9_-]{43}$/;

/** No I, L, O or U, which are read or typed as others. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 60 random bits: too many to guess in ten minutes at any rate, so wrong ones need no counting. */
const newPairingCode = () =>
	[...randomBytes(12)].map((byte, at) => (at > 0 && at % 4 === 0 ? "-" : "") + LETTERS[byte % 32]).join("");
/** A pairing code as typed, as it was made. */
const plain = (code: string) =>
	code
		.toUpperCase()
		.replace(/[^0-9A-Z]/g, "")
		.replace(/O/g, "0")
		.replace(/[IL]/g, "1");

/** Things that work once and soon expire, kept by their secrets' hashes; a restart forgets them. */
class Once<T> {
	readonly #held = new Map<string, { readonly value: T; readonly expiresAt: EpochMs }>();
	readonly #ms: number;
	constructor(ms: number) {
		this.#ms = ms;
	}
	add(secret: string, value: T): void {
		this.#held.set(hashToken(secret), { value, expiresAt: epochPlus(epochNow(), this.#ms) });
	}
	take(secret: string): T | undefined {
		this.#prune();
		const hash = hashToken(secret);
		const found = this.#held.get(hash);
		this.#held.delete(hash);
		return found?.value;
	}
	drop(which: (value: T) => boolean): void {
		for (const [hash, { value }] of this.#held) if (which(value)) this.#held.delete(hash);
	}
	get waiting(): boolean {
		this.#prune();
		return this.#held.size > 0;
	}
	#prune(): void {
		for (const [hash, { expiresAt }] of this.#held) if (expiresAt <= epochNow()) this.#held.delete(hash);
	}
}

/** Adds a new pair of tokens to `grant` and drops the expired ones. */
function issue(grant: Grant): Tokens {
	const now = epochNow();
	const access = `dla_${grant.grant}${newToken()}`;
	const refresh = `dlr_${grant.grant}${newToken()}`;
	grant.access = grant.access.filter(({ expiresAt }) => expiresAt > now);
	grant.access.push({ hash: hashToken(access), expiresAt: epochPlus(now, ACCESS_MS) });
	grant.refresh = grant.refresh.filter(({ expiresAt }) => expiresAt > now);
	grant.refresh.push({ hash: hashToken(refresh), expiresAt: epochPlus(now, REFRESH_MS), used: false });
	return { access, refresh, seconds: ACCESS_MS / 1000 };
}

export function serveDelegateStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(DelegateStore, (_params, self) => {
		const stored = self.document(Stored);
		const pairings = new Once<string>(PAIRING_MS);
		const codes = new Once<{ delegate: string; client: string; redirect: string; challenge: string }>(CODE_MS);
		const forget: PersonsRemovedStep = async (persons, ctx) => {
			await stored.change((draft) => {
				draft.delegates = draft.delegates.filter((row) => !persons.includes(row.person));
			}, ctx);
		};
		self.contribute(PersonsRemoved, forget);
		const known = (delegate: string) => stored.value.delegates.some((row) => row.delegate === delegate);
		return {
			delegates: self.derive([stored], ([{ delegates }]) =>
				delegates.map(({ grant, ...shown }) => ({
					...shown,
					connection: grant === null ? null : { client: new URL(grant.client).host, since: grant.since },
				})),
			),
			add: async (made, ctx) => {
				const delegate = newToken(12);
				await stored.change((draft) => {
					draft.delegates.push({ delegate, ...made, grant: null, createdAt: epochNow(), lastUsedAt: NEVER });
				}, ctx);
				return delegate;
			},
			remove: async ({ delegate }, ctx) => {
				const person = stored.value.delegates.find((row) => row.delegate === delegate)?.person ?? null;
				if (person !== null)
					await stored.change((draft) => {
						draft.delegates = draft.delegates.filter((row) => row.delegate !== delegate);
					}, ctx);
				return person;
			},
			pair: async ({ delegate }) => {
				if (!known(delegate)) throw invalid("args", "delegates: no such delegate");
				const code = newPairingCode();
				pairings.drop((waiting) => waiting === delegate);
				pairings.add(plain(code), delegate);
				return code;
			},
			pairing: async () => pairings.waiting,
			authorize: async ({ code, ...asked }) => {
				const delegate = pairings.take(plain(code));
				if (delegate === undefined || !known(delegate)) return null;
				const next = newToken();
				codes.add(next, { delegate, ...asked });
				return next;
			},
			exchange: async ({ code, client, redirect, verifier }, ctx) => {
				const asked = codes.take(code);
				if (asked === undefined || asked.client !== client) return null;
				if (redirect !== null && redirect !== asked.redirect) return null;
				if (createHash("sha256").update(verifier).digest("base64url") !== asked.challenge) return null;
				return stored.change((draft) => {
					const row = draft.delegates.find((each) => each.delegate === asked.delegate);
					if (row === undefined) return null;
					const grant: Grant = { grant: newToken(12), client, since: epochNow(), access: [], refresh: [] };
					const tokens = issue(grant);
					row.grant = grant;
					return tokens;
				}, ctx);
			},
			refresh: async ({ token, client }, ctx) => {
				const named = REFRESH.exec(token)?.[1];
				if (named === undefined) return null;
				return stored.change((draft) => {
					const row = draft.delegates.find((each) => each.grant?.grant === named);
					const grant = row?.grant;
					if (row === undefined || !grant || grant.client !== client) return null;
					const now = epochNow();
					const held = grant.refresh.find((each) => each.expiresAt > now && matchesHash(token, each.hash));
					if (held === undefined) {
						row.grant = null;
						return null;
					}
					if (!held.used) {
						// The agent goes on from this one, so those next to it are left over from a retry.
						held.used = true;
						const until = epochPlus(now, RETRY_MS);
						for (const each of grant.refresh) if (each.expiresAt > until) each.expiresAt = until;
					}
					return issue(grant);
				}, ctx);
			},
			authenticate: async ({ token }, ctx) => {
				const named = ACCESS.exec(token)?.[1];
				const row = stored.value.delegates.find(({ grant }) => grant !== null && grant.grant === named);
				const now = epochNow();
				if (!row?.grant?.access.some((each) => each.expiresAt > now && matchesHash(token, each.hash))) return null;
				// At most once a minute, not at every request.
				if (now - row.lastUsedAt >= TOUCH_MS)
					await stored.change((draft) => {
						const held = draft.delegates.find((each) => each.delegate === row.delegate);
						if (held !== undefined) held.lastUsedAt = now;
					}, ctx);
				return row.person;
			},
		};
	});
}
