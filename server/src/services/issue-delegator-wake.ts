import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { issueComments, issues } from "@paperclipai/db";

// TVC fork patch 4 (TVCA-562): a delegated task that reaches done / needs_review /
// blocked wakes the agent that delegated it, with the closing comment as context.

export const DELEGATOR_WAKE_STATUSES = ["done", "in_review", "blocked"] as const;
export const ISSUE_DELEGATE_REPORTED_WAKE_REASON = "issue_delegate_reported";
const CLOSING_COMMENT_MAX_CHARS = 2000;

export interface DelegatorWakeInput {
  previousStatus: string;
  nextStatus: string;
  assigneeAgentId: string | null;
  createdByAgentId: string | null;
  /** Agent that made this change, or null for a human/system actor. */
  actorAgentId: string | null;
  parent: { id: string; assigneeAgentId: string | null; status: string } | null;
}

export interface DelegatorWakeTarget {
  agentId: string;
  /** Issue the wake is delivered on: the parent when there is one, else the child itself. */
  wakeOnParent: boolean;
}

/**
 * Who to wake when a delegated task reports back. The delegator is the agent that
 * created the task, falling back to the parent issue's assignee. Returns null when
 * nobody should be woken: no status change into a reporting status, no delegator,
 * a self-created task, or the delegator is the one who made the change.
 */
export function resolveDelegatorWakeTarget(input: DelegatorWakeInput): DelegatorWakeTarget | null {
  if (input.previousStatus === input.nextStatus) return null;
  if (!(DELEGATOR_WAKE_STATUSES as readonly string[]).includes(input.nextStatus)) return null;
  const parentOpen = input.parent && !["done", "cancelled"].includes(input.parent.status) ? input.parent : null;
  const delegator = input.createdByAgentId ?? parentOpen?.assigneeAgentId ?? null;
  if (!delegator) return null;
  if (delegator === input.assigneeAgentId) return null;
  if (delegator === input.actorAgentId) return null;
  return { agentId: delegator, wakeOnParent: parentOpen !== null };
}

/** The child's latest comment, truncated, to hand to the delegator as context. */
export async function loadClosingComment(db: Db, issueId: string) {
  const row = await db
    .select({ id: issueComments.id, body: issueComments.body })
    .from(issueComments)
    .where(and(eq(issueComments.issueId, issueId)))
    .orderBy(desc(issueComments.createdAt))
    .limit(1)
    .then((rows) => rows[0] ?? null);
  if (!row) return null;
  const body = row.body ?? "";
  return {
    id: row.id,
    body: body.length > CLOSING_COMMENT_MAX_CHARS ? `${body.slice(0, CLOSING_COMMENT_MAX_CHARS)}…[truncated]` : body,
  };
}

export async function loadParentForDelegatorWake(db: Db, parentId: string | null | undefined) {
  if (!parentId) return null;
  return db
    .select({ id: issues.id, assigneeAgentId: issues.assigneeAgentId, status: issues.status })
    .from(issues)
    .where(eq(issues.id, parentId))
    .then((rows) => rows[0] ?? null);
}
