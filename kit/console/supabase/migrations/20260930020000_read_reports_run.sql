-- A report is part of one fixed program run. Historical pre-run records, if any,
-- remain readable without a run ID; every final read identifies its run.

alter table public.read_reports
  add column run_id text;

alter table public.read_reports
  drop constraint read_reports_client_id_kind_as_of_key,
  add constraint read_reports_client_id_run_id_kind_as_of_key unique (client_id, run_id, kind, as_of),
  add constraint read_reports_read_requires_run check (kind <> 'read' or run_id is not null);
