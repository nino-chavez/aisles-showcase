-- Keep why an isolate had no pointer, instead of recording it as a missing table (doc 04, amended 2026-10-02).
-- The constraint is on the partitioned parent, so dropping and adding it there applies to every partition.
alter table measurement.exposures drop constraint exposures_default_because_check;
alter table measurement.exposures add constraint exposures_default_because_check check (
  default_because in (
    'control',
    'program_off',
    'zone_off',
    'no_table',
    'timeout',
    'breaker_open',
    'unclear',
    'stale_pointer',
    'cold_start',
    'refresh_failed',
    'refresh_timeout'
  )
);
