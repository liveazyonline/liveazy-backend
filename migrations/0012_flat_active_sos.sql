-- GET /flats/{flatId}/sos/active: a flat's running SOS (not cancelled or resolved).

CREATE INDEX sos_events_flat_active_idx ON sos_events (flat_id, raised_at DESC)
  WHERE cancelled_at IS NULL AND resolved_at IS NULL;
