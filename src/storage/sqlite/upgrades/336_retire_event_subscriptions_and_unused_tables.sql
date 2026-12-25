-- Retire unused event-triggered conversation / subscription tables, triggers,
-- and legacy task / memory / assistant tables that have no remaining runtime writers.
-- Drop triggers on retained tables first, then drop child tables before parent tables.

DROP TRIGGER IF EXISTS subscription_scope_changed;
DROP TRIGGER IF EXISTS subscription_project_deleted;
DROP TRIGGER IF EXISTS event_index_append;
DROP TRIGGER IF EXISTS event_index_edit;
DROP TRIGGER IF EXISTS event_index_delete;
DROP TRIGGER IF EXISTS event_index_context;
DROP TRIGGER IF EXISTS event_index_scope;
DROP TRIGGER IF EXISTS event_temporary_insert;
DROP TRIGGER IF EXISTS event_temporary_update;
DROP TRIGGER IF EXISTS event_history_edited;
DROP TRIGGER IF EXISTS event_history_removed;
DROP TRIGGER IF EXISTS event_connection_revoked;
DROP TRIGGER IF EXISTS event_connection_removed;
DROP TRIGGER IF EXISTS event_account_revoked;
DROP TRIGGER IF EXISTS event_installation_disabled;

-- Event-triggered conversations / subscriptions (children before parents)
DROP TABLE IF EXISTS subscription_run_items;
DROP TABLE IF EXISTS subscription_publications;
DROP TABLE IF EXISTS subscription_drafts;
DROP TABLE IF EXISTS subscription_deliveries;
DROP TABLE IF EXISTS subscription_reviews;
DROP TABLE IF EXISTS subscription_batches;
DROP TABLE IF EXISTS subscription_selectors;
DROP TABLE IF EXISTS subscription_exclusions;
DROP TABLE IF EXISTS subscription_watch_bindings;
DROP TABLE IF EXISTS subscription_origins;
DROP TABLE IF EXISTS subscription_match_candidates;
DROP TABLE IF EXISTS subscription_migrations;
DROP TABLE IF EXISTS subscription_restore_baselines;
DROP TABLE IF EXISTS subscription_choices;
DROP TABLE IF EXISTS conversation_subscriptions;
DROP TABLE IF EXISTS event_watches;
DROP TABLE IF EXISTS event_source_cursors;
DROP TABLE IF EXISTS resource_index_jobs;
DROP TABLE IF EXISTS conversation_resource_refs;
DROP TABLE IF EXISTS event_resource_receipts;
DROP TABLE IF EXISTS event_slack_messages;
DROP TABLE IF EXISTS event_reply_approvals;
DROP TABLE IF EXISTS event_receipts;
DROP TABLE IF EXISTS event_trigger_retired;
DROP TABLE IF EXISTS event_trigger_leases;
DROP TABLE IF EXISTS event_connection_epochs;

-- Legacy task / memory / assistant tables (children before parents)
DROP TABLE IF EXISTS memory_maintenance_decisions;
DROP TABLE IF EXISTS memory_maintenance_runs;
DROP TABLE IF EXISTS agent_selection_records;
DROP TABLE IF EXISTS assistant_requests;
DROP TABLE IF EXISTS task_result_sections;
DROP TABLE IF EXISTS task_result_search;
DROP TABLE IF EXISTS task_result_documents;
DROP TABLE IF EXISTS task_result_read_waits;
DROP TABLE IF EXISTS task_allocations;
DROP TABLE IF EXISTS task_criterion_reviews;
DROP TABLE IF EXISTS memory_learning_receipts;
