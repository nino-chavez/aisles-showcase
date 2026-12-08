-- Merchant authority requires controlled provisioning with recorded merchant authorization.
-- That service is not implemented here; authenticated membership writes cannot substitute for it.
-- Membership administration remains available to principals only for nonmerchant roles.
revoke update on table public.memberships from authenticated;
grant update (role) on table public.memberships to authenticated;

alter policy memberships_insert_by_principal on public.memberships
  with check (
    private.member_role(client_id) = 'principal'
    and user_id <> auth.uid()
    and role in ('operator', 'principal')
  );

alter policy memberships_update_by_principal on public.memberships
  using (
    private.member_role(client_id) = 'principal'
    and user_id <> auth.uid()
    and role in ('operator', 'principal')
  )
  with check (
    private.member_role(client_id) = 'principal'
    and user_id <> auth.uid()
    and role in ('operator', 'principal')
  );
