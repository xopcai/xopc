ALTER TABLE next_turn_suggestions ADD COLUMN agent_id TEXT NOT NULL DEFAULT 'main';
ALTER TABLE next_turn_suggestions ADD COLUMN intent TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN kind TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN style_tag TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN candidates_json TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN context_policy_revision TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

ALTER TABLE next_turn_suggestion_feedback ADD COLUMN agent_id TEXT NOT NULL DEFAULT 'main';
ALTER TABLE next_turn_suggestion_feedback ADD COLUMN locale TEXT NOT NULL DEFAULT 'zh';
ALTER TABLE next_turn_suggestion_feedback ADD COLUMN intent TEXT;
ALTER TABLE next_turn_suggestion_feedback ADD COLUMN style_tag TEXT;

CREATE TABLE next_turn_intent_priors (
  agent_id TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh', 'en')),
  dimension TEXT NOT NULL CHECK (dimension IN ('intent', 'style')),
  bucket TEXT NOT NULL,
  decayed_shown REAL NOT NULL DEFAULT 0,
  decayed_accepted REAL NOT NULL DEFAULT 0,
  decayed_submitted REAL NOT NULL DEFAULT 0,
  decayed_edited REAL NOT NULL DEFAULT 0,
  decayed_dismissed REAL NOT NULL DEFAULT 0,
  decayed_implicit_match REAL NOT NULL DEFAULT 0,
  avg_actual_char_len REAL NOT NULL DEFAULT 0,
  actual_len_weight REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, locale, dimension, bucket)
);

CREATE TABLE next_turn_suggestion_outcomes (
  outcome_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES sessions(conversation_id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('zh', 'en')),
  suggestion_id TEXT NOT NULL,
  source_run_id TEXT NOT NULL,
  suggested_prompt TEXT NOT NULL,
  suggested_intent TEXT NOT NULL,
  suggested_style TEXT NOT NULL,
  candidates_summary_json TEXT,
  feedback_state TEXT NOT NULL CHECK (feedback_state IN ('submitted_exact', 'submitted_edited', 'dismissed', 'ignored_followed')),
  actual_next_preview TEXT NOT NULL,
  actual_next_char_len INTEGER NOT NULL,
  actual_next_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  delete_after INTEGER NOT NULL,
  synthesized_at INTEGER
);

CREATE INDEX idx_next_turn_outcomes_pending
  ON next_turn_suggestion_outcomes(agent_id, synthesized_at, created_at);
CREATE INDEX idx_next_turn_outcomes_delete_after
  ON next_turn_suggestion_outcomes(delete_after);
