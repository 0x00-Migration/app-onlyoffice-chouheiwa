'use strict';
// Minimal multipart/form-data parser (single or few file fields). No external deps.
function parse(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = Buffer.from('--' + (m[1] || m[2]).trim());
  const parts = [];
  let start = buf.indexOf(boundary);
  while (start !== -1) {
    const next = buf.indexOf(boundary, start + boundary.length);
    if (next === -1) break;
    let segment = buf.subarray(start + boundary.length, next);
    // strip leading CRLF and trailing CRLF
    if (segment[0] === 13 && segment[1] === 10) segment = segment.subarray(2);
    if (segment[segment.length - 2] === 13 && segment[segment.length - 1] === 10) segment = segment.subarray(0, segment.length - 2);
    const headerEnd = segment.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headerText = segment.subarray(0, headerEnd).toString('utf8');
      const body = segment.subarray(headerEnd + 4);
      const nameM = /name="([^"]*)"/i.exec(headerText);
      const fileM = /filename="([^"]*)"/i.exec(headerText);
      parts.push({ name: nameM ? nameM[1] : null, filename: fileM ? fileM[1] : null, data: body });
    }
    start = next;
  }
  return parts;
}
module.exports = { parse };