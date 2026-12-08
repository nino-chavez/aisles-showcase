"""Build a deterministic local Core archive and a per-file hash manifest."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
tracked = subprocess.check_output(['git', 'ls-files', '-z', '--', 'package.json', 'src', 'fixtures/reference'], cwd=root).decode().split('\0')
files = sorted(root / name for name in tracked if name)
buffer = io.BytesIO()
with tarfile.open(fileobj=buffer, mode='w', format=tarfile.USTAR_FORMAT) as archive:
    for path in files:
        data = path.read_bytes()
        info = tarfile.TarInfo('package/' + str(path.relative_to(root)))
        info.size = len(data)
        info.mode = 0o644
        archive.addfile(info, io.BytesIO(data))
data = gzip.compress(buffer.getvalue(), mtime=0)
digest = hashlib.sha256(data).hexdigest()
name = 'aisles-core-local-' + digest[:12] + '.tgz'
args.output.mkdir(parents=True, exist_ok=True)
(args.output / name).write_bytes(data)
manifest = {'package': name, 'sha256': digest, 'format': 'USTAR sorted path, package/ prefix, mode 0644, uid/gid/mtime zero, gzip mtime zero', 'files': {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in files}}
(args.output / 'core-package-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps({'package': name, 'sha256': digest}))
