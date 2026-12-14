"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FolderKanban, Plug } from "lucide-react";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/settings", label: "Connections", icon: Plug },
  { href: "/settings/projects", label: "Projects", icon: FolderKanban },
];

export function SettingsNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 border-b">
      {TABS.map(({ href, label, icon: Icon }) => {
        const active = href === "/settings" ? pathname === "/settings" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "-mb-px flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground",
              active && "border-primary font-medium text-foreground",
            )}
          >
            <Icon className="size-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
