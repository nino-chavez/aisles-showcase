#!/usr/bin/env bash
set -euo pipefail

admin_url="${MEASUREMENT_TEST_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
scratch_database="aisles_measurement_test_${$}"
scratch_url="${admin_url%/*}/${scratch_database}"
retention_migration="supabase/migrations/20260929194608_measurement_retention.sql"
outcome_maturity_migration="supabase/migrations/20260929200000_outcome_maturity.sql"
tenancy_migration="supabase/migrations/20260928120000_console_tenancy.sql"
cron_test_marker="-- Measurement cron jobs have the exact UTC schedules and commands from the contract."
role_preexisted="$({
  psql "$admin_url" -X -At -v ON_ERROR_STOP=1 \
    -c "select exists (select 1 from pg_roles where rolname = 'aisles_ingest')"
} 2>/dev/null)"
role_membership_before="$({
  psql "$admin_url" -X -At -v ON_ERROR_STOP=1 -F : -c \
    "select admin_option, inherit_option, set_option
     from pg_auth_members
     where roleid = to_regrole('aisles_ingest')
       and member = current_user::regrole
       and grantor = current_user::regrole"
} 2>/dev/null)"
reporter_role_preexisted="$({
  psql "$admin_url" -X -At -v ON_ERROR_STOP=1 \
    -c "select exists (select 1 from pg_roles where rolname = 'aisles_reporter')"
} 2>/dev/null)"
reporter_role_membership_before="$({
  psql "$admin_url" -X -At -v ON_ERROR_STOP=1 -F : -c \
    "select admin_option, inherit_option, set_option
     from pg_auth_members
     where roleid = to_regrole('aisles_reporter')
       and member = current_user::regrole
       and grantor = current_user::regrole"
} 2>/dev/null)"

cleanup() {
  psql "$admin_url" -X -v ON_ERROR_STOP=1 \
    -c "drop database if exists \"$scratch_database\" with (force)" >/dev/null
  if [[ "$role_preexisted" == "f" ]]; then
    psql "$admin_url" -X -v ON_ERROR_STOP=1 -c 'drop role if exists aisles_ingest' >/dev/null
  elif [[ -z "$role_membership_before" ]]; then
    psql "$admin_url" -X -v ON_ERROR_STOP=1 -c 'revoke aisles_ingest from postgres' >/dev/null
  else
    IFS=: read -r admin_before inherit_before set_before <<<"$role_membership_before"
    case "$admin_before" in t) admin_before=true;; f) admin_before=false;; esac
    case "$inherit_before" in t) inherit_before=true;; f) inherit_before=false;; esac
    case "$set_before" in t) set_before=true;; f) set_before=false;; esac
    psql "$admin_url" -X -v ON_ERROR_STOP=1 -c \
      "grant aisles_ingest to postgres
       with admin $admin_before, inherit $inherit_before, set $set_before" >/dev/null
  fi
  if [[ "$reporter_role_preexisted" == "f" ]]; then
    psql "$admin_url" -X -v ON_ERROR_STOP=1 -c 'drop role if exists aisles_reporter' >/dev/null
  elif [[ -z "$reporter_role_membership_before" ]]; then
    psql "$admin_url" -X -v ON_ERROR_STOP=1 -c 'revoke aisles_reporter from postgres' >/dev/null
  else
    IFS=: read -r reporter_admin_before reporter_inherit_before reporter_set_before <<<"$reporter_role_membership_before"
    case "$reporter_admin_before" in t) reporter_admin_before=true;; f) reporter_admin_before=false;; esac
    case "$reporter_inherit_before" in t) reporter_inherit_before=true;; f) reporter_inherit_before=false;; esac
    case "$reporter_set_before" in t) reporter_set_before=true;; f) reporter_set_before=false;; esac
    psql "$admin_url" -X -v ON_ERROR_STOP=1 -c \
      "grant aisles_reporter to postgres
       with admin $reporter_admin_before, inherit $reporter_inherit_before, set $reporter_set_before" >/dev/null
  fi
}
trap cleanup EXIT

psql "$admin_url" -X -v ON_ERROR_STOP=1 \
  -c "create database \"$scratch_database\" template template0" >/dev/null

# The scratch database needs the database-local Supabase objects referenced by the console tenancy
# migration. Supabase's anon/authenticated roles are cluster-wide and already exist in the local stack.
psql "$scratch_url" -X -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid()
returns uuid
language sql
stable
as 'select null::uuid';
SQL

while IFS= read -r migration; do
  if [[ "$migration" == "$retention_migration" || "$migration" == "$outcome_maturity_migration" ]]; then
    # pg_cron can be installed only in cron.database_name (postgres in the local stack),
    # so run the function half here and exercise the unmodified cron half below.
    sed '/^create extension if not exists pg_cron;$/,$d' "$migration" \
      | psql "$scratch_url" -X -v ON_ERROR_STOP=1 >/dev/null
  else
    psql "$scratch_url" -X -v ON_ERROR_STOP=1 -f "$migration" >/dev/null
  fi
  if [[ "$migration" == "$tenancy_migration" ]]; then
    # The store-kind migration must upgrade the already-created reference client.
    psql "$scratch_url" -X -v ON_ERROR_STOP=1 \
      -c "insert into public.clients (id, name) values ('kibble-and-co', 'Kibble & Co.')" >/dev/null
  fi
done < <(find supabase/migrations -maxdepth 1 -type f -name '*.sql' -print | sort)

psql "$admin_url" -X -v ON_ERROR_STOP=1 \
  -c 'grant aisles_ingest, aisles_reporter to postgres with set true' >/dev/null

sed "/^${cron_test_marker}$/,\$d" supabase/tests/measurement.test.sql \
  | psql "$scratch_url" -X -v ON_ERROR_STOP=1

# Test the migration's exact scheduling statements in the database pg_cron is configured to use.
# The transaction restores any pre-existing extension or same-name jobs when it rolls back.
{
  printf '%s\n' 'begin;'
  sed -n '/^create extension if not exists pg_cron;$/,$p' "$retention_migration"
  sed -n '/^create extension if not exists pg_cron;$/,$p' "$outcome_maturity_migration"
  sed -n "/^${cron_test_marker}$/,\$p" supabase/tests/measurement.test.sql
  printf '%s\n' 'rollback;'
} | psql "$admin_url" -X -v ON_ERROR_STOP=1
