CREATE INDEX idx_sessions_mobile_recent ON sessions(updated_at DESC, conversation_id ASC)
  WHERE hidden_from_session_list = 0 AND status != 'archived' AND message_count > 0;
