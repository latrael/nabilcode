import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { updateClientSettings } from "../../hooks/useSettings";
import { usePowerFeatures } from "../../powerFeatures";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  ADVANCED_LINKED_SETTINGS_PATHS,
  SETTINGS_SECTION_LABELS,
  searchableSetting,
} from "./settingsSearch";

export function AdvancedSettingsPanel() {
  const m = useMessages();
  const showPowerFeatures = usePowerFeatures();
  return (
    <SettingsPageContainer>
      <SettingsSection title="Advanced">
        <SettingsRow
          {...searchableSetting("show-power-features")}
          devicePreference
          description="Team, autonomy, dashboard, board, pull requests, usage, side chat, scheduled tasks, Gmail, Telegram and other power-user surfaces. Turning this off only hides them."
          control={
            <Switch
              checked={showPowerFeatures}
              onCheckedChange={(checked) =>
                void updateClientSettings({ showPowerFeatures: Boolean(checked) })
              }
              aria-label="Show power features"
            />
          }
        />
      </SettingsSection>
      {showPowerFeatures ? null : (
        <SettingsSection title="More settings">
          {ADVANCED_LINKED_SETTINGS_PATHS.map((to) => (
            <SettingsRow
              key={to}
              title={
                <Link to={to} className="underline-offset-2 hover:underline">
                  {m(SETTINGS_SECTION_LABELS[to])}
                </Link>
              }
            />
          ))}
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}
