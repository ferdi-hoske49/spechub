/** Normalizes user input like https://host/group/repo.git, git@host:group/repo.git or GitLab UI URLs to group/repo. */
export function normalizeRepoPath(input: string): string {
  return (input ?? "")
    .trim()
    .replace(/^[a-z]+:\/\/[^/]+\//i, "")
    .replace(/^git@[^:]+:/, "")
    .replace(/\/-\/.*$/, "") // GitLab UI URLs like group/repo/-/tree/main
    .replace(/\.git$/, "")
    .replace(/^\/+|\/+$/g, "");
}
