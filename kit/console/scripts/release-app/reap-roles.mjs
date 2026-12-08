// Drops task-owned `release_*` login roles (and their service bindings) left behind when a harness run was
// killed before its `finally` ran. Reads the lease status only after the lease marker exists; prints no values.
// Usage: node scripts/release-app/reap-roles.mjs <comma-separated exact role names>
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import postgres from 'postgres';
await access(resolve('.artifacts/db-lease-ready'));
const names = (process.argv[2] ?? '').split(',').filter(Boolean);
if (!names.length || names.some(name => !/^release_(domain|pub)_[a-z]+_[0-9a-f]{32}$/.test(name))) throw new Error('pass exact release_* role names');
const status = JSON.parse(await readFile(process.env.AISLES_ACCEPTANCE_STATUS ?? './.acceptance/local-status.json', 'utf8'));
if (!String(status.DB_URL).includes('127.0.0.1:55481')) throw new Error('refusing a non-isolated database');
const sql = postgres(status.DB_URL, { max: 1, prepare: false });
try {
	for (const name of names) {
		const [role] = await sql`select 1 from pg_roles where rolname=${name}`; if (!role) { console.log(`absent ${name}`); continue; }
		const [live] = await sql`select count(*)::int n from pg_stat_activity where usename=${name}`; if (live.n) throw new Error(`${name} has live sessions`);
		await sql`delete from private.compile_service_bindings where connection_identity=${name}`;
		await sql`delete from private.copy_import_bindings where connection_identity=${name}`;
		await sql`delete from private.render_service_bindings where connection_identity=${name}`;
		for (const group of await sql`select g.rolname from pg_auth_members m join pg_roles g on g.oid=m.roleid join pg_roles r on r.oid=m.member where r.rolname=${name}`) await sql.unsafe(`revoke ${group.rolname} from ${name}`);
		await sql.unsafe(`drop role ${name}`); console.log(`dropped ${name}`);
	}
} finally { await sql.end({ timeout: 2 }); }
