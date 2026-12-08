import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import './build-converter.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const version = spawnSync('acdev', ['--version'], {encoding:'utf8'});
if (version.status !== 0 || !/^1\.2\.3(-ces\.\d+(-[0-9A-Za-z.]+)?)?\n/.test(version.stdout)) throw new Error('Build requires acdev 1.2.3 or a 1.2.3-ces build; run scripts/install-acdev.sh');
const result = spawnSync('acdev', ['build', root, '--out', '.acde'], {stdio:'inherit'});
process.exit(result.status ?? 1);
