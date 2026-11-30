import { createFileRoute } from "@tanstack/react-router";

import { TelegramSettingsRoute } from "../components/settings/TelegramSettings";

export const Route = createFileRoute("/_chat/settings/telegram")({
  component: TelegramSettingsRoute,
});
