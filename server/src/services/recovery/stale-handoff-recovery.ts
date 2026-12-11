/**
 * Stale / blocked hand-off recovery (TVC fork patch 5, TVCA-563). Replaces most of the external paperclip-unstick script.
 *   a) `blocked` issue whose blockers are all done/cancelled      -> back to `todo`, wake the assignee
 *   b) `todo`/`in_progress` with no live run and no progress for N min -> wake the assignee (max W times),
 *      then escalate once to the parent's assignee (else the assignee's manager)
 *   c) the same check skips agents that are not invokable, without using up the cap, so the wake
 *      happens once the agent is invokable again (stranded assignments)
 * Switches: PAPERCLIP_STALE_HANDOFF_ENABLED=false (off), PAPERCLIP_STALE_HANDOFF_MINUTES (30), PAPERCLIP_STALE_HANDOFF_MAX_WAKES (2).
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { agents, agentWakeupRequests, companies, heartbeatRuns, issueRelations, issues, type Db } from "@paperclipai/db";
import { evaluateAgentInvokability } from "../agent-invokability.js";
import { logActivity } from "../activity-log.js";
import { staleHandoffPolicy, planStaleHandoff, staleHandoffChainState, type StaleHandoffPolicy } from "./stale-handoff-plan.js";

export { staleHandoffPolicy, planStaleHandoff, type StaleHandoffPolicy } from "./stale-handoff-plan.js";
export const STALE_HANDOFF_WAKE_REASON = "issue_stale_handoff";
export const STALE_HANDOFF_ESCALATION_WAKE_REASON = "issue_stale_handoff_escalated";
const MAX_CANDIDATES_PER_PASS = 200;
const LIVE_RUN_STATUSES = ["queued", "scheduled_retry", "running"];

export type StaleHandoffWakeup = (agentId: string, input: {
  source: "automation";
  triggerDetail: "system";
  reason: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  requestedByActorType: "system";
  requestedByActorId: string;
  contextSnapshot: Record<string, unknown>;
  allowRunCoalescing: false;
}) => Promise<unknown>;

export interface StaleHandoffDeps {
  enqueueWakeup: StaleHandoffWakeup;
  addSystemComment: (issueId: string, body: string) => Promise<unknown>;
  unblock: (issueId: string) => Promise<unknown>;
}

export async function sweepStaleHandoffs(
  db: Db,
  deps: StaleHandoffDeps,
  opts: { companyId?: string | null; policy?: StaleHandoffPolicy; now?: Date } = {},
) {
  const policy = opts.policy ?? staleHandoffPolicy();
  const now = opts.now ?? new Date();
  const result = { checked: 0, unblocked: 0, woken: 0, escalated: 0, failed: 0 };
  if (!policy.enabled) return result;
  const cutoff = new Date(now.getTime() - policy.staleMs);
  const rows = await db.select({
    id: issues.id, companyId: issues.companyId, identifier: issues.identifier, title: issues.title,
    status: issues.status, updatedAt: issues.updatedAt, parentId: issues.parentId,
    assigneeAgentId: issues.assigneeAgentId, monitorNextCheckAt: issues.monitorNextCheckAt,
    executionRunId: issues.executionRunId,
  }).from(issues).where(and(
    opts.companyId ? eq(issues.companyId, opts.companyId) : undefined,
    inArray(issues.status, ["todo", "in_progress", "blocked"]),
    isNull(issues.hiddenAt),
    isNull(issues.assigneeUserId),
    isNull(issues.conversationAgentId),
    sql`${issues.assigneeAgentId} is not null`,
    sql`${issues.updatedAt} < ${cutoff}`,
  )).orderBy(issues.updatedAt).limit(MAX_CANDIDATES_PER_PASS);
  if (rows.length === 0) return result;

  const companyIds = [...new Set(rows.map(r => r.companyId))];
  const agentRows = await db.select({ id: agents.id, companyId: agents.companyId, name: agents.name,
    reportsTo: agents.reportsTo, status: agents.status }).from(agents).where(inArray(agents.companyId, companyIds));
  const activeCompanies = new Set((await db.select({ id: companies.id, status: companies.status }).from(companies)
    .where(inArray(companies.id, companyIds))).filter(c => c.status === "active").map(c => c.id));

  for (const row of rows) {
    result.checked += 1;
    try {
      const assignee = agentRows.find(a => a.id === row.assigneeAgentId);
      const [liveRun] = await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
        eq(heartbeatRuns.companyId, row.companyId), inArray(heartbeatRuns.status, LIVE_RUN_STATUSES),
        sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${row.id}`)).limit(1);
      const blockers = await db.select({ status: issues.status }).from(issueRelations)
        .innerJoin(issues, eq(issueRelations.issueId, issues.id))
        .where(and(eq(issueRelations.companyId, row.companyId), eq(issueRelations.type, "blocks"),
          eq(issueRelations.relatedIssueId, row.id)));
      const wakeRows = await db.select({ reason: agentWakeupRequests.reason, requestedAt: agentWakeupRequests.requestedAt,
        attempt: sql<string | null>`${agentWakeupRequests.payload}->>'attempt'` })
        .from(agentWakeupRequests).where(and(
          eq(agentWakeupRequests.companyId, row.companyId),
          inArray(agentWakeupRequests.reason, [STALE_HANDOFF_WAKE_REASON, STALE_HANDOFF_ESCALATION_WAKE_REASON]),
          sql`${agentWakeupRequests.payload}->>'issueId' = ${row.id}`,
        )).orderBy(desc(agentWakeupRequests.requestedAt)).limit(5);
      const chain = staleHandoffChainState(
        wakeRows.map(w => ({ reason: w.reason ?? "", requestedAt: w.requestedAt, attempt: w.attempt ? Number(w.attempt) : null })),
        row.updatedAt, STALE_HANDOFF_WAKE_REASON, STALE_HANDOFF_ESCALATION_WAKE_REASON);
      let escalationAgentId: string | null = null;
      if (row.parentId) {
        const [parent] = await db.select({ assigneeAgentId: issues.assigneeAgentId, status: issues.status })
          .from(issues).where(eq(issues.id, row.parentId));
        if (parent && !["done", "cancelled"].includes(parent.status)) escalationAgentId = parent.assigneeAgentId;
      }
      escalationAgentId ??= assignee?.reportsTo ?? null;
      if (escalationAgentId === row.assigneeAgentId) escalationAgentId = assignee?.reportsTo ?? null;
      const escalationTarget = agentRows.find(a => a.id === escalationAgentId);
      if (escalationTarget && !evaluateAgentInvokability(escalationTarget, agentRows).invokable) escalationAgentId = null;

      const action = planStaleHandoff({
        status: row.status, updatedAt: row.updatedAt, monitorNextCheckAt: row.monitorNextCheckAt,
        hasLiveRun: Boolean(liveRun) || Boolean(row.executionRunId),
        assigneeInvokable: Boolean(assignee) && evaluateAgentInvokability(assignee, agentRows).invokable,
        blockerStatuses: blockers.map(b => b.status),
        ...chain,
        escalationAgentId,
        companyActive: activeCompanies.has(row.companyId),
      }, policy, now);
      if (action.kind === "skip") continue;

      const wake = (agentId: string, reason: string, key: string, attempt: number) => deps.enqueueWakeup(agentId, {
        source: "automation", triggerDetail: "system", reason, payload: { issueId: row.id, attempt },
        idempotencyKey: `${reason}:${row.id}:${key}`, requestedByActorType: "system", requestedByActorId: "stale-handoff-recovery",
        contextSnapshot: { issueId: row.id, taskId: row.id, wakeReason: reason, source: "issue.stale_handoff" },
        allowRunCoalescing: false,
      });
      const stamp = row.updatedAt.getTime();
      const ref = row.identifier ?? row.id;
      if (action.kind === "unblock_and_wake") {
        await deps.unblock(row.id);
        await deps.addSystemComment(row.id, `All blockers of ${ref} are done or cancelled. Moved it back to todo and woke the assignee.`);
        await wake(row.assigneeAgentId!, STALE_HANDOFF_WAKE_REASON, `unblock:${stamp}`, 1);
        result.unblocked += 1;
      } else if (action.kind === "wake") {
        if (!(await wake(row.assigneeAgentId!, STALE_HANDOFF_WAKE_REASON, `${stamp}:${action.attempt}`, action.attempt))) continue;
        await deps.addSystemComment(row.id, `No progress on ${ref} for over ${Math.round(policy.staleMs / 60_000)} min and no run is active. Woke the assignee (${action.attempt} of ${policy.maxWakes}).`);
        result.woken += 1;
      } else {
        if (!(await wake(action.agentId, STALE_HANDOFF_ESCALATION_WAKE_REASON, String(stamp), policy.maxWakes))) continue;
        await deps.addSystemComment(row.id, `${ref} is still stuck after ${policy.maxWakes} wake${policy.maxWakes === 1 ? "" : "s"} of its assignee. Escalating to ${escalationTarget?.name ?? "its manager"}: please find who must act and unblock or reassign it.`);
        result.escalated += 1;
      }
      await logActivity(db, { companyId: row.companyId, actorType: "system", actorId: "stale-handoff-recovery",
        action: `issue.stale_handoff_${action.kind}`, entityType: "issue", entityId: row.id, agentId: row.assigneeAgentId,
        issueId: row.id, details: { identifier: row.identifier, status: row.status } });
    } catch {
      result.failed += 1; // the next pass retries: counts come from wake rows
    }
  }
  return result;
}
