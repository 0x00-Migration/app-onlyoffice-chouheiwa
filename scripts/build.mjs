import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(path.join(root, 'acde.config.jsonc'), 'utf8'));
const staging = path.join(root, '.acdev', 'static');
const output = path.join(root, '.acde');
await rm(staging, {recursive:true, force:true});
await mkdir(staging, {recursive:true});
// acdev 2.0.4's native builder rejects every backend configuration, even with
// --web-root. Use its static builder, then assemble the documented package manifest.
await writeFile(path.join(staging, 'acde.config.jsonc'), JSON.stringify({...config, backend:false}));
await cp(path.join(root, 'index.html'), path.join(staging, 'index.html'));
await cp(path.join(root, 'src'), path.join(staging, 'src'), {recursive:true});
const built = spawnSync('acdev', ['build', staging, '--out', output], {stdio:'inherit'});
if (built.status !== 0) process.exit(built.status || 1);
const backendRoot = path.join(output, 'backend');
for (const file of [config.backend.entry, ...config.backend.files]) {
  const destination = path.join(backendRoot, file);
  await mkdir(path.dirname(destination), {recursive:true});
  await cp(path.join(root, file), destination, {recursive:true, preserveTimestamps:true});
}
const manifestPath = path.join(output, 'package.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const {files, ...backend} = config.backend;
manifest.acde.apps[0].backend = {...backend, entry:'/onlyoffice-backend/' + backend.entry};
manifest.acde.assets['/onlyoffice-backend/'] = ['backend'];
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log('Assembled ONLYOFFICE backend, official resources and licenses in ' + output);
