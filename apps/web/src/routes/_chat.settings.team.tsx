import { createFileRoute } from "@tanstack/react-router";

import { TeamSettingsRoute } from "../components/settings/TeamSettings";

export const Route = createFileRoute("/_chat/settings/team")({
  component: TeamSettingsRoute,
});
