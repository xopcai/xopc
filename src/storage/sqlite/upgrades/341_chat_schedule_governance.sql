-- v341: Bring chat_schedules under unified proactive governance (delegation flag, quiet-hours opt-in, sleep-wake tick tracking, governance skip reasons).

ALTER TABLE chat_schedules
  ADD COLUMN delegated INTEGER NOT NULL DEFAULT 1 CHECK (delegated IN (0, 1));

ALTER TABLE chat_schedules
  ADD COLUMN respect_quiet_hours INTEGER NOT NULL DEFAULT 0 CHECK (respect_quiet_hours IN (0, 1));

ALTER TABLE chat_schedules
  ADD COLUMN last_tick_at_ms INTEGER;

ALTER TABLE chat_schedule_runs
  ADD COLUMN governance_reason TEXT
    CHECK (governance_reason IS NULL OR governance_reason IN (
      'quiet_hours', 'late_arrival_skip', 'subject_stopped', 'mode_off', 'quota_exhausted'
    ));
