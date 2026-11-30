import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  isSecretReference,
  type SettingsSecretValue,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { generateLinkCode, linkCommand, removeLinkedUser } from "./TelegramSettings.logic";

export function TelegramSettingsRoute() {
  const { environment, scope } = useSettingsScope();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? `Reconnect ${scope.label} to set up Telegram.`
          : "Connect an environment to set up Telegram."}
      </p>
    );
  }
  return (
    <TelegramSettings key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function TelegramSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const telegram = useEnvironmentSettings(environmentId, (settings) => settings.telegram);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "link command" });
  const thread = useThreadShell(
    telegram.threadId === ""
      ? null
      : scopeThreadRef(environmentId, ThreadId.make(telegram.threadId)),
  );

  const tokenConfigured = typeof telegram.botToken === "string" && telegram.botToken !== "";
  const saveToken = (next: SettingsSecretValue) => updateSettings({ telegram: { botToken: next } });
  const command = linkCommand(telegram.linkCode);

  return (
    <SettingsPageContainer>
      <SettingsSection id="telegram" title="Telegram">
        <SettingsRow
          serverScoped
          {...searchableSetting("telegram-enabled")}
          settingKeys={["telegram"]}
          description={<T>Talk to your agents from Telegram while this computer is running.</T>}
          control={
            <Switch
              checked={telegram.enabled}
              onCheckedChange={(checked) =>
                updateSettings({ telegram: { enabled: Boolean(checked) } })
              }
              aria-label={gt("Telegram")}
            />
          }
        />
        <SettingsRow
          serverScoped
          {...searchableSetting("telegram-token")}
          settingKeys={["telegram"]}
          description={<T>Create a bot with @BotFather in Telegram and paste its token.</T>}
          control={
            <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-72">
              <SecretSourceInput
                id="telegram-token"
                aria-label={gt("Telegram bot token")}
                value={isSecretReference(telegram.botToken) ? telegram.botToken : ""}
                configured={tokenConfigured}
                environmentId={environmentId}
                sources={secretSources}
                onCommit={(next) => saveToken(next.trim())}
                onSecretChange={(secret) => saveToken(secret ?? "")}
                size="sm"
              />
              {tokenConfigured ? (
                <Button size="xs" variant="outline" onClick={() => saveToken("")}>
                  {gt("Clear")}
                </Button>
              ) : null}
            </div>
          }
        />
        <SettingsRow
          serverScoped
          {...searchableSetting("telegram-link")}
          settingKeys={["telegram"]}
          description={
            telegram.linkCode === "" ? (
              <T>Link your Telegram account so the bot answers you.</T>
            ) : (
              <span role="status">
                {gt("Send {command} to your bot in Telegram.", { command })}
              </span>
            )
          }
          control={
            telegram.linkCode === "" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite}
                onClick={() =>
                  updateSettings({
                    telegram: {
                      linkCode: generateLinkCode(
                        () => crypto.getRandomValues(new Uint32Array(1))[0] ?? 0,
                      ),
                    },
                  })
                }
              >
                {gt("Get link code")}
              </Button>
            ) : (
              <div className="flex items-center gap-1.5">
                <Button size="xs" variant="outline" onClick={() => copyToClipboard(command)}>
                  {isCopied ? gt("Copied") : gt("Copy")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => updateSettings({ telegram: { linkCode: "" } })}
                >
                  {gt("Cancel")}
                </Button>
              </div>
            )
          }
        />
        <SettingsRow
          serverScoped
          {...searchableSetting("telegram-linked-accounts")}
          settingKeys={["telegram"]}
          description={
            telegram.allowedUserIds.length === 0 ? <T>No one is linked yet.</T> : undefined
          }
        >
          {telegram.allowedUserIds.map((userId) => (
            <div key={userId} className="flex items-center justify-between gap-3 py-1.5 text-sm">
              <span className="font-mono">{userId}</span>
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite}
                onClick={() =>
                  updateSettings({
                    telegram: { allowedUserIds: removeLinkedUser(telegram.allowedUserIds, userId) },
                  })
                }
              >
                {gt("Remove")}
              </Button>
            </div>
          ))}
        </SettingsRow>
        <SettingsRow
          serverScoped
          {...searchableSetting("telegram-chat")}
          settingKeys={["telegram"]}
          description={
            telegram.threadId === "" ? (
              <T>Send /threads to your bot to choose which chat it talks to.</T>
            ) : (
              <span className="break-all">{thread?.title ?? telegram.threadId}</span>
            )
          }
          control={
            telegram.threadId === "" ? undefined : (
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite}
                onClick={() => updateSettings({ telegram: { threadId: "" } })}
              >
                {gt("Unlink chat")}
              </Button>
            )
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
