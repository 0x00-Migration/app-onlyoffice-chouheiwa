'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const REPO = path.resolve(__dirname, '..', '..');
const VENDOR = process.env.OO_VENDOR || path.join(REPO, 'vendor', 'onlyoffice');
const DATA = process.env.OO_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'dopame-onlyoffice');

const P = {
  REPO, VENDOR, DATA,
  run: path.join(DATA, 'run'),
  cache: path.join(DATA, 'cache'),
  docs: path.join(DATA, 'docs'),
  config: path.join(DATA, 'config'),
  logs: path.join(DATA, 'logs'),
  tmp: path.join(DATA, 'tmp'),
  exports: path.join(DATA, 'exports'),
  serviceSock: path.join(DATA, 'run', 'service.sock'),
  filesSock: path.join(DATA, 'run', 'files.sock'),
  docservice: path.join(VENDOR, 'server', 'DocService', 'docservice'),
  converterBin: path.join(VENDOR, 'server', 'FileConverter', 'bin'),
  webTopShell: process.env.OO_WEB_TOPSHELL || path.join(REPO, 'web', 'top-shell.js'),
  backendTopShell: path.join(REPO, 'backend', 'top-shell.js'),
};

function ensureDirs() {
  for (const d of [P.DATA, P.run, P.cache, P.docs, P.config, P.logs, P.tmp, P.exports]) {
    fs.mkdirSync(d, { recursive: true });
  }
  try { fs.chmodSync(P.run, 0o700); } catch {}
}

module.exports = { ...P, ensureDirs };