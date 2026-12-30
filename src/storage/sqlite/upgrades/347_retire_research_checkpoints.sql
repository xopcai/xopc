-- Retire legacy `research_checkpoints` table; ephemeral subagents return natural language results without forced JSON ledgers.

DROP INDEX IF EXISTS research_checkpoints_conversation;
DROP TABLE IF EXISTS research_checkpoints;
