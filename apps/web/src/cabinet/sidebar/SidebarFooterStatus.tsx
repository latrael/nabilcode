import { useAtomValue } from "@effect/atom-react";
import type { CabinetState } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { GaugeIcon } from "lucide-react";

import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "~/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { usePowerFeatures } from "~/powerFeatures";
import { primaryServerProvidersAtom } from "~/state/server";
import { useCabinetState } from "../data/useCabinet";
import { nearestLimit } from "./nearLimit.logic";

const DOT_CLASS: Record<CabinetState | "unknown", string> = {
  connected: "bg-success",
  disconnected: "bg-warning",
  unauthorized: "bg-destructive",
  disabled: "bg-sidebar-muted-foreground/40",
  unknown: "bg-sidebar-muted-foreground/40",
};

/** Cabinet connection as a dot and a word; opens Settings > Cabinet. */
export function SidebarCabinetStatus() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const state = useCabinetState(usePrimaryEnvironmentId()) ?? "unknown";
  const label = {
    connected: gt("Cabinet connected"),
    disconnected: gt("Cabinet offline"),
    unauthorized: gt("Cabinet unauthorized"),
    disabled: gt("Cabinet off"),
    unknown: gt("Cabinet"),
  }[state];
  return (
    <SidebarMenuItem className="min-w-0 flex-1">
      <SidebarMenuButton
        size="sm"
        aria-label={label}
        onClick={() => {
          if (isMobile) setOpenMobile(false);
          void navigate({ to: "/settings/cabinet" });
        }}
      >
        <span aria-hidden className={cn("size-1.75 shrink-0 rounded-full", DOT_CLASS[state])} />
        <span>{gt("Cabinet")}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Appears only while a provider's usage window is at or past the warning threshold. */
export function SidebarUsageIndicator() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const providers = useAtomValue(primaryServerProvidersAtom);
  // The Usage page is a power feature; Providers settings shows the same windows.
  const powerFeatures = usePowerFeatures();
  const nowMinute = useNowMinute();
  const limit = nearestLimit(providers, Date.parse(`${nowMinute}:00Z`));
  if (limit === null) return null;
  const label = gt("{provider} {window}: {percent}% used", {
    provider: limit.providerName,
    window: limit.windowLabel,
    percent: limit.usedPercent,
  });
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              size="sm"
              aria-label={label}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void navigate({ to: powerFeatures ? "/usage" : "/settings/providers" });
              }}
            >
              <GaugeIcon aria-hidden />
              <span
                className={cn(
                  "tabular-nums",
                  limit.exhausted ? "text-destructive-foreground" : "text-warning-foreground",
                )}
              >{`${limit.usedPercent}%`}</span>
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}
