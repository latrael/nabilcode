import { BookmarkPlusIcon } from "lucide-react";
import { memo, use } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { TimelineRowCtx } from "~/components/chat/timelineRowContext";
import { useSaveToCabinet } from "./useSaveToCabinet";

/** Message action that files the message in Cabinet; renders nothing while Cabinet is off. */
export const SaveToCabinetButton = memo(function SaveToCabinetButton({
  text,
}: {
  readonly text: string;
}) {
  const ctx = use(TimelineRowCtx);
  const cabinet = useSaveToCabinet(ctx.activeThreadEnvironmentId, ctx.threadRef);
  if (!cabinet.available || text.trim() === "") return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label="Save to Cabinet"
            onClick={() => void cabinet.saveMessage(text)}
          />
        }
      >
        <BookmarkPlusIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup>
        <p>Save to Cabinet</p>
      </TooltipPopup>
    </Tooltip>
  );
});
