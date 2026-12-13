#!/usr/bin/env python3
"""
解析 Android 蓝牙 HCI 日志（btsnoop / btsnoop_littleendian），提取 BLE ATT 写入帧。
用途：抓官方 App 打印 P3S 的真实字节，反推协议。

用法：
    python parse_hci.py <log文件>            # 直接给 btsnoop_hci.log
    python parse_hci.py --dir <解压目录>      # 给 bugreport 解压目录，自动找 btsnoop_hci.log
    python parse_hci.py <log文件> --all       # 打印所有 ATT 写（默认只打印疑似 Paperang 帧：0x02..0x03）

输出：每条 ATT Write 的 handle + value 十六进制，并聚合统计写特征值的长度分布。
"""
import sys, os, struct, argparse

ATT_OP_WRITE_REQ   = 0x02
ATT_OP_WRITE_CMD   = 0x52
ATT_OP_PREPARE     = 0x16
ATT_OP_EXECUTE     = 0x18
ATT_CID            = 0x0004


def find_log(path):
    if os.path.isfile(path):
        return path
    if os.path.isdir(path):
        for root, _, files in os.walk(path):
            for f in files:
                if 'btsnoop' in f.lower() and f.lower().endswith('.log'):
                    return os.path.join(root, f)
    return None


def read_records(path):
    data = open(path, 'rb').read()
    if len(data) < 24:
        return []
    magic = data[:8]
    if magic == b'btsnoop\x00':
        endian = '>'
    elif magic == b'\x00\x00\x00\x00btsnoop' or data[4:12] == b'btsnoop\x00':
        endian = '<'
    else:
        # 有些 bugreport 里是 btsnoop_littleendian，magic 字节相同但字段小端
        endian = '>' if data[8:12] in (b'\x00\x00\x00\x01',) else '<'
    pos = 16
    recs = []
    while pos + 24 <= len(data):
        orig, incl, flags, drops = struct.unpack_from(endian + 'IIII', data, pos)
        ts = struct.unpack_from(endian + 'Q', data, pos + 16)[0]
        pos += 24
        if incl <= 0 or pos + incl > len(data):
            break
        recs.append((flags & 0xFF, ts, data[pos:pos + incl]))
        pos += incl
    return recs


def parse_att_writes(recs):
    """返回 (handle, value_bytes, opcode_name) 列表。处理 HCI ACL 分片与 L2CAP 重组。"""
    acl_frag = {}           # handle -> bytes  (HCI ACL 分片)
    writes = []

    def parse_sdu(handle, sdu):
        if not sdu:
            return
        op = sdu[0]
        if op in (ATT_OP_WRITE_REQ, ATT_OP_WRITE_CMD):
            # 排除 Exchange MTU Request（op=0x02 且长度恰好 2）
            if op == ATT_OP_WRITE_REQ and len(sdu) == 3:
                return
            if len(sdu) >= 3:
                h = struct.unpack_from('<H', sdu, 1)[0]
                writes.append((h, sdu[3:], 'WRITE_REQ' if op == ATT_OP_WRITE_REQ else 'WRITE_CMD'))
        elif op == ATT_OP_PREPARE and len(sdu) >= 5:
            h = struct.unpack_from('<H', sdu, 1)[0]
            writes.append((h, sdu[5:], 'PREPARE'))

    for flags, ts, pkt in recs:
        # H4/linktype: HCI 包类型在 pkt 首字节（0x02=ACL）。
        # 兼容两种：①首字节就是 type；②type 缺失、数据直接是 ACL 头。
        if len(pkt) < 5:
            continue
        if pkt[0] == 0x02:              # 标准 H4：首字节 HCI ACL type
            pkt = pkt[1:]
        elif not (pkt[0] & 0x10) and pkt[1] == 0:
            pass                        # 已是 ACL 头（handle 低字节, 0x00）
        else:
            continue                    # 非 ACL（Command/Event 等）
        handle_flags, acl_len = struct.unpack_from('<HH', pkt, 0)
        h = handle_flags & 0x0FFF
        pb = (handle_flags >> 12) & 0x03
        body = pkt[4:4 + acl_len]
        if pb == 0x01:  # continuation
            acl_frag[h] = acl_frag.get(h, b'') + body
            continue
        if h in acl_frag:
            body = acl_frag.pop(h) + body
        # L2CAP
        if len(body) < 4:
            continue
        # 一个 ACL body 里可能有多个 L2CAP PDU，逐个走
        off = 0
        while off + 4 <= len(body):
            l2len, cid = struct.unpack_from('<HH', body, off)
            l2payload = body[off + 4:off + 4 + l2len]
            if cid == ATT_CID and l2payload:
                parse_sdu(h, l2payload)
            off += 4 + l2len
            if l2len == 0:
                break
    return writes


def hexb(b):
    return ' '.join(f'{x:02x}' for x in b)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('log', nargs='?', help='btsnoop 日志文件，或 bugreport 解压目录')
    ap.add_argument('--dir', dest='dir', help='bugreport 解压目录')
    ap.add_argument('--all', action='store_true', help='打印所有 ATT 写（默认只打印疑似 Paperang 帧）')
    args = ap.parse_args()
    target = args.dir or args.log
    if not target:
        ap.error('请给日志文件路径或 --dir 目录')

    path = find_log(target)
    if not path:
        print('未找到 btsnoop 日志。路径：', target)
        sys.exit(1)
    print('日志文件：', path)
    recs = read_records(path)
    print('HCI 记录数：', len(recs))
    writes = parse_att_writes(recs)
    print('ATT 写入数：', len(writes))

    paperang = [w for w in writes if w[1] and w[1][0] == 0x02 and w[1][-1] == 0x03]
    print('疑似 Paperang 帧（0x02..0x03）：', len(paperang))
    print('写 handle 分布：', {f'0x{h:04x}': sum(1 for x in writes if x[0] == h)
                              for h in sorted(set(w[0] for w in writes))})

    out = writes if args.all else paperang
    print('\n===== 帧内容 =====')
    for i, (h, v, op) in enumerate(out):
        # 解析帧头：02 cmd id lenLo lenHi ...
        meta = ''
        if len(v) >= 6 and v[0] == 0x02 and v[-1] == 0x03:
            cmd, pid = v[1], v[2]
            dlen = v[3] | (v[4] << 8)
            meta = f' cmd=0x{cmd:02x} id={pid} dlen={dlen}'
        payload = v[5:-5] if len(v) >= 10 and v[0] == 2 and v[-1] == 3 else v
        head = hexb(v[:10])
        tail = hexb(v[-10:]) if len(v) > 10 else ''
        print(f'[{i:04d}] h=0x{h:04x} {op} len={len(v)}{meta}')
        print(f'      head: {head}')
        if len(v) > 10:
            print(f'      tail: {tail}  payload_len={len(payload)}')

    # 专门找打印数据帧（cmd=0x00），统计每帧 payload 长度 → 反推行宽
    datas = []
    for h, v, op in paperang:
        if len(v) >= 10 and v[1] == 0x00:
            dlen = v[3] | (v[4] << 8)
            datas.append(dlen)
    if datas:
        from collections import Counter
        c = Counter(datas)
        print('\n===== 打印数据帧(dlen)分布 =====')
        print('帧数：', len(datas), ' 各长度：', dict(c))
        g = __import__('math').gcd(*datas)
        print('最大公约数(gcd)：', g, '  → 若按整行切包，行宽字节数很可能是 gcd 或其约数')


if __name__ == '__main__':
    main()
