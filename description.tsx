// A project's description on the page: its step in the project's "+ New", then its text among the project's settings.
import { Button, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	ErrorLine,
	type MakeProps,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { DESCRIPTION_MAX, type ProjectDescription } from "./contract.ts";
import { messages } from "./messages.ts";

const INFO = ["info"] as const;
export const DESCRIPTION_READ = ["text"] as const;

/** Nothing to fill in yet: Roam opens the made one, with its text. Roam offers it at every place, so others say no. */
export function DescriptionMake({ workspace, onState }: MakeProps<Record<never, never>>) {
	const { t } = useMessages(messages);
	const place = useWorkspace(workspace, INFO);
	const kind = place.kind === "ready" ? place.held.data.info.kind : undefined;
	useMakeState(
		onState,
		() =>
			kind === undefined
				? { kind: "waiting" }
				: kind === Project.name
					? { kind: "ready", input: {} }
					: { kind: "missing", line: t("descriptionPlace") },
		[kind, t],
	);
	return <RowNote>{t("descriptionNext")}</RowNote>;
}

export function DescriptionSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof ProjectDescription, typeof DESCRIPTION_READ>) {
	const { t } = useMessages(messages);
	const { text } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	/** What is typed and not saved yet; none: the field follows the saved text. */
	const [draft, setDraft] = useState<string>();
	const action = useAction(held);
	if (edit === undefined) return <Text>{text === "" ? t("descriptionNone") : text}</Text>;
	return (
		<Stack align="stretch" gap="medium">
			<TextArea
				aria-label={t("description")}
				data-project-description=""
				disabled={action.pending}
				maxLength={DESCRIPTION_MAX}
				onValueChange={(value: string) => setDraft(value === text ? undefined : value)}
				rows={6}
				value={draft ?? text}
			/>
			<RowNote>{t("descriptionWhat")}</RowNote>
			<ErrorLine text={action.error} />
			<Button
				data-project-description-save=""
				disabled={draft === undefined}
				onClick={() =>
					action.run(async (ctx) => {
						if (draft === undefined) return;
						await edit.set({ text: draft }, ctx);
						setDraft(undefined);
					})
				}
				pending={action.pending}
			>
				{t("save")}
			</Button>
		</Stack>
	);
}
