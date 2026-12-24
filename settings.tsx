// The owners' row under This Pi: how many delegates there are. It opens their list, each with its role now, and over it
// one of them, with New code and Disconnect, or the form that connects one. Both lead to a code, for the page the
// agent opens.
import { Button, CopyButton, Stack, Text } from "@earendil-works/elanor-react";
import { isLoopback, PI_WORKSPACE, PublicBase, type RolePlaceRow, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	ActionRow,
	AddIcon,
	ConfirmPopover,
	ErrorLine,
	type Held,
	InputRow,
	PickRow,
	RowList,
	RowNote,
	SheetFrame,
	SmartToyIcon,
	useAction,
	useHeld,
	useMessages,
	useRolePlaces,
	useSheet,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { usePersonRoles } from "@earendil-works/pi-roam/v1/web/kit";
import { useState } from "react";
import { agentAddress } from "./address.ts";
import { type DelegateRole, type DelegateRow, Delegates } from "./contract.ts";
import { messages } from "./messages.ts";

const READ = ["delegates"] as const;
const HOST = ["host"] as const;
type Holding = Held<typeof Delegates, typeof READ>;

/** The sheets: the list, and over it one of the delegates or the form. */
const LIST = "list";
const ONE = "one";
const CONNECT = "connect";

/** A code to pass on, for `delegate`; `before` is since when an agent was connected as it when the code was made. */
type Offer = { readonly delegate: string; readonly name: string; readonly code: string; readonly before?: number };

const ROLES = ["viewer", "participant", "editor"] as const;
const MAY = { viewer: "viewerMay", participant: "participantMay", editor: "editorMay" } as const;

export function DelegatesSettings() {
	const { t } = useMessages(messages);
	const hold = useHeld(Delegates, {}, READ);
	const sheet = useSheet();
	const [chosen, setChosen] = useState<string>();
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const { delegates } = hold.held.data;
	const one = delegates.find((row) => row.delegate === chosen);
	return (
		<>
			<ValueRow
				data={{ "data-delegates": "" }}
				Icon={SmartToyIcon}
				label={t("title")}
				onChoose={() => sheet.open(LIST)}
				value={delegates.length === 0 ? t("none") : String(delegates.length)}
			/>
			{sheet.isOpen(LIST) ? (
				<SheetFrame onClose={sheet.close} title={t("title")}>
					<Stack gap="medium">
						<RowNote>{t("what")}</RowNote>
						<RowList>
							{delegates.map((row) => (
								<Listed
									key={row.delegate}
									onChoose={() => {
										setChosen(row.delegate);
										sheet.open(ONE);
									}}
									row={row}
								/>
							))}
							<ActionRow
								data={{ "data-delegates-connect": "" }}
								Icon={AddIcon}
								label={t("connect")}
								onChoose={() => sheet.open(CONNECT)}
							/>
						</RowList>
					</Stack>
				</SheetFrame>
			) : null}
			{sheet.isOpen(CONNECT) ? (
				<SheetFrame onClose={sheet.close} title={t("connect")}>
					<Connect held={hold.held} onDone={sheet.close} />
				</SheetFrame>
			) : null}
			{sheet.isOpen(ONE) && one !== undefined ? (
				<SheetFrame onClose={sheet.close} title={one.name}>
					<One held={hold.held} onDone={sheet.close} row={one} />
				</SheetFrame>
			) : null}
		</>
	);
}

/** A delegate's role where it was connected, as it is now (Share may have changed it), who signed in, and when. */
function useStanding(row: DelegateRow): string {
	const { t } = useMessages(messages);
	const roles = usePersonRoles(row.person);
	const used = row.lastUsedAt === 0 ? t("neverUsed") : t("lastUsed", row.lastUsedAt);
	const agent = row.connection === null ? t("notConnected") : `${t("from", row.connection.client)} · ${used}`;
	if (roles.kind !== "ready") return agent;
	const at = roles.rows.find((each) => each.at === row.workspace);
	const role =
		at === undefined || at.role === "none"
			? t("noRole")
			: t("roleIn", t(at.role), row.global ? t("global") : at.place);
	return `${role} · ${agent}`;
}

function Listed({ row, onChoose }: { readonly row: DelegateRow; readonly onChoose: () => void }) {
	return (
		<ValueRow
			data={{ "data-delegate": row.delegate }}
			description={useStanding(row)}
			label={row.name}
			onChoose={onChoose}
		/>
	);
}

/** One delegate: a new code for its agent, or its end. */
function One({
	held,
	row,
	onDone,
}: {
	readonly held: Holding;
	readonly row: DelegateRow;
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const standing = useStanding(row);
	const [offer, setOffer] = useState<Offer>();
	const action = useAction(held);
	if (offer !== undefined) return <Code held={held} offer={offer} onDone={onDone} />;
	return (
		<Stack gap="medium">
			<Text>{standing}</Text>
			<RowNote>{t("newCodeWhat")}</RowNote>
			<ErrorLine text={action.error} />
			<Button
				data-delegates-renew=""
				hierarchy="secondary"
				onClick={() =>
					action.run(async (ctx) => {
						const made = await held.plain.renew({ delegate: row.delegate }, ctx);
						setOffer({ ...made, name: row.name, before: row.connection?.since });
					})
				}
				pending={action.pending}
			>
				{t("newCode")}
			</Button>
			<ConfirmPopover
				act={t("disconnect")}
				onConfirm={async (ctx) => {
					await held.plain.disconnect({ delegate: row.delegate }, ctx);
					onDone();
				}}
				text={t("disconnectWhat")}
				title={t("disconnectAsk", row.name)}
				trigger={
					<Button data-delegates-disconnect="" hierarchy="tertiary">
						{t("disconnect")}
					</Button>
				}
			/>
		</Stack>
	);
}

/** `name`, or with the first number that makes it one no delegate has. */
function freeName(name: string, delegates: readonly DelegateRow[]): string {
	const taken = new Set(delegates.map((row) => row.name));
	let free = name;
	for (let number = 2; taken.has(free); number++) free = `${name} ${number}`;
	return free;
}

/** The place a new delegate starts with: the newest project (ids are in the order they were made), else Global. */
function firstPlace(rows: readonly RolePlaceRow[]): WorkspaceId | undefined {
	const projects = rows.filter((row) => row.kind === Project.name).map((row) => row.workspace);
	return projects.sort().at(-1) ?? rows.find((row) => row.path.length < 2)?.workspace;
}

/** The form that connects a delegate, filled in from the start, then the code for its agent. */
function Connect({ held, onDone }: { readonly held: Holding; readonly onDone: () => void }) {
	const { t } = useMessages(messages);
	const places = useRolePlaces(PI_WORKSPACE, { containers: true });
	const [name, setName] = useState(() => freeName(t("nameDefault"), held.data.delegates));
	const [workspace, setWorkspace] = useState<WorkspaceId | "">("");
	// Set once, not derived: a project made meanwhile must not change what the owner is about to give.
	const first = places.kind === "ready" ? firstPlace(places.rows) : undefined;
	if (workspace === "" && first !== undefined) setWorkspace(first);
	const [role, setRole] = useState<DelegateRole>("editor");
	const [offer, setOffer] = useState<Offer>();
	const action = useAction(held);
	const called = name.trim();
	if (offer !== undefined) return <Code held={held} offer={offer} onDone={onDone} />;
	const options =
		places.kind !== "ready"
			? []
			: places.rows
					.map(({ workspace: value, path }) => ({
						value,
						label:
							path.length < 2
								? t("globalPick")
								: path
										.slice(1)
										.map((step) => step.name)
										.join(" › "),
						depth: path.length,
					}))
					.sort((a, b) => Math.min(a.depth, 2) - Math.min(b.depth, 2) || a.label.localeCompare(b.label));
	return (
		<Stack gap="medium">
			<RowList>
				<InputRow
					data={{ "data-delegates-name": "" }}
					label={t("name")}
					onChange={(text) => (action.pending ? undefined : setName(text))}
					placeholder={t("namePlaceholder")}
					value={name}
				/>
				<PickRow
					data={{ "data-delegates-where": workspace }}
					label={t("where")}
					onPick={setWorkspace}
					options={options}
					placeholder={t("choosePlace")}
					value={workspace}
				/>
				<PickRow
					data={{ "data-delegates-role": role }}
					label={t("role")}
					onPick={setRole}
					options={ROLES.map((value) => ({ value, label: t(value) }))}
					value={role}
				/>
			</RowList>
			<RowNote>{t(MAY[role])}</RowNote>
			{role === "viewer" ? null : <RowNote>{t("risk")}</RowNote>}
			<ErrorLine text={action.error} />
			<Button
				data-delegates-go=""
				disabled={called === "" || workspace === ""}
				onClick={() =>
					action.run(async (ctx) => {
						if (workspace === "") return;
						setOffer({ name: called, ...(await held.plain.connect({ name: called, workspace, role }, ctx)) });
					})
				}
				pending={action.pending}
			>
				{t("go")}
			</Button>
		</Stack>
	);
}

/** What the agent needs, kept only while this shows, then that it is in. */
function Code({ held, offer, onDone }: { readonly held: Holding; readonly offer: Offer; readonly onDone: () => void }) {
	const { t } = useMessages(messages);
	const base = useHeld(PublicBase, {}, HOST);
	const host = base.kind === "ready" ? base.held.data.host : undefined;
	// Undefined until Roam said whether it has a host name.
	const address = host === undefined ? undefined : agentAddress(host, location.href);
	const connection = held.data.delegates.find((row) => row.delegate === offer.delegate)?.connection;
	if (connection && connection.since !== offer.before)
		return (
			<Stack data-delegates-made="" gap="medium">
				<Text>{t("connected", offer.name, connection.client)}</Text>
				<Button onClick={onDone}>{t("done")}</Button>
			</Stack>
		);
	return (
		<Stack data-delegates-offer="" gap="medium">
			<RowNote>{t("howTo", offer.name)}</RowNote>
			<RowList>
				<ValueRow
					control={
						address == null ? null : (
							<CopyButton aria-label={t("copyAddress")} copiedLabel={t("copied")} value={address} />
						)
					}
					description={<code data-delegates-address="">{address}</code>}
					label={t("address")}
				/>
				<ValueRow
					control={<CopyButton aria-label={t("copyCode")} copiedLabel={t("copied")} value={offer.code} />}
					description={<code data-delegates-code="">{offer.code}</code>}
					label={t("code")}
				/>
			</RowList>
			<RowNote>
				{t("codeOnce")}
				{address != null && isLoopback(new URL(address)) ? ` ${t("onlyHere")}` : null}
			</RowNote>
			{host === null ? <RowNote>{t("addHost")}</RowNote> : null}
			<Button hierarchy="secondary" onClick={onDone}>
				{t("done")}
			</Button>
		</Stack>
	);
}
