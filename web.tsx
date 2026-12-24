// The page: a row for the owners under This Pi, each project's description, and the texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { DescriptionIcon, PiSettings, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ProjectDescription } from "./contract.ts";
import { DESCRIPTION_READ, DescriptionMake, DescriptionSettings } from "./description.tsx";
import { messages } from "./messages.ts";
import { delegatesPlugin } from "./plugin.ts";
import { DelegatesSettings } from "./settings.tsx";

export default defineFacet((_host, self) => {
	// After the built-in Plugins (10) and Policy (11).
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: delegatesPlugin.id("delegates"), order: 12, component: DelegatesSettings },
	]);
	thingPage(self, ProjectDescription, {
		title: messages.message("description"),
		icon: DescriptionIcon,
		views: [],
		configuration: true,
		make: { component: DescriptionMake },
		settings: { component: DescriptionSettings, read: DESCRIPTION_READ },
	});
	self.contribute(Translations, messages.translations);
});
