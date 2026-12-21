-- No executor was authorized for these abandoned requests. Keep the brief and
-- requirements available for an explicit follow-up without starting any work.
INSERT OR IGNORE INTO task_waits(wait_id, task_id, kind, status, reason, condition_json, created_at)
SELECT 'retired-allocation:' || a.id, a.task_id, 'user_input', 'active',
  CASE WHEN t.locale = 'zh' THEN '旧版任务尚未分配，请确认执行者后继续。'
    ELSE 'This task was not assigned. Confirm the worker before continuing.' END,
  json_object('type', 'allocation_review'), a.updated_at
FROM task_allocations a JOIN tasks t ON t.task_id = a.task_id
WHERE a.status IN ('pending', 'selecting', 'blocked') AND t.phase <> 'closed'
  AND NOT EXISTS (SELECT 1 FROM task_runs r WHERE r.task_id = t.task_id)
  AND NOT EXISTS (SELECT 1 FROM task_waits w WHERE w.task_id = t.task_id AND w.status = 'active');

UPDATE task_allocations SET status = 'cancelled', lease_token = NULL, lease_expires_at = NULL,
  reason_code = 'allocation_retired'
WHERE status IN ('pending', 'selecting', 'blocked');

-- A legacy text-only delivery could be marked delivered before a chat entry
-- existed. Reuse the original outbox row only for the same active transcript.
UPDATE task_result_deliveries AS d
SET status = 'pending', notified_at = NULL, delivered_at = NULL, attempts = 0, next_attempt_at = 0
WHERE status = 'delivered' AND reply_status IN ('pending', 'generating', 'ready')
  AND message_entry_id IS NULL AND reply_message_entry_id IS NULL
  AND CASE WHEN json_valid(payload_json) THEN EXISTS (
    SELECT 1 FROM sessions s WHERE s.conversation_id = d.conversation_id
      AND s.active_transcript_id = json_extract(d.payload_json, '$.originTranscriptId')
      AND s.conversation_id = json_extract(d.payload_json, '$.conversationId')
  ) ELSE 0 END;

UPDATE task_result_deliveries
SET reply_status = CASE WHEN reply_message_entry_id IS NOT NULL THEN 'delivered' ELSE 'stale' END,
  reply_lease_token = NULL, reply_lease_until = 0
WHERE reply_status IN ('pending', 'generating', 'ready');

UPDATE task_result_read_waits AS w SET status = CASE WHEN EXISTS (
  SELECT 1 FROM session_inputs i WHERE i.conversation_id = w.conversation_id
    AND i.client_message_id = 'personal-result-read:' || w.input_id AND i.status = 'completed'
) THEN 'done' ELSE 'stale' END WHERE status IN ('pending', 'queued');

UPDATE memory_source_learning_jobs SET state = 'canceled', lease_token = NULL, lease_until = NULL,
  error_code = 'source_learning_retired', updated_at = unixepoch() * 1000
WHERE state IN ('queued', 'running', 'retry_wait');
