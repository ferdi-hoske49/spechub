import "server-only";
import { db } from "@/lib/db";
import { AppError, errorMessage, RateLimitError } from "@/lib/errors";
import { isScmKind, scmFor, type ScmKind } from "@/lib/scm";
import type { MergeRequestFile, MergeRequestRefs } from "@/lib/scm/types";
import type { CodeReview, ReviewComment } from "@/generated/prisma/client";
import { locateLine, parsePatch } from "./diff";
import { needsAssessment, outcomeCounts, parsePrior } from "./followup";
import { isSeverity, isVerdict, PRIOR_OUTCOME_META, SEVERITIES, SEVERITY_META, VERDICT_LABEL } from "./types";

const FOOTER = "<sub>🤖 SpecHub review agent – AI-generated, please verify.</sub>";

export function parseFiles(json: string | null): MergeRequestFile[] {
  try {
    return json ? (JSON.parse(json) as MergeRequestFile[]) : [];
  } catch {
    return [];
  }
}

function suggestionBlock(c: ReviewComment, provider: ScmKind): string {
  if (!c.suggestion || c.side !== "new") return "";
  // GitHub replaces start_line..line (passed with the comment); GitLab needs the range relative to the anchor line.
  const head = provider === "gitlab" && c.startLine ? `suggestion:-${c.line - c.startLine}+0` : "suggestion";
  return `\n\n\`\`\`${head}\n${c.suggestion.replace(/\n$/, "")}\n\`\`\``;
}

export function formatCommentBody(c: ReviewComment, provider: ScmKind, opts: { location?: boolean } = {}): string {
  const meta = isSeverity(c.severity) ? SEVERITY_META[c.severity] : { emoji: "💬", label: c.severity };
  const range = c.startLine ? `Lines ${c.startLine}–${c.line}` : `Line ${c.line}`;
  const where = opts.location ? `\`${c.path}\` · ${range}${c.side === "old" ? " (old version)" : ""}\n\n` : "";
  // Comments the human wrote by hand carry no "AI-generated" footer.
  return `${where}**${meta.emoji} ${meta.label} · ${c.title}**\n\n${c.body}${suggestionBlock(c, provider)}${c.source === "manual" ? "" : `\n\n${FOOTER}`}`;
}

export function formatSummaryNote(review: CodeReview, comments: ReviewComment[]): string {
  const live = comments.filter((c) => c.status !== "DISCARDED");
  const counts = SEVERITIES.map((s) => `${SEVERITY_META[s].emoji} ${live.filter((c) => c.severity === s).length}`).join(" · ");
  const verdict = isVerdict(review.verdict) ? VERDICT_LABEL[review.verdict] : null;
  const followUp = review.previousReviewId !== null;
  const head = [`### 🤖 SpecHub ${followUp ? "follow-up " : ""}code review`, review.rating ? `**${review.rating}/10**` : null, verdict].filter(Boolean).join(" · ");
  const prior = parsePrior(review.priorJson).filter((f) => needsAssessment(f) && f.outcome);
  const since = prior.length
    ? [
        "",
        `**Since the previous review**${review.previousRating ? ` (${review.previousRating}/10 → ${review.rating ?? "–"}/10)` : ""}: ${outcomeCounts(prior)}`,
        "",
        ...prior.map((f) => {
          const meta = PRIOR_OUTCOME_META[f.outcome!];
          const title = f.remoteUrl ? `[${f.title}](${f.remoteUrl})` : f.title;
          return `- ${meta.emoji} **${meta.label}** · ${SEVERITY_META[f.severity].emoji} ${title} – ${f.note ?? ""}`.trimEnd();
        }),
      ]
    : [];
  return [
    head,
    "",
    review.summary ?? "_No summary._",
    review.ratingReason ? `\n**Rating:** ${review.ratingReason}` : "",
    ...since,
    `\n**${followUp ? "New findings" : "Findings"}:** ${counts}`,
    "",
    `<sub>🤖 Reviewed \`${review.headSha.slice(0, 8)}\` with skill \`${review.skill}\`${review.model ? ` (${review.model.replace(/^anthropic\//, "")})` : ""} via SpecHub – AI-generated, please verify.</sub>`,
  ].join("\n");
}

/** Diff position of a stored comment: added line → new only, removed line → old only, context line → both. */
function positionOf(c: ReviewComment, files: MergeRequestFile[]): { newLine: number | null; oldLine: number | null } | null {
  const f = files.find((x) => x.path === c.path);
  if (!f?.patch) return null;
  const l = locateLine(parsePatch(f.patch), c.side === "old" ? "old" : "new", c.line);
  if (!l) return null;
  return { newLine: l.newLine, oldLine: l.oldLine };
}

/** Remembers that I reviewed this head of a pull/merge request: until the author pushes, it waits for them instead of for me. */
export async function recordHandback(m: { provider: string; repository: string; number: number }, headSha: string, approved: boolean) {
  await db.mrHandback.create({ data: { provider: m.provider, repository: m.repository, number: m.number, headSha, approved } });
}

export interface PublishOutcome {
  published: number;
  /** Posted as a general note because the line could not carry an inline comment. */
  asNote: number;
  failed: { id: string; error: string }[];
  summaryUrl: string | null;
}

/**
 * Publishes draft comments (all, or `commentIds`) as inline diff comments and optionally the summary as a top-level note.
 * Comments whose line the provider rejects fall back to a general note that names the location.
 */
const PUBLISH_GAP_MS = Number(process.env.SPECHUB_PUBLISH_GAP_MS ?? 1000);

export async function publishReview(reviewId: string, opts: { commentIds?: string[]; summary: boolean }): Promise<PublishOutcome> {
  const review = await db.codeReview.findUnique({ where: { id: reviewId }, include: { comments: { orderBy: [{ path: "asc" }, { line: "asc" }] } } });
  if (!review) throw new AppError("Review not found.", 404);
  if (review.status !== "SUCCEEDED") throw new AppError("Only finished reviews can be published.", 409);
  if (!isScmKind(review.provider)) throw new AppError(`Unknown provider "${review.provider}".`);
  const provider = review.provider;
  const scm = await scmFor(provider);
  const refs: MergeRequestRefs = { headSha: review.headSha, baseSha: review.baseSha, startSha: review.startSha, url: review.url };
  const files = parseFiles(review.diffJson);
  const targets = review.comments.filter((c) => c.status === "DRAFT" && (!opts.commentIds || opts.commentIds.includes(c.id)));

  const out: PublishOutcome = { published: 0, asNote: 0, failed: [], summaryUrl: review.summaryUrl };
  let rateLimited: RateLimitError | null = null;
  for (const [i, c] of targets.entries()) {
    if (rateLimited) {
      out.failed.push({ id: c.id, error: rateLimited.message });
      continue;
    }
    // GitHub asks for at least a second between content-creating requests (secondary rate limit).
    if (i > 0) await new Promise((r) => setTimeout(r, PUBLISH_GAP_MS));
    let url: string | null = null;
    try {
      const pos = positionOf(c, files);
      if (pos) {
        try {
          ({ url } = await scm.createDiffComment(review.repository, review.number, refs, {
            path: c.path,
            oldPath: c.oldPath ?? c.path,
            ...pos,
            startLine: c.startLine,
            body: formatCommentBody(c, provider),
          }));
        } catch (err) {
          if (!(err instanceof AppError && err.status === 422)) throw err;
          ({ url } = await scm.createMergeRequestNote(review.repository, review.number, refs, formatCommentBody(c, provider, { location: true })));
          out.asNote++;
        }
      } else {
        ({ url } = await scm.createMergeRequestNote(review.repository, review.number, refs, formatCommentBody(c, provider, { location: true })));
        out.asNote++;
      }
      await db.reviewComment.update({ where: { id: c.id }, data: { status: "PUBLISHED", remoteUrl: url, publishedAt: new Date(), publishError: null } });
      out.published++;
    } catch (err) {
      if (err instanceof RateLimitError) rateLimited = err; // stop – the remaining comments stay drafts
      const message = errorMessage(err);
      out.failed.push({ id: c.id, error: message });
      await db.reviewComment.update({ where: { id: c.id }, data: { publishError: message } });
    }
  }

  if (opts.summary && !rateLimited) {
    if (targets.length) await new Promise((r) => setTimeout(r, PUBLISH_GAP_MS));
    const { url } = await scm.createMergeRequestNote(review.repository, review.number, refs, formatSummaryNote(review, review.comments));
    await db.codeReview.update({ where: { id: review.id }, data: { summaryUrl: url, summaryPublishedAt: new Date() } });
    out.summaryUrl = url;
  }
  // Anything sent to the author counts as "my review is done for this head".
  if (out.published > 0 || (opts.summary && out.summaryUrl && out.summaryUrl !== review.summaryUrl)) {
    await recordHandback(review, review.headSha, false).catch(() => {});
  }
  return out;
}
