# 02 — sixel 封面渲染(terminal-image.ts)

**Status:** done

> **Superseded by 08**(2026-08-10):手搓 sixel 编码器在 Windows Terminal 实测渲染为噪点;用户裁定改为「能力检测 + 多协议(Kitty→iTerm2→sixel fallback)」架构,见 ADR-0006。本票的 `coverToSixel` 与自研编码器已被 08 移除。

**What to build:** 新建 `src/terminal-image.ts`,导出冻结契约(见 spec):

```ts
export async function coverToSixel(
  coverUrl: string,
  opts?: { maxWidthPx?: number; fetchImpl?: typeof fetch },
): Promise<string>
```

- fetch 封面字节(默认全局 fetch,可注入;>20MB 拒绝);magic bytes 判定 JPEG(`FF D8`)/ PNG(`89 50 4E 47`),都不是则抛错。
- 解码:JPEG 用 `jpeg-js`,PNG 用 `pngjs`(新增这两个纯 JS 依赖,`pnpm add jpeg-js pngjs` + `pnpm add -D @types/jpeg-js`;pngjs 自带类型)。alpha 合成到黑底。
- 最近邻等比缩放:宽 ≤ `maxWidthPx`(默认 256)。
- 量化到 256 色调色板:216 色 RGB 立方(6x6x6)+ 40 级灰阶。
- sixel 编码输出:`ESC P q` 开头,调色板定义 `#<n>;2;<r>;<g>;<b>`(0-100 标度),行间 `-`,同行颜色切换 `#<n>`,RLE `!<count><char>`,`ESC \` 收尾。返回完整字符串,调用方直接 `process.stdout.write`。
- 抛错路径(fetch 失败/超尺寸/无法解码)由调用方 catch 后静默跳过图片——本模块不打印、不兜底。

**原则:永远相信终端足够现代。禁止终端能力探测、禁止降级链。**

**Blocked by:** 无

- [x] `coverToSixel` 符合契约,默认 256px 宽,等比
- [x] JPEG/PNG magic 判定,其他格式抛错;>20MB 抛错
- [x] 自研 sixel 编码器:起止序列、调色板、RLE 正确
- [x] 依赖仅 +jpeg-js +pngjs(纯 JS,无原生)
- [x] 新测试:已知小尺寸 RGBA fixture(经编码路径)→ 断言输出结构(ESC P q 开头/ESC \ 收尾/调色板行/RLE 段);magic 判定;超尺寸拒绝。可用内联构造的最小 PNG 字节做端到端。只跑本测试文件 + typecheck
