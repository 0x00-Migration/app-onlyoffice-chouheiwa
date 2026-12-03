'use strict';
// Run with DocService's embedded Node in pkg project mode. Add the native x2t
// AllFonts parameter to its temporary task XML; upstream JavaScript stays intact.
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const file = args[0];
if (!file || !process.env.OO_ALLFONTS || !process.env.OO_X2T) throw new Error('Missing converter font configuration');
const escapeXml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xml = fs.readFileSync(file, 'utf8');
if (!xml.includes('</TaskQueueDataConvert>')) throw new Error('Invalid converter task XML');
fs.writeFileSync(file, xml.replace('</TaskQueueDataConvert>',
  '<m_sAllFontsPath>' + escapeXml(process.env.OO_ALLFONTS) + '</m_sAllFontsPath></TaskQueueDataConvert>'));
const child = spawn(process.env.OO_X2T, args, { stdio: 'inherit' });
child.on('error', error => { console.error(error); process.exit(1); });
child.on('exit', (code, signal) => {
  if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); }
  else process.exit(code ?? 1);
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
