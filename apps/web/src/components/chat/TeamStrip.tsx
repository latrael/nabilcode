import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";

import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { teamMemberStateLabel, teamMemberUsageText } from "./teamThread.logic";
import { useTeamThread } from "./useTeamThread";

const STATE_VARIANT = { working: "success", reserve: "warning", unknown: "secondary" } as const;

/** One chip per roster member in the Team thread's header; nothing anywhere else. */
export function TeamStrip(props: { environmentId: EnvironmentId; threadId: ThreadId }) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const team = useTeamThread(props.environmentId, props.threadId, providers);
  if (team === null) return null;
  return (
    <div
      aria-label="Team usage"
      className="hidden min-w-0 shrink items-center gap-1 overflow-hidden md:flex"
    >
      {team.usage.map((member) => (
        <Tooltip key={member.memberId}>
          <TooltipTrigger
            render={
              <Badge
                variant={STATE_VARIANT[member.state]}
                size="sm"
                tabIndex={0}
                aria-label={`${member.label}: ${teamMemberUsageText(member)} left, ${teamMemberStateLabel(member)}`}
              />
            }
          >
            <span className="truncate">@{member.memberId}</span>
            <span className="tabular-nums">{teamMemberUsageText(member)}</span>
            <span className="hidden opacity-70 xl:inline">{teamMemberStateLabel(member)}</span>
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            {member.label}: {teamMemberStateLabel(member)}
            {member.remainingPercent === null
              ? ", usage not reported"
              : `, ${member.remainingPercent}% left`}
            {member.direct === null
              ? ". Out of usage."
              : `. @${member.memberId} runs ${member.direct.model}.`}
          </TooltipPopup>
        </Tooltip>
      ))}
    </div>
  );
}
