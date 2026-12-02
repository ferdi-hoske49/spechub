import { Suspense } from "react";
import { ProjectsManager } from "@/components/projects/projects-manager";

export const metadata = { title: "Projects · SpecHub" };

export default function ProjectsPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-2 px-6 pt-8 pb-16">
        <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
        <p className="text-sm text-muted-foreground">Each project has one Jira board and one or more GitHub or GitLab repositories.</p>
        <div className="pt-4">
          <Suspense>
            <ProjectsManager />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
