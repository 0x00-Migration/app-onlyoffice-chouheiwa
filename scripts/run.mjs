import {spawnSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import path from 'node:path';
const cli = process.env.PATH.split(path.delimiter).map(dir=>path.join(dir,'acdev')).find(file=>{
  try { realpathSync(file); return true; } catch { return false; }
});
if (!cli) throw new Error('Install CES acdev 1.2.3-ces.7 with scripts/install-acdev.sh');
const runtime=path.resolve(path.dirname(realpathSync(cli)), '../libexec/acdev');
const version=spawnSync(runtime,['--version'],{encoding:'utf8'});
if(version.status!==0 || !version.stdout.startsWith('acdev 1.2.3-ces.7 ')) throw new Error('Expected paired runtime 1.2.3-ces.7');
const result=spawnSync(runtime,process.argv.slice(2),{stdio:'inherit'});
process.exit(result.status ?? 1);
