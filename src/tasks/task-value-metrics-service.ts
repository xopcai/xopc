import type { TaskValueMetrics } from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../storage/sqlite/index.js';
import { summarizeAiUsageForTask, type TaskAiUsageTotals } from '../storage/sqlite/ai-usage-repository.js';

function ratio(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

function count(value: number | null | undefined): number {
  return Number(value ?? 0);
}

export class TaskValueMetricsService {
  getTaskUsage(taskId: string): TaskAiUsageTotals {
    return summarizeAiUsageForTask(taskId);
  }

  get(): TaskValueMetrics {
    const db = getSqliteDatabase();
    const weekStart = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const tasks = db.prepare(
      `WITH ranked_receipts AS (
         SELECT receipt.*, run.task_id,
                ROW_NUMBER() OVER (
                  PARTITION BY run.task_id
                  ORDER BY receipt.finalized_at DESC
                ) AS rank
         FROM task_run_receipts receipt
         JOIN task_runs run ON run.run_id = receipt.run_id
       ), latest_receipts AS (
         SELECT * FROM ranked_receipts WHERE rank = 1
       )
       SELECT
         COUNT(tasks.task_id) AS total,
         SUM(CASE WHEN latest_receipts.completion_verdict = 'achieved' THEN 1 ELSE 0 END) AS achieved,
         SUM(CASE WHEN latest_receipts.completion_verdict = 'partial' THEN 1 ELSE 0 END) AS partial,
         SUM(CASE WHEN latest_receipts.completion_verdict = 'not_achieved' THEN 1 ELSE 0 END) AS not_achieved,
         SUM(CASE WHEN EXISTS (
           SELECT 1 FROM task_run_feedback feedback
           JOIN task_runs feedback_run ON feedback_run.run_id = feedback.run_id
           WHERE feedback_run.task_id = tasks.task_id AND feedback.needs_correction = 1
         ) THEN 1 ELSE 0 END) AS user_corrected,
         SUM(CASE WHEN tasks.phase = 'closed' AND tasks.resolution = 'done'
                    AND latest_receipts.completion_verdict = 'achieved'
                    AND NOT EXISTS (
                      SELECT 1 FROM task_run_feedback feedback
                      JOIN task_runs feedback_run ON feedback_run.run_id = feedback.run_id
                      WHERE feedback_run.task_id = tasks.task_id
                        AND (feedback.needs_correction = 1 OR feedback.rating = 'not_helpful')
                    )
                  THEN 1 ELSE 0 END) AS first_pass_accepted,
         AVG(CASE WHEN tasks.phase = 'closed' AND tasks.resolution = 'done'
                    AND tasks.closed_at IS NOT NULL
                    AND latest_receipts.finalized_at IS NOT NULL
                    AND tasks.closed_at >= latest_receipts.finalized_at
                  THEN tasks.closed_at - latest_receipts.finalized_at
                  ELSE NULL END) AS avg_review_latency_ms,
         SUM(CASE WHEN tasks.phase = 'closed' AND tasks.resolution = 'done'
                    AND latest_receipts.completion_verdict = 'achieved'
                    AND json_extract(latest_receipts.verification_json, '$.status') = 'passed'
                    AND NOT EXISTS (SELECT 1 FROM task_run_feedback feedback
                      WHERE feedback.run_id = latest_receipts.run_id AND feedback.rating = 'not_helpful')
                  THEN 1 ELSE 0 END) AS trusted,
         SUM(CASE WHEN tasks.updated_at >= ?
                    AND tasks.phase = 'closed' AND tasks.resolution = 'done'
                    AND latest_receipts.completion_verdict = 'achieved'
                    AND json_extract(latest_receipts.verification_json, '$.status') = 'passed'
                    AND NOT EXISTS (SELECT 1 FROM task_run_feedback feedback
                      WHERE feedback.run_id = latest_receipts.run_id AND feedback.rating = 'not_helpful')
                  THEN 1 ELSE 0 END) AS weekly_trusted
       FROM tasks
       LEFT JOIN latest_receipts ON latest_receipts.task_id = tasks.task_id`,
    ).get(weekStart) as Record<string, number | null>;

    const usageSummary = db.prepare(
      `WITH task_event_pairs AS (
         SELECT DISTINCT r.task_id, e.id
         FROM task_runs r
         JOIN ai_usage_events e
           ON e.run_id = r.run_id
           OR (
             r.conversation_id IS NOT NULL
             AND e.conversation_id = r.conversation_id
             AND e.started_at >= COALESCE(r.started_at, r.queued_at)
             AND (r.completed_at IS NULL OR e.started_at <= r.completed_at)
           )
       ), per_task AS (
         SELECT
           p.task_id,
           COALESCE(SUM(e.total_tokens), 0) AS total_tokens,
           COALESCE(SUM(
             CASE
               WHEN e.provider = 'xopc-cloud' THEN COALESCE(CAST(json_extract(e.cloud_billing_json, '$.chargedCreditMicro') AS INTEGER), 0)
               WHEN e.cost_source <> 'local' THEN COALESCE(e.estimated_cost_microusd, 0)
               ELSE 0
             END
           ), 0) AS known_cost_microusd,
           SUM(CASE
             WHEN e.provider = 'xopc-cloud' AND e.cloud_billing_json IS NULL THEN 1
             WHEN e.provider <> 'xopc-cloud' AND e.cost_source <> 'local' AND e.estimated_cost_microusd IS NULL THEN 1
             ELSE 0
           END) AS unknown_cost_calls,
           SUM(CASE WHEN e.provider = 'xopc-cloud' OR e.cost_source <> 'local'
             THEN 1 ELSE 0 END) AS priced_calls
         FROM task_event_pairs p
         JOIN ai_usage_events e ON e.id = p.id
         GROUP BY p.task_id
       )
       SELECT
         COUNT(*) AS metered_tasks,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COALESCE(SUM(known_cost_microusd), 0) AS total_cost_microusd,
         SUM(CASE WHEN priced_calls > 0 AND unknown_cost_calls >= priced_calls THEN 1 ELSE 0 END) AS unknown_cost_deliveries,
         AVG(CASE WHEN priced_calls > 0 AND unknown_cost_calls < priced_calls
             THEN known_cost_microusd ELSE NULL END) AS avg_cost_microusd_per_delivery
       FROM per_task`,
    ).get() as Record<string, number | null>;

    const taskTotal = count(tasks.total);
    const achieved = count(tasks.achieved);
    const userCorrected = count(tasks.user_corrected);
    const firstPassAccepted = count(tasks.first_pass_accepted);
    const trusted = count(tasks.trusted);
    const weeklyTrustedProgress = count(tasks.weekly_trusted);
    const hasWeeklyActivity = db.prepare(
      `SELECT 1 FROM sessions
       WHERE COALESCE(last_interaction_at, updated_at) >= ?
       LIMIT 1`,
    ).get(weekStart) !== undefined;
    const weeklyActiveUsers = hasWeeklyActivity ? 1 : 0;
    return {
      northStar: {
        weeklyTrustedProgress,
        weeklyActiveUsers,
        trustedProgressPerWeeklyActiveUser: ratio(weeklyTrustedProgress, weeklyActiveUsers),
      },
      tasks: {
        total: taskTotal,
        achieved,
        partial: count(tasks.partial),
        notAchieved: count(tasks.not_achieved),
        userCorrected,
        achievementRate: ratio(achieved, taskTotal),
        correctionRate: ratio(userCorrected, taskTotal),
        trusted,
        trustedRate: ratio(trusted, taskTotal),
        firstPassAccepted,
        firstPassAcceptanceRate: ratio(firstPassAccepted, taskTotal),
        avgReviewLatencyMs: tasks.avg_review_latency_ms === null || tasks.avg_review_latency_ms === undefined
          ? null
          : Math.round(Number(tasks.avg_review_latency_ms)),
        totalCostMicrousd: count(usageSummary.total_cost_microusd),
        avgCostMicrousdPerDelivery: usageSummary.avg_cost_microusd_per_delivery === null || usageSummary.avg_cost_microusd_per_delivery === undefined
          ? null
          : Math.round(Number(usageSummary.avg_cost_microusd_per_delivery)),
        totalTokens: count(usageSummary.total_tokens),
        unknownCostDeliveries: count(usageSummary.unknown_cost_deliveries),
      },
    };
  }
}
