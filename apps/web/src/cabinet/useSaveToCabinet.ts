import type { CabinetCaptureInput, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cabinetEnvironment } from "~/state/cabinet";
import { useQuietThreadShell } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useCabinetState } from "./data/useCabinet";
import { buildLinkCapture, buildMessageCapture } from "./saveToCabinet.logic";

/** Saves chat content to Cabinet; `available` is false while Cabinet is off or unknown. */
export function useSaveToCabinet(
  environmentId: EnvironmentId | null,
  threadRef: ScopedThreadRef | null | undefined,
) {
  const gt = useGT();
  const state = useCabinetState(environmentId);
  const shell = useQuietThreadShell(threadRef ?? null);
  const projectId = shell?.projectId;
  const projectRef = useEnvironmentSettings(environmentId ?? ("" as EnvironmentId), (settings) =>
    projectId === undefined
      ? undefined
      : settings.projectSettingsOverrides[projectId]?.cabinetProjectRef,
  );
  const capture = useAtomCommand(cabinetEnvironment.capture, { reportFailure: false });

  const run = async (input: CabinetCaptureInput, successTitle: string, failureTitle: string) => {
    if (environmentId === null) return;
    const result = await capture({ environmentId, input });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: successTitle,
        description: result.value.item.title,
      });
    } else {
      toastManager.add({
        type: "error",
        title: failureTitle,
        description: formatEnvironmentQueryError(result.cause),
      });
    }
  };

  return {
    available: environmentId !== null && state !== null && state !== "disabled",
    saveMessage: (text: string) =>
      run(
        buildMessageCapture({ text, threadTitle: shell?.title, projectRef }),
        gt("Saved to Cabinet"),
        gt("Could not save to Cabinet"),
      ),
    saveLink: (url: string, linkText: string | null) =>
      run(
        buildLinkCapture({ url, linkText, projectRef }),
        gt("Saved link to Cabinet"),
        gt("Could not save link to Cabinet"),
      ),
  };
}
