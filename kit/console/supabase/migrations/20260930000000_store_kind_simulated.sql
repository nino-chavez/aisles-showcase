-- Reference stores alone admit simulated traffic through the same measurement pipeline as shoppers.
alter table public.clients
  add column kind text not null default 'client'
  check (kind in ('client', 'reference'));

-- The reference client may already exist when this migration is applied; do not create it as a side effect.
update public.clients
set kind = 'reference'
where id = 'kibble-and-co';

create function private.prevent_client_kind_change()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.kind is distinct from old.kind then
    raise exception 'a client kind is fixed at creation';
  end if;

  return new;
end;
$$;

alter function private.prevent_client_kind_change() owner to postgres;
revoke all on function private.prevent_client_kind_change() from public;

create trigger clients_kind_immutable
before update of kind on public.clients
for each row
execute function private.prevent_client_kind_change();

create function private.is_reference_client(target_client text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.clients client
    where client.id = target_client and client.kind = 'reference'
  )
$$;

alter function private.is_reference_client(text) owner to postgres;
revoke all on function private.is_reference_client(text) from public;
grant usage on schema private to aisles_ingest;
grant execute on function private.is_reference_client(text) to aisles_ingest;

alter table measurement.session_records
  drop constraint session_records_traffic_check,
  add constraint session_records_traffic_check
    check (traffic in ('shopper', 'synthetic', 'simulated'));

alter table measurement.exposures
  drop constraint exposures_traffic_check,
  add constraint exposures_traffic_check
    check (traffic in ('shopper', 'synthetic', 'simulated'));

alter table measurement.cart_links
  drop constraint cart_links_traffic_check,
  add constraint cart_links_traffic_check
    check (traffic in ('shopper', 'synthetic', 'simulated'));

alter policy session_records_insert_client on measurement.session_records
  with check (
    client_id = current_setting('aisles.client_id', true)
    and (traffic <> 'simulated' or private.is_reference_client(client_id))
  );

alter policy exposures_insert_client on measurement.exposures
  with check (
    client_id = current_setting('aisles.client_id', true)
    and (traffic <> 'simulated' or private.is_reference_client(client_id))
  );

alter policy cart_links_insert_client on measurement.cart_links
  with check (
    client_id = current_setting('aisles.client_id', true)
    and (traffic <> 'simulated' or private.is_reference_client(client_id))
  );
