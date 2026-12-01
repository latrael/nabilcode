import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { webhookAddress } from "@t3tools/client-runtime/webhook-address";
import { GitHubWatchInput, type EnvironmentId, type GitHubWatchStatus } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

const validInput = Schema.is(GitHubWatchInput);

export function GitHubWatchSettings({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const allowed = useAtomValue(
    serverEnvironment.configureGitHubWatch.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(
    allowed ? serverEnvironment.githubWatchLive({ environmentId, input: {} }) : null,
  );
  return (
    <SettingsSection title={label}>
      {query.error ? <SettingsRow title={query.error} /> : null}
      {query.data ? <GitHubWatchForm environmentId={environmentId} status={query.data} /> : null}
      {allowed && query.data === null && query.error === null ? (
        <SettingsRow title="Loading GitHub watch…" />
      ) : null}
      {!allowed ? (
        <SettingsRow title="GitHub watch requires permission to manage environment settings." />
      ) : null}
    </SettingsSection>
  );
}

function GitHubWatchForm({
  environmentId,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: GitHubWatchStatus;
}) {
  const configure = useAtomCommand(serverEnvironment.configureGitHubWatch);
  const [patch, setPatch] = useState<
    Partial<{
      enabled: boolean;
      repositories: string;
      interval: string;
      digestTime: string;
      webhookEnabled: boolean;
    }>
  >({});
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { config } = status;
  const enabled = patch.enabled ?? config.enabled;
  const repositories = patch.repositories ?? config.repositories.join("\n");
  const interval = patch.interval ?? String(config.intervalMinutes);
  const digestTime = patch.digestTime ?? config.digestTime;
  const webhookEnabled = patch.webhookEnabled ?? config.webhookEnabled;
  const httpBase = useEnvironmentHttpBaseUrl(environmentId);
  const endpoint = status.endpoint === null ? null : webhookAddress(status.endpoint, httpBase);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "webhook URL" });

  const save = async () => {
    setError(null);
    const input = {
      enabled,
      repositories: repositories.split(/[\s,]+/).filter(Boolean),
      intervalMinutes: Number(interval),
      digestTime,
      webhookEnabled,
      ...(secret.trim() === "" ? {} : { webhookSecret: secret.trim() }),
    };
    if (!validInput(input)) {
      setError(
        "Enter up to 20 repositories as owner/name, an interval from 1 to 1,440 minutes, and a digest time.",
      );
      return;
    }
    setSaving(true);
    const result = await configure({ environmentId, input }).finally(() => setSaving(false));
    if (result._tag === "Success") {
      setPatch({});
      setSecret("");
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <SettingsRow title="Enable watch" description="Send GitHub activity to the Team for triage.">
        <Switch
          aria-label="Enable watch"
          checked={enabled}
          disabled={saving}
          onCheckedChange={(enabled) => setPatch((current) => ({ ...current, enabled }))}
        />
      </SettingsRow>
      <fieldset disabled={saving} className="space-y-4">
        <label className="grid gap-1 text-sm">
          Repositories
          <Textarea
            placeholder="owner/name"
            value={repositories}
            onChange={(event) =>
              setPatch((current) => ({ ...current, repositories: event.target.value }))
            }
          />
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            Check interval (minutes)
            <Input
              type="number"
              min={1}
              max={1440}
              required
              value={interval}
              onChange={(event) =>
                setPatch((current) => ({ ...current, interval: event.target.value }))
              }
            />
          </label>
          <label className="grid gap-1 text-sm">
            Daily Telegram digest ({status.timeZone})
            <Input
              type="time"
              required
              value={digestTime}
              onChange={(event) =>
                setPatch((current) => ({ ...current, digestTime: event.target.value }))
              }
            />
          </label>
        </div>
        <SettingsRow
          title="Signed webhook"
          description="Trigger an early check when GitHub sends a delivery."
        >
          <Switch
            aria-label="Signed webhook"
            checked={webhookEnabled}
            onCheckedChange={(webhookEnabled) =>
              setPatch((current) => ({ ...current, webhookEnabled }))
            }
          />
        </SettingsRow>
        {webhookEnabled ? (
          <div className="space-y-2">
            <label className="grid gap-1 text-sm">
              GitHub webhook signing secret
              <Input
                type="password"
                autoComplete="new-password"
                placeholder={
                  status.endpoint?.hasSecret ? "Leave blank to keep the saved secret" : undefined
                }
                value={secret}
                maxLength={256}
                onChange={(event) => setSecret(event.target.value)}
              />
            </label>
            {endpoint ? (
              <>
                <div className="flex items-end gap-2">
                  <label className="grid min-w-0 flex-1 gap-1 text-sm">
                    Webhook URL
                    <Input
                      readOnly
                      value={endpoint.address}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!endpoint.copyable}
                    onClick={() => copyToClipboard(endpoint.address, undefined)}
                  >
                    {isCopied ? "Copied" : "Copy"}
                  </Button>
                </div>
                {endpoint.note ? (
                  <p className="text-sm text-muted-foreground">{endpoint.note}</p>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">The URL appears after you save.</p>
            )}
            {status.webhookPolicy ? (
              <p role="status" className="text-sm text-muted-foreground">
                {status.webhookPolicy}
              </p>
            ) : null}
          </div>
        ) : null}
        <Button type="submit" size="sm">
          {saving ? "Saving…" : "Save GitHub watch"}
        </Button>
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="space-y-1 text-sm text-muted-foreground" aria-live="polite">
        <p>{status.blocked ?? (config.enabled ? "GitHub watch is on." : "GitHub watch is off.")}</p>
        <JobStatus label="Poll" job={status.poll} />
        <JobStatus label="Digest" job={status.digest} />
        {config.webhookEnabled ? <JobStatus label="Webhook" job={status.webhook} /> : null}
      </div>
    </form>
  );
}

function JobStatus({
  label,
  job,
}: {
  readonly label: string;
  readonly job: GitHubWatchStatus["poll"];
}) {
  if (job === null || job.lastRunStatus === "never") return null;
  return (
    <p>
      {label} ·{" "}
      {job.lastRunError ??
        (job.lastRunStatus === "running"
          ? "Running"
          : job.lastRunStatus === "succeeded"
            ? "Succeeded"
            : "Failed")}
    </p>
  );
}
