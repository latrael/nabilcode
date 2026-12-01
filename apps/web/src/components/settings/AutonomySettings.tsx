import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type AutonomyAuditEntry,
  type AutonomyRespondInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatFullTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { AutonomyPolicySettings } from "./AutonomyPolicySettings";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

const AUDIT_STATUS = {
  pending: { label: "Pending", variant: "warning" },
  allowed: { label: "Approved", variant: "success" },
  denied: { label: "Denied", variant: "error" },
  expired: { label: "Expired", variant: "secondary" },
  succeeded: { label: "Succeeded", variant: "success" },
  failed: { label: "Failed", variant: "error" },
} as const satisfies Record<AutonomyAuditEntry["status"], { label: string; variant: string }>;

const RESOLVED_BY = {
  app: "App",
  telegram: "Telegram",
  setting: "Policy setting",
  timeout: "Timed out",
  restart: "Server restarted",
} satisfies Record<NonNullable<AutonomyAuditEntry["resolvedBy"]>, string>;

function PendingApprovalActions({
  environmentId,
  id,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
}) {
  const canRespond = useAtomValue(
    serverEnvironment.respondAutonomyApproval.permissionAtom(environmentId),
  );
  const respond = useAtomCommand(serverEnvironment.respondAutonomyApproval);
  const [submitting, setSubmitting] = useState(false);

  const decide = async (decision: AutonomyRespondInput["decision"]) => {
    setSubmitting(true);
    const result = await respond({ environmentId, input: { id, decision } });
    setSubmitting(false);
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: "Could not record the approval decision",
      });
    } else if (!result.value.answered) {
      toastManager.add({ type: "info", title: "This request was already answered or expired" });
    }
  };

  if (!canRespond) {
    return <span className="text-xs text-muted-foreground">Approval permission required</span>;
  }
  return (
    <div className="flex shrink-0 gap-2" aria-busy={submitting}>
      <Button size="xs" variant="outline" disabled={submitting} onClick={() => void decide("deny")}>
        Deny
      </Button>
      <Button size="xs" disabled={submitting} onClick={() => void decide("allow")}>
        Approve
      </Button>
    </div>
  );
}

function AuditRows({
  environmentId,
  entries,
}: {
  readonly environmentId: EnvironmentId;
  readonly entries: readonly AutonomyAuditEntry[];
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <ul className="divide-y divide-border/50">
      {entries.map((entry) => {
        const status = AUDIT_STATUS[entry.status];
        return (
          <li
            key={entry.id}
            className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5 sm:px-4"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="wrap-anywhere text-sm font-medium">{entry.summary}</p>
              {entry.target && entry.target !== entry.summary ? (
                <p className="wrap-anywhere text-xs text-muted-foreground">{entry.target}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <time dateTime={entry.createdAt}>
                  {formatFullTimestamp(entry.createdAt, timestampFormat)}
                </time>
                {entry.untrusted && <Badge variant="warning">Untrusted input</Badge>}
                {entry.resolvedBy && <span>{RESOLVED_BY[entry.resolvedBy]}</span>}
              </div>
            </div>
            {entry.status === "pending" ? (
              <PendingApprovalActions environmentId={environmentId} id={entry.id} />
            ) : (
              <Badge variant={status.variant}>{status.label}</Badge>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function AuditEmptyState({ text }: { readonly text: string }) {
  return <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">{text}</p>;
}

function AutonomyContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const audit = useAtomValue(serverEnvironment.autonomyAudit({ environmentId, input: {} }));
  const entries = AsyncResult.isSuccess(audit) ? audit.value.entries : [];
  const status = AsyncResult.isSuccess(audit)
    ? null
    : AsyncResult.isFailure(audit)
      ? "Could not load autonomy activity."
      : "Loading activity…";
  const pending = entries.filter((entry) => entry.status === "pending");
  const history = entries.filter((entry) => entry.status !== "pending");
  return (
    <>
      <SettingsSection {...searchableSetting("autonomy-approvals")}>
        {pending.length === 0 ? (
          <AuditEmptyState text={status ?? "No approvals waiting for you."} />
        ) : (
          <AuditRows environmentId={environmentId} entries={pending} />
        )}
      </SettingsSection>
      <AutonomyPolicySettings environmentId={environmentId} />
      <SettingsSection {...searchableSetting("autonomy-audit")}>
        {history.length === 0 ? (
          <AuditEmptyState text={status ?? "No activity yet."} />
        ) : (
          <AuditRows environmentId={environmentId} entries={history} />
        )}
      </SettingsSection>
    </>
  );
}

export function AutonomySettingsRoute() {
  const { environment, scope } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  if (!environmentId || scope.kind !== "environment") {
    return (
      <SettingsScopeNotice target="environment">
        Choose a connected environment to manage autonomy.
      </SettingsScopeNotice>
    );
  }
  return (
    <SettingsPageContainer key={environmentId}>
      {canRead ? (
        <AutonomyContent environmentId={environmentId} />
      ) : (
        <>
          <SettingsSection {...searchableSetting("autonomy-approvals")}>
            <AuditEmptyState text="This connection lacks permission to view autonomy activity." />
          </SettingsSection>
          <AutonomyPolicySettings environmentId={environmentId} />
        </>
      )}
    </SettingsPageContainer>
  );
}
