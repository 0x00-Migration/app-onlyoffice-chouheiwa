import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
mkdirSync(`${root}/backend/bin`, {recursive:true});
const result = spawnSync(process.env.CC || 'cc', [
  '-std=c11', '-O2', '-g0', '-s', '-Wall', '-Wextra', '-Werror', '-static',
  `-ffile-prefix-map=${root}=/src`,
  `${root}/backend/native/fonts-convert.c`, '-o', `${root}/backend/bin/fonts-convert`,
], {stdio:'inherit'});
if (result.error) throw result.error;
if (result.status !== 0) throw new Error('Native converter build failed');
// Reject a compiler wrapper that silently produced a dynamic executable.
const elf = readFileSync(`${root}/backend/bin/fonts-convert`);
if (elf.toString('hex', 0, 6) !== '7f454c460201') throw new Error('Expected ELF64 little-endian converter');
const start = Number(elf.readBigUInt64LE(32));
for (let i = 0; i < elf.readUInt16LE(56); i++) {
  if ([2, 3].includes(elf.readUInt32LE(start + i * elf.readUInt16LE(54))))
    throw new Error('Converter must be static (no PT_DYNAMIC/PT_INTERP)');
}
