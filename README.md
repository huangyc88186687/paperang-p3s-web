# Paperang P3S 网页打印机

![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![Protocol: A5](https://img.shields.io/badge/protocol-A5%20%7C%20Web%20Bluetooth-blue.svg)

用浏览器直接控制 **Paperang / 喵喵机 P3S** 错题打印机打印图片，全程不装 App、不用电脑客户端。

纯前端单文件页面，基于 **Web Bluetooth**，Chrome / Edge 打开即用。

```
p3s.html          主程序（单文件，零依赖，双击即用）
verify_a5.mjs     协议自检脚本：与权威实现逐字节对照（16 项）
crc_probe.html    BLE/CRC 诊断页：排查连接与回包问题
tools/parse_hci.py  btsnoop / HCI 日志解析器
```

---

## 快速开始

Web Bluetooth 要求**安全上下文**（`https://` 或 `localhost`），直接双击 `file://` 打开会连不上。用任意静态服务器：

```bash
python -m http.server 8848 --bind 127.0.0.1
# 浏览器打开 http://127.0.0.1:8848/p3s.html
```

或 `npx serve .` / VS Code Live Server。

### 操作顺序

1. **关掉手机蓝牙**，或强制退出打印机官方 App
   > 打印机同一时间只接受一个 BLE 客户端。官方 App 占着连接时，
   > 你写进去的字节它一律不理 —— 表现就是「写成功、零回应、不出纸」。
2. 点「**连接打印机**」，在系统弹窗里选 `Paperang_P3S`
3. 点「**探测协议 + 读设备信息**」—— 会自动识别协议并读出型号 / 版本 / SN / 电量
4. 点「**宽度对比**」确定真实行宽（见下）
5. 选图片 → 点「打印这张图」

---

## 协议

P3S 新固件使用 **A5 协议族**，不是老款 `02 … 03` 帧。这一点决定了成败：
用老协议发包会「写入成功但打印机完全不理」。

### 帧结构

```
A5 01 | payload_len (u16 LE) | payload | crc32 (u32 LE) | 5A
```

### 载荷结构

```
domain (u8) | command (u8) | kind (u8) | args_len (u16 LE) | args
```

### CRC

`crc32(payload, 0x35769521)` —— **zlib 语义**（seed 传入、`zlib.crc32(data, seed)`）。
注意它等价于 Go 的 `crc32.Update(0x35769521, crc32.IEEETable, data)`。

> 老协议（旧机型）用**同一个种子**，但外层帧不同。页面里两条通道都保留了。

### 关键命令

| 动作 | domain | command | kind | args |
|---|---|---|---|---|
| 读能力 | `0x01` | `0x01` | `0x02` | — |
| 读 SN | `0x01` | `0x02` | `0x02` | — |
| 读电量 | `0x01` | `0x0B` | `0x02` | — |
| 读版本 | `0x01` | `0x15` | `0x02` | — |
| 打印状态 | `0x05` | `0x0F` | `0x01` | `00 00` |
| 设置浓度 | `0x05` | `0x11` | `0x03` | `density, 00` |
| 开始光栅 | `0x05` | `0x19` | `0x01` | `00 00` |
| 打印数据 | `0x05` | `0x1B` | `0x01` / `0x03` | 见下 |
| 结束 | `0x05` | `0x22` | `0x01` | `02 00 00 00` |

### 打印数据 args（RawBT 风格）

```
chunk_no (u16) | (len+8) (u16) | 01 | width_bytes | 00 00 00 00 | len (u16) | 光栅数据
```

`kind=0x01` 为普通包，`kind=0x03` 为最后一包。

### 约束

| 项 | 值 | 来源 |
|---|---|---|
| 单帧上限 | 237 字节 | 协议常量 |
| 打印帧固定开销 | 26 字节 | 协议常量 |
| 每包间隔 | 10 ms | 协议常量 |
| 每包行数 | `floor((237-26) / width_bytes)` | 必须整行对齐 |
| 纵向步进 | 0.08472 mm/行 | 实测标定（300dpi） |
| 位序 | MSB-first，黑 = 1 | 与官方 `pw_script.js` 一致 |

位序和切包这两条最容易踩坑：LSB-first 会让图像碎成噪点；
切包不对齐整行会出现斜纹撕裂。

---

## 行宽

打印头宽度决定每行字节数。P3S 标称 **3 寸 / 80mm 纸 / 300dpi**，按此推算：

```
80 mm × 300 dpi ÷ 25.4 = 944 点 → 118 字节/行
```

页面里提供两个定案工具：

- **宽度对比** —— 同一张纸上竖排 118 / 112 / 96 三段黑条，
  右缘与纸右缘齐平的那档就是真实行宽。
- **分半测宽** —— 左半黑右半白。黑块右缘贴着纸右缘，
  说明打印头宽度 = 黑块右缘位置；黑块实测宽度(mm) × 11.81 = 点数，÷ 8 = 字节。

> 注：热敏打印头两侧有物理边距，黑条不可能 100% 顶到纸边，
> 留白 1～3 mm 属正常。

---

## 自检

```bash
node verify_a5.mjs
```

把页面里的 A5 实现与权威实现逐字节对照（CRC、封帧、载荷、TLV、
位打包、坏帧拒绝等 16 项）。全部通过才会输出 `✓`。

---

## 排错

| 现象 | 原因 |
|---|---|
| 写入成功但零回应、零出纸 | 手机官方 App 占着 BLE 连接，或用的是老协议帧 |
| 图像碎成噪点 | 位序错了，应为 MSB-first |
| 图像斜切、撕裂 | 切包没有按整行字节数对齐 |
| 两侧有大片白边 | 行宽设大了，打印机只取前 N 字节 |
| 文字被压扁 | 纵向步进不是 0.08472 mm/行 |
| `GATT operation already in progress` | GATT 操作未串行化，需排队 |
| 选设备时找不到打印机 | 打印机只能被一个客户端连接，先关掉其他 App |

---

## 致谢与来源

协议细节来自以下公开实现与逆向成果：

- [`wyrtensi/paperang-cli`](https://github.com/wyrtensi/paperang-cli) —— A5 协议完整实现与测试向量
- [`mdj2812/paperang-p2-lib`](https://github.com/mdj2812/paperang-p2-lib) —— 机型参数与打印抽象
- [`hansel163/paperang_printer`](https://github.com/hansel163/paperang_printer) —— 老协议（`02…03`）实现
- Paperang 官方 PC 客户端内嵌的 `libprw.dll`（Go 实现）—— CRC 种子与帧结构经机器码核对确认

另参考了 `paperang-web` 的 `pw_script.js`（位序与切包规则）。

**本项目与 Paperang / 喵喵机官方无任何关联。**
商标与产品名称归各自权利人所有。

---

## License

MIT
