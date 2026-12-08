-- Mature pending outcomes after the agreed refund window and let ingest guard its mutable updates.

-- The guarded order-consumer update reads status and value in its WHERE clause.
grant select (status, value) on measurement.outcomes to aisles_ingest;

create function measurement.mature_outcomes(batch_limit integer default 50000)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  outcomes_matured bigint;
begin
  if batch_limit is null or batch_limit <= 0 then
    raise exception 'batch_limit must be greater than zero';
  end if;

  with due as materialized (
    select tableoid, ctid
    from measurement.outcomes
    where status = 'pending' and matures_at <= pg_catalog.now()
    order by matures_at, tableoid, ctid
    limit batch_limit
  )
  update measurement.outcomes as target
  set status = 'matured'
  from due
  where target.tableoid = due.tableoid and target.ctid = due.ctid;
  get diagnostics outcomes_matured = row_count;

  return outcomes_matured;
end;
$$;

alter function measurement.mature_outcomes(integer) owner to postgres;
revoke all on function measurement.mature_outcomes(integer) from public, anon, authenticated, aisles_ingest;

create extension if not exists pg_cron;

select cron.unschedule('measurement-mature-outcomes')
where exists (select 1 from cron.job where jobname = 'measurement-mature-outcomes');
select cron.schedule(
  'measurement-mature-outcomes',
  '37 3 * * *',
  'select measurement.mature_outcomes()'
);
