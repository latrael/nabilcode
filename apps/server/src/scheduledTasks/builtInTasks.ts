import { ScheduledTaskId } from "@t3tools/contracts";

export const githubWatchTaskIds = {
  poll: ScheduledTaskId.make("builtin:github-watch:poll"),
  webhook: ScheduledTaskId.make("builtin:github-watch:webhook"),
  digest: ScheduledTaskId.make("builtin:github-watch:digest"),
};

const builtInIds: ReadonlySet<string> = new Set(Object.values(githubWatchTaskIds));

export const isBuiltInTask = (id: string) => builtInIds.has(id);
