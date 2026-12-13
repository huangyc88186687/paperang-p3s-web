/* 官方 App 真实抓包帧向量 —— 与官方逐字节对照
 *
 * 数据来源：Paperang 官方 App 的 BLE 抓包（captured_p3s_2026-12-12.log）
 *   位置：第 1 个打印数据帧（chunk_no = 1）
 *   帧长：1862 字节（A5 01 | len=1853 | payload | crc32 | 5A）
 *   载荷：domain=05 cmd=1B kind=01 args_len=1848
 *         chunk_no=1  hdr_len=1844  tag=01  widthByte=108  raster_len=1836
 *
 * 本文件存的是该帧的前 1857 字节（帧头 + 全部载荷 + 光栅），
 * 最后 5 字节（CRC32 + 结束符 5A）在原始抓包里被下一帧的 0xFF 光栅覆盖，
 * 抓包本身不完整，由本脚本按协议重新生成并校验。
 *
 * 用法：node verify_official.mjs
 */
import fs from 'fs';
import zlib from 'zlib';

const html = fs.readFileSync('p3s.html', 'utf8');
const grab = n => {
  const i = html.indexOf('function ' + n);
  if (i < 0) throw new Error('miss ' + n);
  let d = 0, j = html.indexOf('{', i);
  for (let k = j; k < html.length; k++) {
    if (html[k] === '{') d++;
    else if (html[k] === '}') { d--; if (d === 0) return html.slice(i, k + 1); }
  }
};
const src = [
  'const crcA5 = makeCrc(0x35769521);',
  grab('makeCrc'), grab('packA5'), grab('buildA5'), grab('buildPrintData'),
  'export {makeCrc,crcA5,packA5,buildA5,buildPrintData};'
].join('\n');
const mod = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const { crcA5, packA5, buildPrintData } = mod;

const vec = zlib.inflateSync(Buffer.from(fs.readFileSync('official_vector.b64', 'utf8').trim(), 'base64'));
const plen = vec.readUInt16LE(2);
const payload = vec.subarray(4, 4 + plen);
const raster = payload.subarray(17);           // 5 字节载荷头 + 12 字节 args 头

console.log('官方帧：plen=' + plen + '  光栅长度=' + raster.length + '  首 8 字节=' + raster.subarray(0, 8).toString('hex'));

/* 我的实现重建同一帧 */
const mine = packA5(buildPrintData(raster, 1, 108));

let diff = 0; const diffs = [];
const cmp = Math.min(vec.length, mine.length);
for (let i = 0; i < cmp; i++) {
  if (vec[i] !== mine[i]) { diff++; if (diffs.length < 8) diffs.push([i, vec[i], mine[i]]); }
}
console.log('逐字节比对（前 1857 字节）：' + (diff === 0 && vec.length === 1857
  ? '✅ 与官方 App 完全一致'
  : '❌ ' + diff + ' 处不同 / 长度 ' + vec.length + ' vs ' + mine.length));
for (const [i, a, b] of diffs) console.log('   [' + i + '] 官方=' + a.toString(16).padStart(2, '0') + ' 我的=' + b.toString(16).padStart(2, '0'));

/* 尾部 CRC + 结束符由我的实现生成，按同一算法自校验 */
const tail = mine.subarray(4 + plen);
const crcGot = (tail[0] | (tail[1] << 8) | (tail[2] << 16) | (tail[3] << 24)) >>> 0;
const crcOk = crcGot === (crcA5(payload) >>> 0);
const termOk = tail[4] === 0x5A;
console.log('尾部 CRC32(payload, 0x35769521)：' + (crcOk ? '✅ 自校验通过' : '❌ 失败'));
console.log('结束符 0x5A：' + (termOk ? '✅' : '❌ 实际 0x' + tail[4].toString(16)));
console.log('帧长：官方 1862 / 我的 ' + mine.length + (mine.length === 1862 ? ' ✅' : ' ❌'));

/* 浏览器默认切法：4 行/包（帧长 458 ≤ Chrome 单次写上限 512）
   —— 把 17 行拆成 4 行一段，每段仍是一个完整合法的 A5 帧 */
const CHUNK = 4 * 108;
let ok4 = 0, tot4 = 0;
for (let i = 0; i < raster.length; i += CHUNK) {
  const part = raster.subarray(i, Math.min(i + CHUNK, raster.length));
  const f = packA5(buildPrintData(part, 1, 108));
  tot4++;
  const flen = f[2] | (f[3] << 8);
  const p = f.subarray(4, 4 + flen);
  const c = (f[4 + flen] | (f[5 + flen] << 8) | (f[6 + flen] << 16) | (f[7 + flen] << 24)) >>> 0;
  if (c === (crcA5(p) >>> 0) && f[f.length - 1] === 0x5A) ok4++;
  if (f.length > 512) { console.log('❌ 4 行/包的帧长 ' + f.length + ' 超过 512'); break; }
}
console.log('4 行/包（浏览器默认切法）：' + tot4 + ' 帧，帧长 ' + (CHUNK + 26) + ' 字节，CRC+5A 全对 ' + ok4 + ' 个 '
  + (ok4 === tot4 ? '✅' : '❌'));

if (diff === 0 && vec.length === 1857 && crcOk && termOk && mine.length === 1862) {
  console.log('\n✓ 与官方 App 打印帧逐字节一致');
} else {
  console.log('\n✗ 与官方帧存在差异');
  process.exit(1);
}
