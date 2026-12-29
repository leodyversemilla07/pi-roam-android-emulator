import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, plugin } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import { EmulatorPane } from "./pane.tsx";
import { androidEmulatorPlugin } from "./plugin.ts";

const EmulatorSide = plugin(androidEmulatorPlugin.name).sidePart<undefined>("pane");

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: EmulatorSide,
			title: messages.message("title"),
			icon: ComputerIcon,
			component: EmulatorPane,
		}),
	]);
});
