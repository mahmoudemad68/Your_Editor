-- Access tokens name the refresh session they were issued for. Request
-- authentication follows rotated_from_id from that session to its current
-- replacement, and sign-out revokes along the same link. Without this index
-- each step scans the table.

CREATE INDEX refresh_sessions_rotated_from_id
  ON refresh_sessions (rotated_from_id)
  WHERE rotated_from_id IS NOT NULL;
