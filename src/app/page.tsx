import { Suspense } from "react";
import { Workspace } from "@/components/workspace/workspace";

export default function Page() {
  return (
    <Suspense>
      <Workspace />
    </Suspense>
  );
}
