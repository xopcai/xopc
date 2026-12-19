ALTER TABLE next_turn_suggestions ADD COLUMN timezone TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN schedule_json TEXT;
ALTER TABLE next_turn_suggestions ADD COLUMN replan_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE next_turn_suggestion_feedback ADD COLUMN phase_index INTEGER;
ALTER TABLE next_turn_suggestion_feedback ADD COLUMN phase_reason TEXT;

ALTER TABLE next_turn_suggestion_outcomes ADD COLUMN phase_index INTEGER;
ALTER TABLE next_turn_suggestion_outcomes ADD COLUMN phase_reason TEXT;
