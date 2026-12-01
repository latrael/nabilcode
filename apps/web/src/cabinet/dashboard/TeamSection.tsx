import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { AsyncResult } from "effect/reactivity";

import { serverEnvironment } from "~/state/server";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "~/timestampFormat";

const EMPTY_TITLES: ReadonlyMap<string, string> = new Map();

/** What the team is doing, from the server's ledger. Shows nothing until a task runs or waits. */
export function TeamSection(props: {
  readonly environmentId: EnvironmentId;
  readonly nowMs: number;
  /** Project titles by `${environmentId}:${projectId}`. */
  readonly projectTitles?: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const router = useRouter();
  const result = useAtomValue(
    serverEnvironment.teamLedger({ environmentId: props.environmentId, input: {} }),
  );
  if (!AsyncResult.isSuccess(result)) return null;
  const { needsYou, inFlight } = result.value;
  if (needsYou.length === 0 && inFlight.length === 0) return null;
  const titles = props.projectTitles ?? EMPTY_TITLES;
  const open = (threadId: ThreadId) =>
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(props.environmentId, threadId)),
    });
  const row = (input: {
    readonly key: string;
    readonly threadId: ThreadId | null;
    readonly title: string;
    readonly detail: string;
  }) => {
    const body = (
      <>
        <span className="min-w-0 flex-1 truncate">{input.title}</span>
        <span className="max-w-[50%] shrink-0 truncate text-2xs text-muted-foreground">
          {input.detail}
        </span>
      </>
    );
    return (
      <li key={input.key}>
        {input.threadId === null ? (
          <div className="flex h-8 min-w-0 items-center gap-2 px-1 text-13">{body}</div>
        ) : (
          <button
            type="button"
            className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-13 outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
            onClick={() => open(input.threadId!)}
          >
            {body}
          </button>
        )}
      </li>
    );
  };
  return (
    <section
      aria-label={gt("Team")}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3 text-card-foreground"
    >
      <h2 className="text-sm font-semibold">{gt("Team")}</h2>
      {needsYou.length > 0 ? (
        <div className="flex flex-col">
          <h3 className="text-2xs font-medium text-muted-foreground">
            {gt("Needs you ({count})", { count: needsYou.length })}
          </h3>
          <ul className="-mx-1">
            {needsYou.map((entry) =>
              row({
                key: `need:${entry.threadId}`,
                threadId: entry.threadId,
                title: entry.title,
                detail: formatRelativeTimeLabel(entry.since, props.nowMs),
              }),
            )}
          </ul>
        </div>
      ) : null}
      {inFlight.length > 0 ? (
        <div className="flex flex-col">
          <h3 className="text-2xs font-medium text-muted-foreground">
            {gt("In flight ({count})", { count: inFlight.length })}
          </h3>
          <ul className="-mx-1">
            {inFlight.map((task) => {
              const project =
                task.projectId === null
                  ? undefined
                  : titles.get(`${props.environmentId}:${task.projectId}`);
              return row({
                key: `task:${task.taskId}`,
                threadId: task.threadId,
                title: task.title,
                detail: [
                  task.memberLabel,
                  task.environment === undefined
                    ? undefined
                    : gt("on {environment}", { environment: task.environment }),
                  project,
                  task.status === "queued" || task.startedAt === null
                    ? gt("queued")
                    : formatRelativeTimeLabel(task.startedAt, props.nowMs),
                ]
                  .filter((part) => part !== undefined)
                  .join(" · "),
              });
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
