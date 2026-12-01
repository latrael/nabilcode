import { createFileRoute } from "@tanstack/react-router";

import { GmailSettingsRoute } from "../components/settings/GmailSettings";

export const Route = createFileRoute("/_chat/settings/gmail")({
  component: GmailSettingsRoute,
});
