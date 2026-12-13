import fs from 'fs';

const file = process.argv[2] || 'p3s_smooth_fixed.html';
const html = fs.readFileSync(file, 'utf8');

function grab(name) {
  const i = html.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0;
  const j = html.indexOf('{', i);
  for (let k = j; k < html.length; k++) {
    if (html[k] === '{') d++;
    else if (html[k] === '}') { d--; if (d === 0) return html.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}

const src = [
  'function makeCrc(seed){const t=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return function(buf,len){let c=seed>>>0;for(let i=0;i<(len||buf.length);i++)c=t[(c^buf[i])&0xFF]^(c>>>8);return c>>>0;};}',
  'const crcA5=makeCrc(0x35769521);',
  'const A5_MAX=237;',
  'const A5_RASTER_OVERHEAD=26;',
  grab('packA5'), grab('buildA5'), grab('buildPrintData'), grab('chunkSize'),
  'export {packA5,buildA5,buildPrintData,chunkSize,crcA5};'
].join('\n');

const mod = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const { packA5, buildA5, buildPrintData, chunkSize, crcA5 } = mod;

console.log('=== ' + file + ' ===\n');

const W = 108;
for (const rows of [1, 2, 4]) {
  const CH = chunkSize(W, rows);
  const frame = packA5(buildPrintData(new Uint8Array(CH), 1, W, false));
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const plen = u16(frame, 2);
  const payload = frame.subarray(4, 4 + plen);
  const c = u32(frame, 4 + plen);
  const term = frame[frame.length - 1];
  console.log(
    `每包 ${rows} 行 → 光栅 ${CH}B  帧长 ${frame.length}B  ` +
    `CRC ${c === crcA5(payload) ? 'OK' : 'FAIL'}  结束符 0x${term.toString(16)}${term === 0x5A ? ' OK' : ' FAIL'}  ` +
    `kind=${payload[2]}  widthByte=${payload[10]}  raster_len=${payload[15] | (payload[16] << 8)}  ` +
    (frame.length <= 512 ? '<=512 OK' : '>512 浏览器发不出去')
  );
}

const pre = [
  ['05 2F', packA5(buildA5(0x05, 0x2F, [], 1))],
  ['05 11 浓度', packA5(buildA5(0x05, 0x11, new Uint8Array([95]), 1))],
  ['05 20', packA5(buildA5(0x05, 0x20, new Uint8Array([0, 0]), 1))],
  ['05 0F', new Uint8Array([0x05, 0x0F, 0x01, 0x00, 0x00])],
  ['05 19', new Uint8Array([0x05, 0x19, 0x01, 0x00, 0x00])]
];
console.log('\n前置命令序列:');
for (const [n, f] of pre) {
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const plen = f.length >= 4 ? u16(f, 2) : 0;
  const ok = f.length < 20 ? true
    : (u32(f, 4 + plen) === crcA5(f.subarray(4, 4 + plen)) && f[f.length - 1] === 0x5A);
  console.log(`  ${n.padEnd(12)} ${String(f.length).padStart(3)}B  ${ok ? 'CRC/尾 通过' : 'FAIL'}`);
}
