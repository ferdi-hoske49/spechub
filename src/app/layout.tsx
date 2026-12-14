import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppHeader } from "@/components/app-header";
import { WorkspaceProvider } from "@/components/workspace-provider";
import { WORKSPACE_COOKIE, workspaceOf } from "@/lib/workspaces";
import "./globals.css";

const geistSans = Geist({ variable: "--font-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "SpecHub",
  description: "Jira tickets → repository-aware OpenSpec changes → feature branch",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const workspace = workspaceOf((await cookies()).get(WORKSPACE_COOKIE)?.value);
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex h-full flex-col overflow-hidden bg-background text-foreground">
        <WorkspaceProvider initial={workspace}>
          <TooltipProvider delayDuration={300}>
            <AppHeader />
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          </TooltipProvider>
        </WorkspaceProvider>
        <Toaster richColors position="bottom-right" />
      </body>
    </html>
  );
}
