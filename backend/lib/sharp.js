'use strict';
// Optional native image helper. If sharp cannot load (missing binary / unsupported platform),
// degrade gracefully: thumbnails are skipped, startup is never blocked.
let sharp = null;
let reason = null;
try {
  sharp = require('sharp');
} catch (e) {
  reason = String(e.message || e).split('\n')[0];
  sharp = null;
}
function available() { return !!sharp; }
function status() { return sharp ? 'loaded' : 'unavailable (graceful fallback): ' + reason; }
async function thumbnail(buf, width) {
  if (!sharp) return null;
  try { return await sharp(buf).resize({ width: width || 256 }).png().toBuffer(); }
  catch { return null; }
}
module.exports = { available, status, thumbnail };