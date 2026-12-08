import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import './build-converter.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const version = spawnSync('acdev', ['--version'], {encoding:'utf8'});
if (version.status !== 0 || !version.stdout.startsWith('1.2.3-ces.7\n')) throw new Error('Build requires CES acdev 1.2.3-ces.7; run scripts/install-acdev.sh');
const result = spawnSync('acdev', ['build', root, '--out', '.acde'], {stdio:'inherit'});
process.exit(result.status ?? 1);
