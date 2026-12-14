ALTER TABLE music_generation_jobs ADD COLUMN requested_duration_seconds INTEGER
  CHECK (requested_duration_seconds IS NULL OR
    (typeof(requested_duration_seconds) = 'integer' AND requested_duration_seconds BETWEEN 10 AND 120));
