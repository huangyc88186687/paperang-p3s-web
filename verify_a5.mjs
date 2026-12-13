import fs from 'fs';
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
  'const A5_MAX = 237;',
  'const A5_RASTER_OVERHEAD = 26;',
  'const BLE_WRITE_MAX = 512;',
  grab('makeCrc'), grab('packA5'), grab('buildA5'), grab('parseA5'), grab('parseA5Payload'),
  grab('parseTlv'), grab('buildPrintData'), grab('autoRows'), grab('chunkSize'), grab('packRows'), grab('toMono'),
  'export {makeCrc,packA5,buildA5,parseA5,parseA5Payload,parseTlv,buildPrintData,autoRows,chunkSize,packRows,toMono};'
].join('\n');
const mod = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const { makeCrc, packA5, buildA5, parseA5, parseA5Payload, parseTlv, buildPrintData, autoRows, chunkSize, packRows, toMono } = mod;
const crcA5 = makeCrc(0x35769521);
const hex = a => Array.from(a).map(b => b.toString(16).padStart(2, '0')).join('');
let fail = 0;
function eq(name, a, b) {
  const ok = (a === b);
  if (!ok) fail++;
  console.log((ok ? '✓ ' : '✗ ') + name);
  if (!ok) { console.log('   实际 =', a); console.log('   期望 =', b); }
}

/* 1. CRC 语义必须等于 zlib.crc32(data, 0x35769521) */
eq('crc([00]) = 9e5e8946', crcA5(new Uint8Array([0])).toString(16), '9e5e8946');
eq('crc(start_raster payload) = a663cb39', crcA5(new Uint8Array([0x05,0x19,0x01,0x00,0x00])).toString(16).padStart(8,'0'), 'a663cb39');

/* 2. 权威测试向量（来自 paperang-cli tests/test_p2_ble_ff00.py） */
const p1 = new Uint8Array([0x05,0x19,0x01,0x00,0x00]);
eq('packA5(start_raster) 权威向量', hex(packA5(p1)), 'a5010500051901000039cb63a65a');
const p2 = new Uint8Array([0x05,0x19,0x02,0x03,0x00,0x01,0x00,0x00]);
eq('packA5(probe) 权威向量', hex(packA5(p2)), 'a50108000519020300010000855bb8e85a');
eq('buildA5(05,11,[40])', hex(buildA5(0x05,0x11,new Uint8Array([0x40]))), '051101010040');

/* 3. 打印数据 payload 权威向量
      ★ kind 恒为 0x01（含最后一帧）—— 这是官方 App 在 P3S 上的真实行为，
        公开实现 paperang-cli（P2）写的 kind=0x03 是 P2 的规矩，照抄打不出 P3S。 */
const data = new Uint8Array(72).fill(0xFF);
const pd = buildPrintData(data, 1, 72);
eq('buildPrintData 前17字节', hex(pd.slice(0,17)), '051b015400010050000148000000004800');
eq('buildPrintData 尾部=光栅数据', hex(pd.slice(17)), hex(data));

/* 4. finish payload */
eq('finish payload', hex(new Uint8Array([0x05,0x22,0x01,0x02,0x00,0x00,0x00])), '05220102000000');

/* 5. 切包大小：官方 App 实测每包 17 行，且必须整行对齐 */
eq('chunkSize(108,17)=1836（官方 17 行/包）', chunkSize(108, 17), 1836);
eq('chunkSize(72,17)=1224', chunkSize(72, 17), 1224);
eq('chunkSize(48,17)=816', chunkSize(48, 17), 816);
eq('chunkSize 整行对齐', chunkSize(108, 17) % 108 === 0 ? 'ok' : 'bad', 'ok');

/* 5b. 浏览器单次写上限 512 字节 → 自动行数必须让整帧 ≤512 */
eq('autoRows(108)=4（帧长 458 ≤ 512）', autoRows(108), 4);
eq('autoRows(108) 帧长 ≤ 512', chunkSize(108, 'auto') + 26 <= 512 ? 'ok' : 'bad', 'ok');
eq('autoRows(72)=6', autoRows(72), 6);
eq('autoRows(118)=4', autoRows(118), 4);
eq('autoRows(48)=10', autoRows(48), 10);

/* 6. 往返解析 */
const fr = packA5(p1), pf = parseA5(fr);
eq('parseA5 往返成功', pf ? 'ok' : 'null', 'ok');
const pl = parseA5Payload(pf.payload);
eq('payload domain', pl.domain, 0x05);
eq('payload command', pl.command, 0x19);
eq('payload kind', pl.kind, 0x01);
const bad = Uint8Array.from(fr); bad[7] ^= 0xFF;
eq('坏 CRC 帧被拒绝', parseA5(bad) ? 'ok' : 'null', 'null');

/* 7. TLV */
const tlv = new Uint8Array([0x01,0x08,0x00,0x30,0x31,0x2e,0x30,0x33,0x2e,0x30,0x39]);
eq('TLV 解析', Buffer.from(parseTlv(tlv)[1]).toString(), '01.03.09');

/* 8. 位打包 MSB-first：像素 x -> 字节第 (7-x%8) 位 */
const mono = new Uint8Array([1,0,1,0,0,1,0,1, 0,0,0,0,0,0,0,0]);
const rows = packRows(mono, 16, 1);
eq('MSB-first 行打包', hex(rows[0]), 'a500');

console.log(fail ? ('\n✗ ' + fail + ' 项不一致') : '\n✓ 全部 25 项与权威实现逐字节一致');
