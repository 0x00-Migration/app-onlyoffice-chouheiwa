'use strict';
const fs = require('node:fs');
const path = require('node:path');
const P = require('./paths');

// Build the runtime DocService config from the official deb defaults, overriding only
// transport/storage/assembly for the single-process private-socket deployment.
function generate() {
  const base = JSON.parse(fs.readFileSync(path.join(P.VENDOR, 'etc', 'default.json'), 'utf8'));
  const co = base.services.CoAuthoring;

  co.server.port = P.serviceSock;            // private unix socket, no TCP
  co.server.host = '';
  co.server.mode = 'development';
  co.server.workerpercpu = 1;
  co.server.edit_singleton = false;
  co.server.editorDataStorage = 'editorDataMemory';
  co.server.forgottenfiles = 'forgotten';
  co.server.forgottenfilesname = 'output';
  co.server.healthcheckfilepath = path.join(P.converterBin, 'empty', 'new.docx');
  co.server.static_content = {
    '/sdkjs': { path: path.join(P.VENDOR, 'sdkjs') },
    '/web-apps': { path: path.join(P.VENDOR, 'web-apps') },
    '/fonts': { path: path.join(P.VENDOR, 'fonts') },
    '/dictionaries': { path: path.join(P.VENDOR, 'dictionaries') },
  };

  // Download + save callback go to our in-process files.sock adapter (local file IPC, no TCP self-call).
  co.requestDefaults.socketPath = P.filesSock;
  co.requestDefaults.proxy = false;
  co.requestDefaults.rejectUnauthorized = false;
  co.requestDefaults.checksumVerification = false;

  // Periodic assembly (auto-save). interval 5m, step 1m -> forcesave callback at most every minute.
  co.autoAssembly = { enable: true, interval: '5m', step: '1m' };

  // Community single-process memory backends.
  base.queue = Object.assign({}, base.queue, { type: 'memory' });
  co.sql.type = 'memory';
  co.pubsub = { maxChanges: 1000 };
  co.redis = Object.assign({}, co.redis, { host: '127.0.0.1' });

  base.storage.name = 'storage-fs';
  base.storage.fs.folderPath = P.cache;
  const secretFile = path.join(P.config, 'storage-secret');
  if (!fs.existsSync(secretFile)) {
    let previous;
    try { previous = JSON.parse(fs.readFileSync(path.join(P.config, 'default.json'), 'utf8')).storage.fs.secretString; } catch {}
    const secret = previous || require('node:crypto').randomBytes(32).toString('hex');
    const fd = fs.openSync(secretFile, 'wx', 0o600);
    try { fs.writeFileSync(fd, secret); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  base.storage.fs.secretString = fs.readFileSync(secretFile, 'utf8');

  base.runtimeConfig.filePath = path.join(P.DATA, 'runtime.json');
  base.log.filePath = path.join(P.VENDOR, 'etc', 'log4js', 'development.json');
  base.log.options = { replaceConsole: true };

  // Isolated local instance: JWT disabled (no network listener exposes it).
  co.token.enable = { browser: false, request: { inbox: false, outbox: false } };
  co['request-filtering-agent'] = { allowPrivateIPAddress: true, allowMetaIPAddress: false };
  base.externalRequest.action.blockPrivateIP = false;
  co.ipfilter = { rules: [{ address: '*', allowed: true }], useforrequest: false, errorcode: 403 };

  const fc = base.FileConverter.converter;
  // Official font tables contain absolute build-machine paths. Generate the
  // converter table in private app data, using only fonts shipped in this package.
  require('node:child_process').execFileSync(path.join(P.VENDOR, 'server/tools/allfontsgen'), [
    '--input=' + path.join(P.VENDOR, 'core-fonts'),
    '--allfonts=' + path.join(P.config, 'AllFonts.js'),
    '--selection=' + path.join(P.config, 'font_selection.bin'),
    '--use-system=false', '--use-system-user-fonts=false',
  ], { env: { ...process.env, LD_LIBRARY_PATH: P.converterBin } });
  fc.x2tPath = path.join(P.REPO, 'backend/bin/fonts-convert');
  fc.args = '';
  fc.docbuilderPath = path.join(P.converterBin, 'docbuilder');
  fc.fontDir = P.config;
  fc.presentationThemesDir = path.join(P.VENDOR, 'sdkjs', 'slide', 'themes');
  fc.maxprocesscount = 1;
  fc.spawnOptions = { cwd: __dirname, env: Object.assign({}, process.env, {
    LD_LIBRARY_PATH: P.converterBin,
    OO_ALLFONTS: path.join(P.config, 'AllFonts.js'),
    OO_X2T: path.join(P.converterBin, 'x2t'),
  }) };

  base.license.license_file = path.join(P.DATA, 'no-license');

  fs.writeFileSync(path.join(P.config, 'default.json'), JSON.stringify(base, null, 1), {mode:0o600});
  fs.chmodSync(path.join(P.config, 'default.json'), 0o600);
  fs.writeFileSync(path.join(P.config, 'production.json'), '{}');
  return base;
}

module.exports = { generate };
