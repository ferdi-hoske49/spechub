import "server-only";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { forceJiraStatus, manualJiraTarget } from "@/lib/jira/sync";
import { getProject } from "@/lib/projects";
import { STAGES, type Stage } from "./types";

const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as readonly string[]).includes(v);

/**
 * Moves a ticket to another stage by hand (also for tickets without repository, e.g. ADRs). Jira follows (In Progress / Review / Done /
 * To Do; "Specs" has no Jira status). `baseStage` is the stage the board derives on its own – the manual stage holds until that changes.
 */
export async function moveTicket(projectId: string, issueKey: string, input: { stage?: unknown; baseStage?: unknown }) {
  const stage = input.stage;
  const baseStage = input.baseStage;
  if (!isStage(stage) || !isStage(baseStage)) throw new AppError("Unknown stage.");
  await getProject(projectId);
  const key = issueKey.toUpperCase();

  const target = manualJiraTarget(stage);
  const jira = target ? await forceJiraStatus(projectId, key, target) : ({ ok: true } as const);
  if (jira.ok && target) {
    // The automatic sync of a change must not undo the manual move.
    await db.specChange.updateMany({ where: { projectId, issueKey: key }, data: { jiraSynced: target } });
  }

  if (stage === baseStage) await db.ticketOverride.deleteMany({ where: { projectId, issueKey: key } });
  else
    await db.ticketOverride.upsert({
      where: { projectId_issueKey: { projectId, issueKey: key } },
      create: { projectId, issueKey: key, stage, baseStage },
      update: { stage, baseStage },
    });
  return { stage, jira };
}

/** Back to the automatically derived stage. */
export async function resetTicket(projectId: string, issueKey: string) {
  await getProject(projectId);
  await db.ticketOverride.deleteMany({ where: { projectId, issueKey: issueKey.toUpperCase() } });
  return { ok: true };
}
