import type { EnvironmentId, ServerProvider, ThreadId } from "@t3tools/contracts";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { deriveTeamThread, providersObservedAt } from "./teamThread.logic";

/** The Team thread's roster view from provider snapshots the client already holds. */
export function useTeamThread(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  providers: ReadonlyArray<ServerProvider>,
) {
  const team = useEnvironmentSettings(environmentId, (settings) => settings.team);
  return deriveTeamThread(team, threadId, providers, providersObservedAt(providers));
}
