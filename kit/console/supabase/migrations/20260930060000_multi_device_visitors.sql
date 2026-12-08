-- ADR-0004's sensitivity check re-runs the read without signed-in customers seen on more than one device (the
-- visitor hash is the device). The reporter may not read customer hashes (column grant, 20260930030000), so this
-- function answers the one question the check needs and returns visitor hashes only, never a customer hash.
-- It is bound to the reporter's store through aisles.client_id, like every reporter read, and counts only the
-- traffic classes the report counts, up to the report's cutoff.
create function measurement.multi_device_visitors(counted_traffic text[], until timestamptz)
returns table (visitor_hash text)
language sql
stable
security definer
set search_path = ''
as $$
  with signed_in as (
    select distinct record.customer_hash, record.visitor_hash
    from measurement.session_records record
    where record.client_id = current_setting('aisles.client_id', true)
      and record.customer_hash is not null
      and record.traffic = any (counted_traffic)
      and record.started_at < until
  ),
  shared as (
    select customer_hash
    from signed_in
    group by customer_hash
    having count(*) > 1
  )
  select distinct signed_in.visitor_hash
  from signed_in
  join shared using (customer_hash)
$$;

alter function measurement.multi_device_visitors(text[], timestamptz) owner to postgres;
revoke all on function measurement.multi_device_visitors(text[], timestamptz) from public;
grant execute on function measurement.multi_device_visitors(text[], timestamptz) to aisles_reporter;
