ALTER TABLE operations
  ADD COLUMN resumed_from_operation_id UUID REFERENCES operations(id);

CREATE INDEX operations_resumed_from_operation_idx
  ON operations (resumed_from_operation_id)
  WHERE resumed_from_operation_id IS NOT NULL;
