"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileCode2, FileText, GitPullRequest, Hammer, LayoutDashboard, Settings } from "lucide-react";
import { useWorkspace } from "@/components/workspace-provider";
import { cn } from "@/lib/utils";
import { WORKSPACES } from "@/lib/workspaces";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  // The stages of the pipeline, in order
  { href: "/specs", label: "Specs", icon: FileText, step: 1 },
  { href: "/implement", label: "Implement", icon: Hammer, step: 2 },
  { href: "/reviews", label: "Review", icon: GitPullRequest, step: 3 },
];

export function AppHeader() {
  const pathname = usePathname();
  const { workspace, setWorkspace } = useWorkspace();
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <header className="flex h-12 shrink-0 items-center gap-6 border-b bg-background px-4">
      <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
        <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <FileCode2 className="size-4" />
        </span>
        SpecHub
        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">PoC</span>
      </Link>
      <nav className="flex items-center gap-1">
        {NAV.map(({ href, label, icon: Icon, step }) => (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              isActive(href) && "bg-muted text-foreground",
            )}
          >
            <Icon className="size-4" />
            {label}
            {step && <span className="sr-only">(step {step})</span>}
          </Link>
        ))}
      </nav>
      <div className="flex-1" />
      <div role="radiogroup" aria-label="Workspace" className="flex items-center rounded-lg border bg-muted/40 p-0.5">
        {WORKSPACES.map((w) => (
          <button
            key={w.id}
            role="radio"
            aria-checked={workspace === w.id}
            onClick={() => setWorkspace(w.id)}
            title={`${w.label} workspace – ${w.description.toLowerCase()} projects`}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
              workspace === w.id && "bg-background font-medium text-foreground shadow-xs",
            )}
          >
            <span className={cn("size-1.5 rounded-full", w.id === "dev" ? "bg-sky-500" : "bg-violet-500", workspace !== w.id && "opacity-40")} />
            {w.label}
          </button>
        ))}
      </div>
      <Link
        href="/settings"
        className={cn(
          "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
          isActive("/settings") && "bg-muted text-foreground",
        )}
      >
        <Settings className="size-4" />
        Settings
      </Link>
    </header>
  );
}
