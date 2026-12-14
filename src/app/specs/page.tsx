import { Suspense } from "react";
import { Workspace } from "@/components/workspace/workspace";

export const metadata = { title: "Specs · SpecHub" };

export default function SpecsPage() {
  return (
    <Suspense>
      <Workspace stage="specs" />
    </Suspense>
  );
}
