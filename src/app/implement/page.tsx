import { Suspense } from "react";
import { Workspace } from "@/components/workspace/workspace";

export const metadata = { title: "Implement · SpecHub" };

export default function ImplementPage() {
  return (
    <Suspense>
      <Workspace stage="implement" />
    </Suspense>
  );
}
