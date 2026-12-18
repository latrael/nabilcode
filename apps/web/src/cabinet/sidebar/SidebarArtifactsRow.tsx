import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LayoutGridIcon } from "lucide-react";

import { cn } from "~/lib/utils";

const ARTIFACTS_PATH = "/artifacts";

/** The Library group's one row. Renders nothing until the app has an `/artifacts` route. */
export function SidebarArtifactsRow(props: { readonly onNavigate: () => void }) {
  const gt = useGT();
  const router = useRouter();
  const active = useLocation({
    select: (location) => location.pathname.startsWith(ARTIFACTS_PATH),
  });
  if (!(ARTIFACTS_PATH in router.routesByPath)) return null;
  return (
    <div data-testid="cabinet-library">
      <div className="mx-1.5 flex h-7 items-center px-2 pt-2 text-xs font-semibold text-sidebar-muted-foreground">
        {gt("Library")}
      </div>
      <button
        type="button"
        data-sidebar-row="artifacts"
        aria-current={active ? "page" : undefined}
        className={cn(
          "mx-1.5 flex h-8 w-[calc(100%-0.75rem)] items-center gap-2 rounded-lg px-2.5 text-left text-13 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
          active
            ? "bg-sidebar-row-selected font-semibold text-sidebar-foreground ring-1 ring-inset ring-sidebar-foreground/8"
            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover",
        )}
        onClick={() => {
          props.onNavigate();
          router.history.push(ARTIFACTS_PATH);
        }}
      >
        <LayoutGridIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{gt("Artifacts")}</span>
      </button>
    </div>
  );
}
