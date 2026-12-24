// What an earlier version stored, opened by this one.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	arr,
	bool,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	EpochMs,
	type Facet,
	type Host,
	method,
	obj,
	openStore,
	PersonId,
	type PiRoamPrincipal,
	Server,
	type Static,
	sqliteBackend,
	str,
	until,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { delegatesPlugin } from "../plugin.ts";
import { DelegateStore, serveDelegateStore } from "../store.ts";

/** Version 1: a delegate had one fixed token. */
const RowV1 = obj({
	delegate: str(),
	name: str(),
	person: PersonId,
	workspace: WorkspaceId,
	global: bool(),
	hash: str(),
	createdAt: EpochMs,
	lastUsedAt: EpochMs,
});
const StoredV1 = delegatesPlugin.document("delegates", {
	version: 1,
	schema: obj({ delegates: arr(RowV1) }),
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ delegates: [] }),
});
const StoreV1 = delegatesPlugin.local("store", { version: 1, params: {}, members: { put: method(RowV1) } });
const facetV1 = defineFacet((host) => {
	host.serve(StoreV1, (_params, self) => {
		const stored = self.document(StoredV1);
		return {
			put: async (row, ctx) => {
				await stored.change((draft) => void draft.delegates.push(row), ctx);
				return null;
			},
		};
	});
});

/** A host on the store file at `path` with `facet` loaded, for `work`; closed after it. */
async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: delegatesPlugin.name, facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("keeps the delegates version 1 stored, to be connected again", async () => {
	const folder = await mkdtemp(join(tmpdir(), "delegates-store-"));
	const path = join(folder, "store.db");
	const { hash, ...kept }: Static<typeof RowV1> = {
		delegate: "abcdefghijklmnop",
		name: "Grok",
		person: "person-1" as PersonId,
		workspace: "workspace-1" as WorkspaceId,
		global: false,
		hash: "00",
		createdAt: 1 as EpochMs,
		lastUsedAt: 2 as EpochMs,
	};
	try {
		await on(path, facetV1, async (host) => {
			await (await host.get(StoreV1, {}, context)).put({ hash, ...kept }, context);
		});
		for (const _start of ["migrates", "reads what it migrated"])
			await on(path, defineFacet(serveDelegateStore), async (host) => {
				const store = await host.get(DelegateStore, {}, context);
				assert.deepEqual(await until(store.delegates, () => true, context), [{ ...kept, connection: null }]);
				assert.ok(await store.pair({ delegate: kept.delegate }, context));
			});
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});
