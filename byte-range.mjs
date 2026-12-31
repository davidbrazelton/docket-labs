// The part of a file an HTTP Range header asks for (#1465): the sound player asks for pieces, so it can seek and a long
// file streams. { start, end } (end included, as fs.createReadStream takes it); null to send the whole file (no header,
// one it cannot read, or several ranges at once); 'bad' when the range lies past the end (answered 416).
export function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') { // the last N bytes
    const n = +m[2];
    if (!n) return 'bad';
    start = Math.max(0, size - n); end = size - 1;
  } else {
    start = +m[1]; end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1);
    if (m[2] !== '' && +m[2] < start) return null;
  }
  return start >= size || size === 0 ? 'bad' : { start, end };
}
