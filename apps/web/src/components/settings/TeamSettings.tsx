import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type TeamMember,
  type TeamMemberRole,
  type TeamTarget,
  ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import {
  TeamMemberRole as TeamMemberRoleSchema,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  getDefaultProviderInstanceModel,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentScope } from "../../state/session";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  buildSuggestedTeam,
  TEAM_ROLE_LABELS,
  teamHandleProblem,
  type TeamIssue,
  uniqueTeamHandle,
  validateTeam,
} from "./TeamSettings.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const isRole = (value: unknown): value is TeamMemberRole =>
  TeamMemberRoleSchema.literals.some((literal) => literal === value);

function describeIssue(issue: TeamIssue, labels: ReadonlyMap<string, string>): string {
  const name = "memberId" in issue ? (labels.get(issue.memberId) ?? issue.memberId) : "";
  switch (issue.kind) {
    case "handle-invalid":
      return `${name} needs a handle of lowercase letters, digits, - or _, starting with a letter.`;
    case "handle-duplicate":
      return `${name} shares its handle with another member.`;
    case "chain-empty":
      return `${name} needs at least one model.`;
    case "lead-count":
      return issue.count === 0
        ? "The team needs a Lead."
        : `The team has ${issue.count} Leads; it needs exactly one.`;
  }
}

export function TeamSettingsRoute() {
  const { environment, scope } = useSettingsScope();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? `Reconnect ${scope.label} to set up the team.`
          : "Connect an environment to set up the team."}
      </p>
    );
  }
  return <TeamSettings key={environment.environmentId} environmentId={environment.environmentId} />;
}

function TeamSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const settings = useEnvironmentSettings(environmentId);
  const { team } = settings;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const catalog = useEnvironmentProviders();
  const providers = catalog.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  const [missing, setMissing] = useState<ReadonlyArray<string>>([]);
  const navigate = useNavigate();
  const canCreateThread = useAtomValue(
    serverEnvironment.createTeamThread.permissionAtom(environmentId),
  );
  const createThread = useAtomCommand(serverEnvironment.createTeamThread);
  const [creating, setCreating] = useState(false);
  const teamThreadRef =
    team.threadId === "" ? null : scopeThreadRef(environmentId, ThreadId.make(team.threadId));
  const teamThread = useThreadShell(teamThreadRef);
  const openTeamThread = (threadId: string) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  const startTeamThread = async () => {
    setCreating(true);
    const result = await createThread({ environmentId, input: {} });
    setCreating(false);
    if (result._tag === "Success") openTeamThread(result.value.threadId);
  };

  const saveMembers = (members: ReadonlyArray<TeamMember>) =>
    updateSettings({ team: { members: [...members] } });
  const updateMember = (id: string, patch: Partial<TeamMember>) =>
    saveMembers(
      team.members.map((member) => (member.id === id ? { ...member, ...patch } : member)),
    );

  const issues = validateTeam(team.members);
  const labels = new Map(team.members.map((member) => [member.id, member.label]));

  const addSuggested = () => {
    const suggested = buildSuggestedTeam(
      providers,
      [...linkedEnvironments.keys()].map((id) => ({
        environmentId: id,
        providers: catalog.get(id) ?? EMPTY_SERVER_PROVIDERS,
      })),
    );
    setMissing(suggested.missing);
    if (suggested.members.length > 0) saveMembers(suggested.members);
  };
  const addMember = () => {
    const entries = providerInstanceEntriesFor(providers, settings, null);
    const entry = entries.find((candidate) => candidate.isAvailable !== false) ?? entries[0];
    const model = entry ? getDefaultProviderInstanceModel(providers, entry.instanceId) : undefined;
    if (!entry || !model) {
      toastManager.add({
        type: "error",
        title: "No model to start from",
        description: "Connect a provider first.",
      });
      return;
    }
    const id = uniqueTeamHandle(
      "member",
      team.members.map((member) => member.id),
    );
    saveMembers([
      ...team.members,
      {
        id,
        label: "New member",
        role: team.members.some((member) => member.role === "lead") ? "builder" : "lead",
        instructions: "",
        chain: [createModelSelection(entry.instanceId, model)],
        unattended: false,
      },
    ]);
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="team" title="Team">
        <SettingsRow
          serverScoped
          {...searchableSetting("team-reserve")}
          settingKeys={["team"]}
          description="Past this share of any usage window, the app stops choosing a model on its own and moves down the member's list. Models you pick directly still run until the window is full."
          control={
            <DraftInput
              className="w-full sm:w-24"
              size="sm"
              type="number"
              min={1}
              max={100}
              value={String(team.reservePercent)}
              disabled={!canWrite}
              onCommit={(next) => {
                const percent = Math.round(Number(next));
                if (Number.isFinite(percent) && percent >= 1 && percent <= 100)
                  updateSettings({ team: { reservePercent: percent } });
              }}
              aria-label="Usage reserve percent"
            />
          }
        />
        <SettingsRow
          serverScoped
          {...searchableSetting("team-thread")}
          settingKeys={["team"]}
          description={
            team.threadId === "" ? (
              "A General channel where the Lead runs in full access and hands work to members."
            ) : (
              <span className="break-all">{teamThread?.title ?? team.threadId}</span>
            )
          }
          control={
            team.threadId === "" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={
                  !canCreateThread ||
                  creating ||
                  !team.members.some((member) => member.role === "lead")
                }
                onClick={() => void startTeamThread()}
              >
                Create Team thread
              </Button>
            ) : (
              <div className="flex gap-2">
                <Button size="xs" variant="outline" onClick={() => openTeamThread(team.threadId)}>
                  Open
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => updateSettings({ team: { threadId: "" } })}
                >
                  Unlink
                </Button>
              </div>
            )
          }
        />
        <SettingsRow
          title="Suggested team"
          description={
            missing.length > 0
              ? `Added without: ${missing.join(", ")}. Connect those providers and add them by hand.`
              : "Lead on Claude Opus, Builder on Codex then Gemini 4 Neon, Research on Gemini, and Runner on local OpenCode models with Gemini as a fallback."
          }
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!canWrite || team.members.length > 0}
              onClick={addSuggested}
            >
              Add suggested team
            </Button>
          }
        />
        {team.members.length > 0 && issues.length > 0 ? (
          <div className="px-3 py-2 sm:px-4">
            <Alert variant="warning">
              <AlertDescription>
                {issues.map((issue) => describeIssue(issue, labels)).join(" ")}
              </AlertDescription>
            </Alert>
          </div>
        ) : null}
        {team.members.some((member) =>
          member.chain.some(
            (target) =>
              target.environmentId !== undefined && target.environmentId !== environmentId,
          ),
        ) ? (
          <div className="px-3 py-2 sm:px-4">
            <Alert variant="warning">
              <AlertDescription>
                Team handoffs to linked environments are pending. Assignments use available models
                on this environment.
              </AlertDescription>
            </Alert>
          </div>
        ) : null}
      </SettingsSection>
      {team.members.map((member) => (
        <MemberSection
          key={member.id}
          member={member}
          members={team.members}
          settings={settings}
          environmentId={environmentId}
          linkedEnvironments={linkedEnvironments}
          canWrite={canWrite}
          onChange={(patch) => updateMember(member.id, patch)}
          onRemove={() => saveMembers(team.members.filter((entry) => entry.id !== member.id))}
        />
      ))}
      <SettingsSection id="team-members" title="Members" hideTitle>
        <SettingsRow
          serverScoped
          {...searchableSetting("team-members")}
          settingKeys={["team"]}
          description="Each member has a role, instructions, and an ordered list of models. The first one with usage left is used."
          control={
            <Button size="xs" variant="outline" disabled={!canWrite} onClick={addMember}>
              <PlusIcon />
              Add member
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function MemberSection({
  member,
  members,
  settings,
  environmentId,
  linkedEnvironments,
  canWrite,
  onChange,
  onRemove,
}: {
  readonly member: TeamMember;
  readonly members: ReadonlyArray<TeamMember>;
  readonly settings: UnifiedSettings;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly canWrite: boolean;
  readonly onChange: (patch: Partial<TeamMember>) => void;
  readonly onRemove: () => void;
}) {
  const setChain = (chain: ReadonlyArray<TeamTarget>) => {
    const [first, ...rest] = chain;
    if (first) onChange({ chain: [first, ...rest] });
  };
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const defaultSelection = () => {
    const entry = entries[0];
    const model = entry ? getDefaultProviderInstanceModel(providers, entry.instanceId) : undefined;
    return entry && model ? createModelSelection(entry.instanceId, model) : undefined;
  };
  const addToChain = () => {
    const selection = defaultSelection();
    if (selection) setChain([...member.chain, selection]);
  };
  // An external member runs outside T3 and has no models; any other role needs one.
  const changeRole = (role: TeamMember["role"]) => {
    if (role === "external") return onChange({ role, chain: [] });
    if (member.chain.length > 0) return onChange({ role });
    const selection = defaultSelection();
    if (selection) onChange({ role, chain: [selection] });
    else
      toastManager.add({ type: "error", title: "Connect a provider to give this member a model" });
  };
  const saveHandle = (next: string) => {
    const handle = next.trim();
    if (handle === member.id) return;
    const problem = teamHandleProblem(handle, member.id, members);
    if (problem) {
      toastManager.add({
        type: "error",
        title: "Handle not saved",
        description:
          problem === "invalid"
            ? "Use lowercase letters, digits, - or _, starting with a letter."
            : "Another member already has that handle.",
      });
      return;
    }
    onChange({ id: handle });
  };

  return (
    <SettingsSection
      title={member.label}
      headerAction={
        <Button
          size="xs"
          variant="ghost-destructive"
          disabled={!canWrite}
          onClick={onRemove}
          aria-label={`Remove ${member.label}`}
        >
          <XIcon />
          Remove
        </Button>
      }
    >
      <SettingsRow
        title="Name"
        control={
          <DraftInput
            className="w-full sm:w-56"
            size="sm"
            value={member.label}
            disabled={!canWrite}
            onCommit={(next) => next.trim() && onChange({ label: next.trim() })}
            aria-label={`${member.label} name`}
          />
        }
      />
      <SettingsRow
        title="Handle"
        description="What you type after @ to reach this member."
        control={
          <DraftInput
            className="w-full sm:w-56"
            size="sm"
            font="mono"
            value={member.id}
            disabled={!canWrite}
            onCommit={saveHandle}
            spellCheck={false}
            aria-label={`${member.label} handle`}
          />
        }
      />
      <SettingsRow
        title="Role"
        control={
          <Select
            value={member.role}
            onValueChange={(value) => {
              if (isRole(value)) changeRole(value);
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-48"
              disabled={!canWrite}
              aria-label={`${member.label} role`}
            >
              <SelectValue>{TEAM_ROLE_LABELS[member.role]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {TeamMemberRoleSchema.literals.map((role) => (
                <SelectItem hideIndicator key={role} value={role}>
                  {TEAM_ROLE_LABELS[role]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Unattended"
        description="Lets the app pick this member for scheduled and background work with nobody watching."
        control={
          <Switch
            checked={member.unattended}
            disabled={!canWrite}
            onCheckedChange={(checked) => onChange({ unattended: Boolean(checked) })}
            aria-label={`${member.label} unattended`}
          />
        }
      />
      <div className="grid gap-1.5 px-3 py-3 sm:px-4">
        <label className="text-sm" htmlFor={`team-instructions-${member.id}`}>
          Instructions
        </label>
        <DraftTextarea
          id={`team-instructions-${member.id}`}
          value={member.instructions}
          disabled={!canWrite}
          onCommit={(instructions) => onChange({ instructions })}
        />
      </div>
      {member.role === "external" ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          Runs outside T3, such as a Grok automation. The Lead emails it work and its results come
          back by email. Set it up in Settings → Gmail.
        </p>
      ) : (
        <div className="grid gap-2 px-3 py-3 sm:px-4">
          <span className="text-sm">Models, in order</span>
          {member.chain.map((selection, index) => (
            <ChainEntry
              key={JSON.stringify([
                selection.environmentId,
                selection.instanceId,
                selection.model,
                member.chain
                  .slice(0, index)
                  .filter(
                    (earlier) =>
                      earlier.environmentId === selection.environmentId &&
                      earlier.instanceId === selection.instanceId &&
                      earlier.model === selection.model,
                  ).length,
              ])}
              index={index}
              selection={selection}
              count={member.chain.length}
              environmentId={environmentId}
              linkedEnvironments={linkedEnvironments}
              canWrite={canWrite}
              onChange={(next) =>
                setChain(member.chain.map((entry, position) => (position === index ? next : entry)))
              }
              onMove={(offset) => {
                const next = [...member.chain];
                const [moved] = next.splice(index, 1);
                if (moved) next.splice(index + offset, 0, moved);
                setChain(next);
              }}
              onRemove={() => setChain(member.chain.filter((_, position) => position !== index))}
            />
          ))}
          <div>
            <Button size="xs" variant="outline" disabled={!canWrite} onClick={addToChain}>
              <PlusIcon />
              Add model
            </Button>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}

function DraftTextarea({
  value,
  onCommit,
  ...rest
}: {
  readonly id: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState<{ readonly from: string; readonly text: string } | null>(null);
  const text = draft?.from === value ? draft.text : value;
  return (
    <Textarea
      {...rest}
      rows={3}
      value={text}
      onChange={(event) => setDraft({ from: value, text: event.target.value })}
      onBlur={() => {
        if (draft && draft.text !== value) onCommit(draft.text);
        setDraft(null);
      }}
    />
  );
}

function ChainEntry({
  index,
  count,
  selection,
  environmentId,
  linkedEnvironments,
  canWrite,
  onChange,
  onMove,
  onRemove,
}: {
  readonly index: number;
  readonly count: number;
  readonly selection: TeamTarget;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly canWrite: boolean;
  readonly onChange: (next: TeamTarget) => void;
  readonly onMove: (offset: -1 | 1) => void;
  readonly onRemove: () => void;
}) {
  const targetEnvironmentId = selection.environmentId ?? environmentId;
  const localTarget = targetEnvironmentId === environmentId;
  const catalog = useEnvironmentProviders();
  const settings = useEnvironmentSettings(targetEnvironmentId);
  const providers = catalog.get(targetEnvironmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const activeEntry = entries.find((entry) => entry.instanceId === selection.instanceId);
  const environmentNames = new Map(linkedEnvironments);
  environmentNames.set(environmentId, "This environment");
  if (!localTarget && !environmentNames.has(targetEnvironmentId)) {
    environmentNames.set(targetEnvironmentId, targetEnvironmentId);
  }
  const changeEnvironment = (next: EnvironmentId | null) => {
    if (!next || targetEnvironmentId === next) return;
    const provider = catalog
      .get(next)
      ?.find((provider) => provider.enabled && provider.models.length > 0);
    if (!provider) return;
    const model = getDefaultProviderInstanceModel(catalog.get(next) ?? [], provider.instanceId);
    if (model === undefined) return;
    onChange({
      ...createModelSelection(provider.instanceId, model),
      ...(next === environmentId ? {} : { environmentId: next }),
    });
  };
  const location = localTarget ? {} : { environmentId: targetEnvironmentId };
  const pickModel = (instanceId: ProviderInstanceId, model: string) =>
    onChange({ ...pickModelSelection(selection, instanceId, model), ...location });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="w-5 text-xs text-muted-foreground">{index + 1}.</span>
      {environmentNames.size > 1 ? (
        <Select value={targetEnvironmentId} onValueChange={changeEnvironment}>
          <SelectTrigger
            size="sm"
            disabled={!canWrite}
            aria-label={`Environment for model ${index + 1}`}
          >
            <SelectValue>{environmentNames.get(targetEnvironmentId)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {[...environmentNames].map(([id, label]) => (
              <SelectItem
                key={id}
                value={id}
                disabled={
                  id !== targetEnvironmentId &&
                  !catalog
                    .get(id)
                    ?.some((provider) => provider.enabled && provider.models.length > 0)
                }
              >
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      <ProviderModelPicker
        environmentId={targetEnvironmentId}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          selection.instanceId,
          selection.model,
        )}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        disabled={!canWrite || entries.length === 0}
        onInstanceModelChange={pickModel}
      />
      {activeEntry && canWrite ? (
        <TraitsPicker
          provider={activeEntry.driverKind}
          models={activeEntry.models}
          model={selection.model}
          modelOptions={selection.options ?? []}
          allowPromptInjectedEffort={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) =>
            onChange({
              ...createModelSelection(selection.instanceId, selection.model, options),
              ...location,
            })
          }
        />
      ) : null}
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={!canWrite || index === 0}
        onClick={() => onMove(-1)}
        aria-label="Move up"
      >
        <ArrowUpIcon />
      </Button>
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={!canWrite || index === count - 1}
        onClick={() => onMove(1)}
        aria-label="Move down"
      >
        <ArrowDownIcon />
      </Button>
      <Button
        size="xs"
        variant="ghost-destructive"
        disabled={!canWrite || count === 1}
        onClick={onRemove}
        aria-label="Remove model"
      >
        <XIcon />
      </Button>
    </div>
  );
}
