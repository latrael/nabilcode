import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_GMAIL_FILTER, type EnvironmentId, plusAddress } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import {
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatFullTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { externalMemberSetup } from "./GmailSettings.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const CREDENTIALS_URL = "https://console.cloud.google.com/apis/credentials";

export function GmailSettingsRoute() {
  const { environment, scope } = useSettingsScope();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? `Reconnect ${scope.label} to set up Gmail.`
          : "Connect an environment to set up Gmail."}
      </p>
    );
  }
  return (
    <GmailSettings key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function GmailSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const gmail = useEnvironmentSettings(environmentId, (settings) => settings.gmail);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const statusResult = useAtomValue(serverEnvironment.gmailStatus({ environmentId, input: {} }));
  const status = AsyncResult.isSuccess(statusResult) ? statusResult.value : null;
  const canWrite = useAtomValue(serverEnvironment.connectGmail.permissionAtom(environmentId));
  const connect = useAtomCommand(serverEnvironment.connectGmail);
  const completeConnect = useAtomCommand(serverEnvironment.completeGmailConnect);
  const disconnect = useAtomCommand(serverEnvironment.disconnectGmail);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [busy, setBusy] = useState(false);
  const [redirect, setRedirect] = useState("");

  const secretSaved = gmail.clientSecret !== "";
  const clientReady = gmail.clientId !== "" && secretSaved;
  const account = status?.account ?? (gmail.account === "" ? null : gmail.account);

  const startConnect = async () => {
    // Reserve the tab before the round trip; browsers block opens after an await.
    const tab = window.desktopBridge ? null : window.open("", "_blank");
    if (tab) tab.opener = null;
    setBusy(true);
    const result = await connect({ environmentId, input: {} });
    setBusy(false);
    if (result._tag !== "Success") {
      tab?.close();
      toastManager.add({ type: "error", title: gt("Could not start the Gmail sign-in") });
      return;
    }
    if (tab) tab.location.href = result.value.authUrl;
    else await ensureLocalApi().shell.openExternal(result.value.authUrl);
  };

  const finishConnect = async () => {
    const result = await completeConnect({
      environmentId,
      input: { callbackUrl: redirect.trim() },
    });
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt("That address didn't finish the sign-in") });
      return;
    }
    setRedirect("");
  };

  const stopConnection = async () => {
    setBusy(true);
    const result = await disconnect({ environmentId, input: {} });
    setBusy(false);
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt("Could not disconnect Gmail") });
    }
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="gmail" title="Gmail">
        <SettingsRow
          serverScoped
          {...searchableSetting("gmail-client")}
          settingKeys={["gmail"]}
          description={
            <span className="space-y-1">
              <T>
                In Google Cloud, enable the Gmail API, set up the OAuth consent screen with yourself
                as a test user, then create an OAuth client of type Desktop app and paste its id and
                secret here.
              </T>{" "}
              <a className="underline" href={CREDENTIALS_URL} target="_blank" rel="noreferrer">
                {gt("Open Google Cloud credentials")}
              </a>
            </span>
          }
        >
          <div className="flex flex-col gap-2 py-1.5 sm:flex-row">
            <DraftInput
              className="w-full sm:w-72"
              size="sm"
              font="mono"
              value={gmail.clientId}
              onCommit={(next) => updateSettings({ gmail: { clientId: next.trim() } })}
              placeholder={gt("Client id")}
              spellCheck={false}
              disabled={!canWrite}
              aria-label={gt("Gmail OAuth client id")}
            />
            <div className="flex w-full items-center gap-1.5 sm:w-72">
              <DraftInput
                type="password"
                size="sm"
                value=""
                onCommit={(next) => {
                  if (next.trim() !== "") updateSettings({ gmail: { clientSecret: next.trim() } });
                }}
                placeholder={secretSaved ? gt("Secret saved") : gt("Client secret")}
                disabled={!canWrite}
                aria-label={gt("Gmail OAuth client secret")}
              />
              {secretSaved ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => updateSettings({ gmail: { clientSecret: "" } })}
                >
                  {gt("Clear")}
                </Button>
              ) : null}
            </div>
          </div>
        </SettingsRow>
        <SettingsRow
          serverScoped
          {...searchableSetting("gmail-account")}
          settingKeys={["gmail"]}
          description={
            <span role="status" className="block space-y-1">
              {account === null ? (
                status?.connecting ? (
                  <T>Waiting for Google. Finish signing in on the page that opened.</T>
                ) : (
                  <T>
                    Not connected. Agents can read, label and draft mail; sending waits for you.
                  </T>
                )
              ) : (
                <span className="block break-all">{gt("Connected as {account}", { account })}</span>
              )}
              {account !== null && status?.lastCheckedAt ? (
                <span className="block text-muted-foreground">
                  {gt("Inbox checked {time}", {
                    time: formatFullTimestamp(status.lastCheckedAt, timestampFormat),
                  })}
                </span>
              ) : null}
              {status?.problem ? (
                <span className="block text-destructive">{status.problem}</span>
              ) : null}
            </span>
          }
          control={
            account === null ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite || !clientReady || busy}
                onClick={() => void startConnect()}
              >
                {status?.connecting ? gt("Restart sign-in") : gt("Connect")}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite || busy}
                onClick={() => void stopConnection()}
              >
                {gt("Disconnect")}
              </Button>
            )
          }
        >
          {account === null && status?.connecting ? (
            <div className="flex flex-col gap-1.5 py-1.5 sm:flex-row sm:items-center">
              <span className="text-xs text-muted-foreground">
                <T>On another device, the last page won't load. Paste its address:</T>
              </span>
              <Input
                className="min-w-0 flex-1"
                size="sm"
                font="mono"
                value={redirect}
                onChange={(event) => setRedirect(event.target.value)}
                placeholder="http://127.0.0.1:…/auth/callback?…"
                spellCheck={false}
                aria-label={gt("Sign-in redirect address")}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={redirect.trim() === ""}
                onClick={() => void finishConnect()}
              >
                {gt("Finish")}
              </Button>
            </div>
          ) : null}
        </SettingsRow>
        <SettingsRow
          serverScoped
          {...searchableSetting("gmail-filter")}
          settingKeys={["gmail"]}
          description={
            <T>
              New inbox mail matching this Gmail search goes to the Team thread every few minutes,
              as untrusted input for the team to triage.
            </T>
          }
          control={
            <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-96">
              <DraftInput
                size="sm"
                font="mono"
                value={gmail.filter}
                onCommit={(next) => updateSettings({ gmail: { filter: next.trim() } })}
                spellCheck={false}
                disabled={!canWrite}
                aria-label={gt("Gmail filter")}
              />
              {gmail.filter === DEFAULT_GMAIL_FILTER ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => updateSettings({ gmail: { filter: DEFAULT_GMAIL_FILTER } })}
                >
                  {gt("Reset")}
                </Button>
              )}
            </div>
          }
        />
      </SettingsSection>
      <ExternalMembers environmentId={environmentId} account={account} canWrite={canWrite} />
    </SettingsPageContainer>
  );
}

function ExternalMembers({
  environmentId,
  account,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly account: string | null;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const members = useEnvironmentSettings(environmentId, (settings) => settings.team.members);
  const statusEmail = useEnvironmentSettings(
    environmentId,
    (settings) => settings.gmail.teamStatusEmail,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "setup text" });
  const external = members.filter((member) => member.role === "external");

  return (
    <SettingsSection id="gmail-external" title="Team members by email">
      <SettingsRow
        serverScoped
        {...searchableSetting("gmail-external-members")}
        settingKeys={["gmail", "team"]}
        description={
          external.length === 0 ? (
            <T>
              Agents outside T3, such as Grok automations, can join the team by email. Add a member
              with the External role in Settings → Team.
            </T>
          ) : account === null ? (
            <T>Connect Gmail to give external members an address.</T>
          ) : (
            <T>
              The Lead emails work to your address with the member's tag in the subject. Results
              sent to the member's plus-address come back to the Team thread as untrusted input.
            </T>
          )
        }
      >
        {account === null
          ? null
          : external.map((member) => {
              const setup = externalMemberSetup(member.id, account);
              return (
                <div key={member.id} className="grid gap-1.5 py-1.5">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="break-all">
                      {member.label} · {plusAddress(account, member.id)}
                    </span>
                    <Button size="xs" variant="outline" onClick={() => copyToClipboard(setup)}>
                      {isCopied ? gt("Copied") : gt("Copy setup")}
                    </Button>
                  </div>
                  <pre className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
                    {setup}
                  </pre>
                </div>
              );
            })}
      </SettingsRow>
      <SettingsRow
        serverScoped
        {...searchableSetting("gmail-team-status")}
        settingKeys={["gmail"]}
        description={
          <T>
            Once a day, email external members the team's status, the context they can't read
            otherwise.
          </T>
        }
        control={
          <Switch
            checked={statusEmail}
            disabled={!canWrite}
            onCheckedChange={(checked) =>
              updateSettings({ gmail: { teamStatusEmail: Boolean(checked) } })
            }
            aria-label={gt("Daily team status email")}
          />
        }
      />
    </SettingsSection>
  );
}
