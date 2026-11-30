import * as Effect from "effect/Effect";
import * as TeamHandoffService from "../../../team/TeamHandoffService.ts";
import * as TeamService from "../../../team/TeamService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { TeamToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(TeamToolkit, {
  t3_team_roster: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const team = yield* TeamService.TeamService;
      return yield* team.roster.pipe(
        Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) }),
      );
    }),
  ),
  t3_team_assign: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const handoffs = yield* TeamHandoffService.TeamHandoffService;
      return yield* handoffs.assign(scope, input);
    }),
  ),
});
