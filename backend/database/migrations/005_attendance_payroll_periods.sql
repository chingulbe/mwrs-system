ALTER TABLE payroll_config
  ADD COLUMN IF NOT EXISTS days_worked_override INTEGER CHECK (days_worked_override >= 0);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS attendance_logs (
  id BIGSERIAL PRIMARY KEY,
  staff_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date DATE NOT NULL,
  clock_in_at TIMESTAMPTZ NOT NULL,
  clock_out_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at),
  UNIQUE (staff_id, work_date)
);

CREATE INDEX attendance_staff_date_idx ON attendance_logs(staff_id, work_date DESC);
CREATE UNIQUE INDEX attendance_one_open_shift_per_staff_idx
  ON attendance_logs(staff_id) WHERE clock_out_at IS NULL;
