import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import type { ToolDef, ToolOutput } from "@/lib/agent/tools/types";
import type { MergeRequestDetail, MergeRequestFile } from "@/lib/scm/types";
import { commentableRanges, locateLine, parsePatch, type PatchLine } from "./diff";
import { needsAssessment } from "./followup";
import { PRIOR_OUTCOMES, PRIOR_OUTCOME_META, SEVERITIES, SEVERITY_META, VERDICTS, VERDICT_LABEL, type PriorFinding, type Severity } from "./types";

export interface ReviewToolContext {
  reviewId: string;
  mr: MergeRequestDetail;
  files: MergeRequestFile[];
  /** Activity log line for the UI. */
  status: (message: string) => void;
  /** Set when submit_review was called. */
  state: { submitted: boolean };
  /** Follow-up review: findings of the previous review (mutated by assess_previous_finding) and their prompt text. */
  followUp?: { findings: PriorFinding[]; text: string; save: () => Promise<void> };
}

function tool<S extends z.ZodRawShape>(def: Omit<ToolDef<S>, "execute"> & { execute: (params: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<ToolOutput> }): ToolDef {
  return def as unknown as ToolDef;
}

export function fileListText(files: MergeRequestFile[]): string {
  return files
    .map((f) => `- ${f.status === "renamed" ? `${f.oldPath} → ${f.path}` : f.path} (${f.status}, +${f.additions} −${f.deletions}${f.patch === null ? ", diff not available" : ""})`)
    .join("\n");
}

export function mergeRequestText(mr: MergeRequestDetail, files: MergeRequestFile[]): string {
  return [
    `Title: ${mr.title}`,
    `Author: ${mr.author}${mr.draft ? " · draft" : ""}`,
    `Branches: ${mr.sourceBranch} → ${mr.targetBranch}`,
    `URL: ${mr.url}`,
    "",
    "Description:",
    mr.description.trim() || "(no description)",
    "",
    `Changed files (${files.length}):`,
    fileListText(files),
  ].join("\n");
}

/** Max characters of diff text returned by one get_diff call. */
const MAX_DIFF_OUTPUT = 60_000;

/** A file's patch with the line numbers add_review_comment expects: `old new │ ±text`. */
export function numberedPatch(file: MergeRequestFile, lines: PatchLine[]): string {
  const header = `=== ${file.status === "renamed" ? `${file.oldPath} → ${file.path}` : file.path} (${file.status}, +${file.additions} −${file.deletions})`;
  if (file.patch === null) return `${header}\n(diff not available from the provider – binary or too large; use \`git diff review-base...HEAD -- ${file.path}\` or Read)`;
  if (!lines.length) return `${header}\n(no textual changes – mode change, rename or empty file)`;
  const num = (n: number | null) => (n === null ? "" : String(n)).padStart(5);
  const body = lines.map((l) => {
    if (l.type === "hunk" || l.type === "meta") return l.text;
    const sign = l.type === "add" ? "+" : l.type === "del" ? "-" : " ";
    return `${num(l.oldLine)} ${num(l.newLine)} │${sign}${l.text}`;
  });
  return [header, "  old   new │", ...body].join("\n");
}

/** SpecHub tools of the review agent (in addition to the read-only built-in tools). */
export function createReviewTools(ctx: ReviewToolContext): ToolDef[] {
  const byPath = new Map<string, { file: MergeRequestFile; lines: ReturnType<typeof parsePatch> }>();
  for (const f of ctx.files) {
    const entry = { file: f, lines: parsePatch(f.patch) };
    byPath.set(f.path, entry);
    if (f.oldPath !== f.path) byPath.set(f.oldPath, entry);
  }
  const strip = (p: string) => p.trim().replace(/^\.?\//, "").replace(/^[ab]\//, "");

  return [
    tool({
      name: "get_merge_request",
      label: "Read merge request",
      description: "Title, author, branches, description and the list of changed files of the pull/merge request under review.",
      shape: {},
      execute: async () => ({ text: mergeRequestText(ctx.mr, ctx.files) }),
    }),
    tool({
      name: "get_diff",
      label: "Read diff",
      description:
        "The diff of the change under review (merge base → head, as the pull/merge request shows it), with the old and new line number of every line – the numbers add_review_comment expects. Pass `paths` to read specific files (recommended for large changes); without it, all files are returned until the size limit is reached.",
      shape: {
        paths: z.array(z.string()).describe("Files to show (paths as in the changed-file list). Omit for all files.").optional(),
      },
      execute: async ({ paths }) => {
        const wanted = paths?.length ? paths.map(strip) : null;
        const unknown = wanted?.filter((p) => !byPath.has(p)) ?? [];
        const entries = wanted ? [...new Set(wanted.filter((p) => byPath.has(p)).map((p) => byPath.get(p)!))] : ctx.files.map((f) => byPath.get(f.path)!);
        const parts: string[] = [];
        const skipped: string[] = [];
        let size = 0;
        for (const { file, lines } of entries) {
          const text = numberedPatch(file, lines);
          if (size + text.length > MAX_DIFF_OUTPUT && parts.length) {
            skipped.push(file.path);
            continue;
          }
          parts.push(text.length > MAX_DIFF_OUTPUT ? `${text.slice(0, MAX_DIFF_OUTPUT)}\n… (truncated – read the rest with \`git diff review-base...HEAD -- ${file.path}\` or Read)` : text);
          size += text.length;
        }
        if (unknown.length) parts.push(`Not part of this change: ${unknown.join(", ")}`);
        if (skipped.length) parts.push(`Size limit reached – call get_diff again with paths for: ${skipped.join(", ")}`);
        return { text: parts.join("\n\n") || "No files." };
      },
    }),
    tool({
      name: "add_review_comment",
      label: "Add review comment",
      description:
        "Add one review finding as an inline comment on the diff. `line` is a line number of the NEW file version (side 'new', for added or unchanged lines) or of the OLD version (side 'old', only for removed lines) and must be part of the diff shown by `git diff review-base...HEAD`. For a multi-line finding pass start_line (same side) and line = last line. The comment is stored as a draft; a human publishes it to the pull/merge request.",
      sequential: true,
      shape: {
        path: z.string().describe("File path as in the diff (new path for renamed files)."),
        line: z.number().int().positive().describe("Line the comment is anchored to (last line of a range)."),
        start_line: z.number().int().positive().describe("First line of a multi-line range (optional).").optional(),
        side: z.enum(["new", "old"]).describe("'new' (default): line in the new version · 'old': removed line in the old version.").optional(),
        severity: z.enum(SEVERITIES).describe("blocker | major | minor | nit | praise | question (= needs human review)."),
        title: z.string().min(3).max(160).describe("One-line summary of the finding."),
        body: z
          .string()
          .min(3)
          .describe(
            "Markdown. For blocker/major/question: **Problem**, **Impact**, **Fix** (and for question: the exact question to answer). Every finding except praise proposes a concrete fix where possible. Do not repeat the title.",
          ),
        suggestion: z
          .string()
          .describe(
            "Exact replacement for the commented line(s) (start_line..line on the new side), without code fences. Pass it whenever the fix only changes the commented lines; for fixes elsewhere describe them in body instead.",
          )
          .optional(),
      },
      execute: async (p) => {
        const side = p.side ?? "new";
        const entry = byPath.get(strip(p.path));
        if (!entry) throw new Error(`"${p.path}" is not part of this merge request. Changed files:\n${fileListText(ctx.files)}`);
        const { file, lines } = entry;
        let warning = "";
        if (file.patch === null) {
          warning = " (the diff of this file is not available – the comment will be posted as a general note mentioning the location)";
        } else {
          if (!locateLine(lines, side, p.line)) {
            throw new Error(
              `Line ${p.line} (${side} side) of ${file.path} is not part of the diff, so it cannot carry an inline comment. Lines in the diff (${side} side): ${commentableRanges(lines, side)}. Anchor the comment to the nearest changed line and mention the exact location in the body.`,
            );
          }
          if (p.start_line !== undefined && (p.start_line > p.line || !locateLine(lines, side, p.start_line))) {
            throw new Error(`start_line ${p.start_line} must be ≤ line and part of the diff (${side} side: ${commentableRanges(lines, side)}).`);
          }
        }
        if (p.suggestion !== undefined && side === "old") throw new Error("Suggestions are only possible on the new side.");
        const dup = await db.reviewComment.findFirst({ where: { reviewId: ctx.reviewId, path: file.path, line: p.line, title: p.title.trim() } });
        if (dup) throw new Error(`A comment with this title already exists on ${file.path}:${p.line} (id ${dup.id}).`);
        const c = await db.reviewComment.create({
          data: {
            reviewId: ctx.reviewId,
            path: file.path,
            oldPath: file.oldPath !== file.path ? file.oldPath : null,
            line: p.line,
            startLine: p.start_line && p.start_line < p.line ? p.start_line : null,
            side,
            severity: p.severity,
            title: p.title.trim(),
            body: p.body.trim(),
            suggestion: p.suggestion?.replace(/^```[a-z]*\n?|\n?```$/g, "") ?? null,
          },
        });
        const meta = SEVERITY_META[p.severity as Severity];
        ctx.status(`${meta.emoji} ${meta.label} on ${file.path}:${p.start_line ? `${p.start_line}–` : ""}${p.line} – ${p.title.trim()}`);
        return { text: `Added comment ${c.id} on ${file.path}:${p.line}${warning}.` };
      },
    }),
    tool({
      name: "list_review_comments",
      label: "List review comments",
      description: "The comments you have added so far (id, location, severity, title).",
      shape: {},
      execute: async () => {
        const list = await db.reviewComment.findMany({ where: { reviewId: ctx.reviewId }, orderBy: [{ path: "asc" }, { line: "asc" }] });
        if (!list.length) return { text: "No comments yet." };
        return { text: list.map((c) => `- ${c.id} · ${c.severity} · ${c.path}:${c.line}${c.side === "old" ? " (old)" : ""} – ${c.title}`).join("\n") };
      },
    }),
    tool({
      name: "delete_review_comment",
      label: "Delete review comment",
      description: "Remove a comment you added (e.g. when a later finding proved it wrong or it duplicates another one).",
      sequential: true,
      shape: { id: z.string().describe("Comment id from add_review_comment / list_review_comments.") },
      execute: async ({ id }) => {
        const res = await db.reviewComment.deleteMany({ where: { id, reviewId: ctx.reviewId, status: "DRAFT" } });
        if (!res.count) throw new Error(`No comment with id ${id}.`);
        return { text: `Deleted comment ${id}.` };
      },
    }),
    ...(ctx.followUp ? followUpTools(ctx, ctx.followUp) : []),
    tool({
      name: "submit_review",
      label: "Submit review",
      description:
        "Finish the review: executive summary, rating and verdict. Call it exactly once, after all comments have been added (calling it again replaces the previous result).",
      sequential: true,
      shape: {
        executive_summary: z
          .string()
          .min(20)
          .describe(
            "Markdown, max ~250 words, for a reader who will not open the diff: what the change does and why, overall quality and risk, the most important findings, and the recommendation.",
          ),
        rating: z.number().int().min(1).max(10).describe("Overall rating of the change, 1 (fundamentally broken) – 10 (ready to merge)."),
        verdict: z.enum(VERDICTS).describe(VERDICTS.map((v) => `${v} = ${VERDICT_LABEL[v]}`).join(" · ")),
        rating_rationale: z.string().min(10).describe("One to three sentences: why this rating."),
      },
      execute: async (p) => {
        const fu = ctx.followUp;
        if (fu) {
          const missing = fu.findings.filter((f) => needsAssessment(f) && !f.outcome);
          if (missing.length) {
            throw new Error(`Assess every finding of the previous review first (assess_previous_finding): ${missing.map((f) => `${f.ref} (${f.title})`).join(", ")}.`);
          }
        }
        const open = await db.reviewComment.groupBy({ by: ["severity"], where: { reviewId: ctx.reviewId }, _count: true });
        const openPrior = (s: Severity) => fu?.findings.filter((f) => f.outcome === "open" && f.severity === s).length ?? 0;
        const count = (s: Severity) => (open.find((o) => o.severity === s)?._count ?? 0) + openPrior(s);
        if (p.verdict === "APPROVE" && (count("blocker") || count("major") || count("question"))) {
          throw new Error(
            "The verdict cannot be APPROVE while blocker, major or question findings are open (new comments or previous findings assessed as open) – use CHANGES_REQUESTED, NEEDS_HUMAN_REVIEW or resolve them.",
          );
        }
        await db.codeReview.update({
          where: { id: ctx.reviewId },
          data: { summary: p.executive_summary.trim(), rating: p.rating, verdict: p.verdict, ratingReason: p.rating_rationale.trim() },
        });
        ctx.state.submitted = true;
        ctx.status(`Review submitted: ${p.rating}/10 · ${VERDICT_LABEL[p.verdict]}`);
        return { text: "Review submitted. Reply with one short sentence; the review is complete." };
      },
    }),
  ];
}

function followUpTools(ctx: ReviewToolContext, fu: NonNullable<ReviewToolContext["followUp"]>): ToolDef[] {
  return [
    tool({
      name: "get_previous_review",
      label: "Read previous review",
      description: "The previous review of this pull/merge request: summary, rating, its findings F1…Fn with their status and the replies on the PR/MR, plus the other discussion.",
      shape: {},
      execute: async () => ({ text: fu.text }),
    }),
    tool({
      name: "assess_previous_finding",
      label: "Assess previous finding",
      description: `Record what became of a finding of the previous review (call once per finding F1…Fn that is not marked as context only; calling again replaces the assessment). Outcomes: ${PRIOR_OUTCOMES.map((o) => `${o} = ${PRIOR_OUTCOME_META[o].description}`).join(" · ")}. A finding that is still open and was published needs no new comment; one that was not published must be re-added with add_review_comment at its current location.`,
      sequential: true,
      shape: {
        finding_id: z.string().describe("F1, F2, … from the previous review."),
        outcome: z.enum(PRIOR_OUTCOMES),
        note: z
          .string()
          .min(5)
          .max(1500)
          .describe("One or two sentences with the evidence: what changed (file:line) / why it is still a problem / which argument of the author convinced you."),
      },
      execute: async (p) => {
        const f = fu.findings.find((x) => x.ref.toLowerCase() === p.finding_id.trim().toLowerCase());
        if (!f) throw new Error(`Unknown finding "${p.finding_id}". Findings: ${fu.findings.map((x) => x.ref).join(", ")}.`);
        if (!needsAssessment(f)) throw new Error(`${f.ref} is context only (${f.status === "DISCARDED" ? "rejected by the human reviewer" : "praise"}) – no assessment needed.`);
        f.outcome = p.outcome;
        f.note = p.note.trim();
        await fu.save();
        const meta = PRIOR_OUTCOME_META[p.outcome];
        ctx.status(`${meta.emoji} ${f.ref} ${meta.label}: ${f.title}`);
        const left = fu.findings.filter((x) => needsAssessment(x) && !x.outcome).map((x) => x.ref);
        return { text: `Recorded ${f.ref} as ${p.outcome}.${left.length ? ` Still to assess: ${left.join(", ")}.` : " All previous findings are assessed."}` };
      },
    }),
  ];
}
