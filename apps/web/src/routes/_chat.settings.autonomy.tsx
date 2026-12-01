import { createFileRoute } from "@tanstack/react-router";

import { AutonomySettingsRoute } from "../components/settings/AutonomySettings";

export const Route = createFileRoute("/_chat/settings/autonomy")({
  component: AutonomySettingsRoute,
});
