-- Two reports with no run and the same (client, kind, as-of) were both accepted, because a unique constraint treats
-- NULLs as distinct (found by aisles-core's store test, 2026-09-30). NULLS NOT DISTINCT makes a missing run count as
-- one value, so each (client, run or none, kind, as-of) holds one report.
alter table public.read_reports
  drop constraint read_reports_client_id_run_id_kind_as_of_key,
  add constraint read_reports_client_id_run_id_kind_as_of_key unique nulls not distinct (client_id, run_id, kind, as_of);
