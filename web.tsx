// The page: a row for the owners under This Pi, and its texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { PiSettings } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";
import { delegatesPlugin } from "./plugin.ts";
import { DelegatesSettings } from "./settings.tsx";

export default defineFacet((_host, self) => {
	// After the built-in Plugins (10) and Policy (11).
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: delegatesPlugin.id("delegates"), order: 12, component: DelegatesSettings },
	]);
	self.contribute(Translations, messages.translations);
});
