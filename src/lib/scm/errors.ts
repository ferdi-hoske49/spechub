import "server-only";
import { AppError } from "@/lib/errors";

/** The remote branch has commits the local workspace does not know – never overwrite them. */
export function branchMoved(fullName: string, branch: string) {
  return new AppError(
    `Branch "${branch}" in ${fullName} has new commits that are not in the SpecHub workspace. Nothing was overwritten – reset the workspace to continue from the remote state.`,
    409,
    "BRANCH_MOVED",
  );
}
