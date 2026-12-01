import { useAtomValue } from "@effect/atom-react";
import {
  type AutonomySettings,
  type EnvironmentId,
  type ProviderInstanceId,
  TeamMemberRole,
} from "@t3tools/contracts";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { NO_PROVIDER_MODEL_SELECTION, providerInstanceEntriesFor } from "../../providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { TEAM_ROLE_LABELS } from "./TeamSettings.logic";

type UpdateSettings = ReturnType<typeof useUpdateEnvironmentSettings>;

const QUIET_TIME_FIELDS = [
  { key: "start", label: "Quiet hours start" },
  { key: "end", label: "Quiet hours end" },
] as const;

const PROVIDER_CAPS_PATH = "autonomy.dailyProviderRunCaps";
const ROLE_CAPS_PATH = "autonomy.dailyRoleRunCaps";

const SHELL_APPROVALS = [
  { key: "pushDefaultBranch", label: "Push to the default branch" },
  { key: "mergePullRequest", label: "Merge a pull request" },
  { key: "forcePush", label: "Force push" },
  { key: "deleteOutsideWorkspace", label: "Force-delete outside the workspace" },
  { key: "sendMessage", label: "Send email or messages" },
] as const;

export function AutonomyPolicySettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const { quietHours, quietHoursModels, shellApprovals } = settings.autonomy;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const modelOptions = getCustomModelOptionsByInstance(settings, providers);
  const [modelsDraft, setModelsDraft] = useState<AutonomySettings["quietHoursModels"] | null>(null);
  const [savingModels, setSavingModels] = useState(false);
  const models = modelsDraft ?? quietHoursModels;
  const activeModel = models[0] ?? NO_PROVIDER_MODEL_SELECTION;

  const toggleModel = (instanceId: ProviderInstanceId, model: string) => {
    const matches = (entry: (typeof models)[number]) =>
      entry.instanceId === instanceId && entry.model === model;
    setModelsDraft((draft) => {
      const previous = draft ?? quietHoursModels;
      return previous.some(matches)
        ? previous.filter((entry) => !matches(entry))
        : [...previous, { instanceId, model }];
    });
  };

  const saveModels = () => {
    setSavingModels(true);
    updateSettings(
      { autonomy: { quietHoursModels: models } },
      {
        onFailed: () => setSavingModels(false),
        onSaved: () => {
          setModelsDraft(null);
          setSavingModels(false);
        },
      },
    );
  };

  return (
    <>
      <SettingsSection {...searchableSetting("autonomy-shell-approvals")}>
        {SHELL_APPROVALS.map(({ key, label }) => (
          <SettingsRow
            key={key}
            serverScoped
            title={label}
            managedPaths={[`autonomy.shellApprovals.${key}`]}
            control={
              <Switch
                aria-label={label}
                checked={shellApprovals[key]}
                onCheckedChange={(enabled) =>
                  updateSettings({ autonomy: { shellApprovals: { [key]: enabled } } })
                }
              />
            }
          />
        ))}
      </SettingsSection>
      <SettingsSection title="Quiet hours">
        <SettingsRow
          serverScoped
          {...searchableSetting("autonomy-quiet-hours")}
          title="Enable quiet hours"
          managedPaths={["autonomy.quietHours.enabled"]}
          description="Uses the environment's local time. Silences proactive Telegram messages during quiet hours."
          control={
            <Switch
              aria-label="Enable quiet hours"
              checked={quietHours.enabled}
              onCheckedChange={(enabled) =>
                updateSettings({ autonomy: { quietHours: { enabled } } })
              }
            />
          }
        />
        {QUIET_TIME_FIELDS.map(({ key, label }) => (
          <SettingsRow
            key={key}
            serverScoped
            title={label}
            managedPaths={[`autonomy.quietHours.${key}`]}
            control={
              <DraftInput
                nativeInput
                aria-label={label}
                type="time"
                size="sm"
                value={quietHours[key]}
                onCommit={(value) => {
                  if (value) updateSettings({ autonomy: { quietHours: { [key]: value } } });
                }}
              />
            }
          />
        ))}
        <SettingsRow
          serverScoped
          {...searchableSetting("autonomy-quiet-hours-models")}
          managedPaths={["autonomy.quietHoursModels"]}
          description="Choose the free or local models that can start unattended work during quiet hours. An empty list pauses unattended runs."
          control={
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="max-w-64 min-w-0">
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={activeModel.instanceId}
                  model={activeModel.model}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={modelOptions}
                  selectedModels={models}
                  onToggleModel={toggleModel}
                  onInstanceModelChange={toggleModel}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  triggerAriaLabel="Choose quiet-hours models"
                  disabled={savingModels || entries.length === 0}
                />
              </div>
              {models.length > 0 ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={savingModels}
                  onClick={() => setModelsDraft([])}
                >
                  Clear selection
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={modelsDraft === null || savingModels}
                onClick={saveModels}
              >
                Save models
              </Button>
            </div>
          }
        />
      </SettingsSection>
      <DailyRunLimits
        autonomy={settings.autonomy}
        providerEntries={entries}
        updateSettings={updateSettings}
      />
    </>
  );
}

function RunLimitInput({
  label,
  value,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly value: number | null;
  readonly onChange: (value: number | null) => void;
  readonly disabled: boolean;
}) {
  return (
    <div className="w-24">
      <Input
        nativeInput
        size="sm"
        type="number"
        min={0}
        step={1}
        placeholder="No limit"
        aria-label={`${label} daily run limit`}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => {
          const { value, valueAsNumber } = event.currentTarget;
          if (value === "") onChange(null);
          else if (Number.isSafeInteger(valueAsNumber) && valueAsNumber >= 0)
            onChange(valueAsNumber);
        }}
      />
    </div>
  );
}

function DailyRunLimits({
  autonomy,
  providerEntries,
  updateSettings,
}: {
  readonly autonomy: AutonomySettings;
  readonly providerEntries: ReturnType<typeof providerInstanceEntriesFor>;
  readonly updateSettings: UpdateSettings;
}) {
  const [providerDraft, setProviderDraft] = useState(new Map<ProviderInstanceId, number | null>());
  const [roleDraft, setRoleDraft] = useState(new Map<TeamMemberRole, number | null>());
  const [saving, setSaving] = useState(false);
  const providerLabels = new Map(
    providerEntries.map(({ instanceId, displayName }) => [instanceId, displayName]),
  );
  const providerCaps = new Map(
    autonomy.dailyProviderRunCaps
      .toReversed()
      .map(({ instanceId, maxRuns }) => [instanceId, maxRuns]),
  );
  const roleCaps = new Map(
    autonomy.dailyRoleRunCaps.toReversed().map(({ role, maxRuns }) => [role, maxRuns]),
  );
  for (const instanceId of providerCaps.keys()) {
    if (!providerLabels.has(instanceId)) providerLabels.set(instanceId, instanceId);
  }

  const save = () => {
    const providers = new Map([...providerCaps, ...providerDraft]);
    const roles = new Map([...roleCaps, ...roleDraft]);
    setSaving(true);
    updateSettings(
      {
        autonomy: {
          ...(providerDraft.size > 0
            ? {
                dailyProviderRunCaps: [...providers].flatMap(([instanceId, maxRuns]) =>
                  maxRuns === null ? [] : [{ instanceId, maxRuns }],
                ),
              }
            : {}),
          ...(roleDraft.size > 0
            ? {
                dailyRoleRunCaps: [...roles].flatMap(([role, maxRuns]) =>
                  maxRuns === null ? [] : [{ role, maxRuns }],
                ),
              }
            : {}),
        },
      },
      {
        onFailed: () => setSaving(false),
        onSaved: () => {
          setProviderDraft(new Map());
          setRoleDraft(new Map());
          setSaving(false);
        },
      },
    );
  };

  return (
    <SettingsSection {...searchableSetting("autonomy-daily-caps")}>
      <SettingsRow
        serverScoped
        title="Unattended runs"
        description="Limits reset at midnight in the environment's local time. Leave a field blank for no limit, or enter 0 to block new unattended runs."
        managedPaths={[
          ...(providerDraft.size > 0 ? [PROVIDER_CAPS_PATH] : []),
          ...(roleDraft.size > 0 ? [ROLE_CAPS_PATH] : []),
        ]}
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={saving || providerDraft.size + roleDraft.size === 0}
            onClick={save}
          >
            Save limits
          </Button>
        }
      />
      {[...providerLabels].map(([instanceId, label]) => (
        <SettingsRow
          key={instanceId}
          serverScoped
          title={label}
          managedPaths={[PROVIDER_CAPS_PATH]}
          control={
            <RunLimitInput
              label={label}
              disabled={saving}
              value={
                (providerDraft.has(instanceId)
                  ? providerDraft.get(instanceId)
                  : providerCaps.get(instanceId)) ?? null
              }
              onChange={(value) =>
                setProviderDraft((previous) => new Map(previous).set(instanceId, value))
              }
            />
          }
        />
      ))}
      {TeamMemberRole.literals
        .filter((role) => role !== "external")
        .map((role) => (
          <SettingsRow
            key={role}
            serverScoped
            title={TEAM_ROLE_LABELS[role]}
            managedPaths={[ROLE_CAPS_PATH]}
            control={
              <RunLimitInput
                label={TEAM_ROLE_LABELS[role]}
                disabled={saving}
                value={(roleDraft.has(role) ? roleDraft.get(role) : roleCaps.get(role)) ?? null}
                onChange={(value) => setRoleDraft((previous) => new Map(previous).set(role, value))}
              />
            }
          />
        ))}
    </SettingsSection>
  );
}
