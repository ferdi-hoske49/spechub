import { Suspense } from "react";
import { ProjectsManager } from "@/components/projects/projects-manager";

export const metadata = { title: "Projects · Settings · SpecHub" };

export default function ProjectsSettingsPage() {
  return (
    <Suspense>
      <ProjectsManager />
    </Suspense>
  );
}
