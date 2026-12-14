import { Suspense } from "react";
import { ReviewsWorkspace } from "@/components/reviews/reviews-workspace";

export const metadata = { title: "Reviews · SpecHub" };

export default function ReviewsPage() {
  return (
    <Suspense>
      <ReviewsWorkspace />
    </Suspense>
  );
}
