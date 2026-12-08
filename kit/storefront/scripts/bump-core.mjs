// Pins aisles-core for hosted builds. Cloudflare's Git integration builds this repository alone, so the sibling
// checkout that `file:../aisles-core` pointed at does not exist there. This packs one pushed aisles-core commit into
// vendor/aisles-core-<commit>.tgz and installs it; committing the result is what moves the deployed core.
//
//   node scripts/bump-core.mjs            # the commit at aisles-core's origin/main
//   node scripts/bump-core.mjs <commit>   # a specific pushed commit
//
// Only the files consumers import are packed (package.json, src, the Kibble reference fixture). To develop against a
// live local core, link it over the installed copy: ln -sfn ../../aisles-core node_modules/aisles-core
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const core = resolve(process.env.AISLES_CORE_DIR ?? join(root, '../aisles-core'));
const git = (...args) => execFileSync('git', ['-C', core, ...args], { encoding: 'utf8' }).trim();

git('fetch', '--quiet', 'origin');
const commit = git('rev-parse', '--verify', `${process.argv[2] ?? 'origin/main'}^{commit}`);
// A commit that is not on origin could never be rebuilt by anyone else, so refuse it.
if (!git('branch', '-r', '--contains', commit).split('\n').some((ref) => ref.trim() === 'origin/main')) {
	throw new Error(`aisles-core ${commit} is not on origin/main; push it first`);
}

const short = commit.slice(0, 12);
const vendor = join(root, 'vendor');
mkdirSync(vendor, { recursive: true });
for (const file of readdirSync(vendor)) if (file.startsWith('aisles-core-')) rmSync(join(vendor, file));
const tarball = join(vendor, `aisles-core-${short}.tgz`);
execFileSync('git', ['-C', core, 'archive', '--format=tar.gz', '--prefix=package/', '-o', tarball, commit,
	'package.json', 'src', 'fixtures/reference'], { stdio: 'inherit' });
execFileSync('npm', ['install', '--save', `./vendor/aisles-core-${short}.tgz`], { cwd: root, stdio: 'inherit' });
console.log(`aisles-core pinned at ${commit}`);
