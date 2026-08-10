# 08 — 终端图片:能力检测 + 多协议渲染器(Kitty 优先)

**Status:** done

**What to build:** 重写 `src/terminal-image.ts` 为「检测 + 多协议适配」架构(spec 冻结契约 + ADR-0006;本票**废止**票 02 的 sixel-only 实现与自研 sixel 编码器——WT 实测渲染成满屏噪点)。

1. `ImageRenderer` 接口(spec 契约,含 `kind` / `supported()` / `render()` / `clear()`)。
2. 三个渲染器:
   - **kitty**(首选):sharp 把输入转成 PNG buffer → base64 → APC `ESC_Ga=T,f=100` 序列,4096 字节分块(`m=1` 续传 / `m=0` 收尾),`ESC\` 终止。`clear()` 输出删除序列(`a=d`);支持 image id。
   - **iterm2**:原图 buffer(不强制转码,按原始格式或 PNG)→ base64 → `ESC]1337;File=inline=1;preserveAspectRatio=1;…:<base64>` + BEL。`clear()` 返回 ""。
   - **sixel**(仅 fallback):sharp → raw RGBA → `sixel` 包的编码 API(`image2sixel`/`sixelEncode`,读 `node_modules/sixel` 的实际签名,别凭记忆)。`clear()` 返回 ""。
3. `detectRenderer(env = process.env): ImageRenderer | null`,优先级 kitty > iterm2 > sixel:
   - kitty ← `TERM` 含 "kitty" / `KITTY_WINDOW_ID` 存在 / `TERM_PROGRAM` ∈ {WezTerm, ghostty, kitty}
   - iterm2 ← `TERM_PROGRAM` = "iTerm.app"
   - sixel ← `WT_SESSION` 存在 / `TERM` 含 "sixel" / `TERM` ∈ {foot, mlterm} / `TERM_PROGRAM` = "mintty"
   - 都不命中 → null
4. `renderCoverImage(coverUrl, opts?)`:fetch(可注入,>20MB 拒绝)→ detect(env)→ 无渲染器返回 `null` → renderer.render(buffer)。fetch/解码失败抛错(调用方已有 catch)。
5. **clean cutover**:删除旧 `coverToSixel` 与全部手搓 sixel 代码;`src/search/grouped-render.ts` 的调用点改到 `renderCoverImage`(返回 null → 跳过图片行,与现 catch 语义一致)。旧测试 `tests/terminal-image.test.ts` 删除,按下面验收重写。

**Blocked by:** 无(修订 02)

- [x] `ImageRenderer` 三实现符合契约;kitty 序列分块/m 标志/终止符正确;iterm2 OSC 1337 头+base64+BEL;sixel 走 `sixel` 包
- [x] 检测矩阵全分支 + 优先级(WezTerm → kitty 而非 sixel;WT_SESSION → sixel)
- [x] `renderCoverImage`:无渲染器 → null;fetch 失败/超尺寸 → 抛错;命中渲染器 → 返回对应序列
- [x] `coverToSixel` 与手搓编码器彻底移除;grouped-render.ts 调用点已迁移;grep 无残留引用
- [ ] 测试:检测矩阵 env fixture;kitty/iterm2 序列结构断言;sixel 真实小图端到端(introducer..FINALIZER);renderCoverImage 四分支。只跑本测试文件 + grouped-render 测试 + typecheck

## Comments

2026-08-10 真机验证(Windows Terminal,WT_SESSION → sixel 路径):图片位置/尺寸正确、文字不被破坏,但图像内容横向涂抹失真(与 500x500 原图比对确认)。kitty/iterm2 路径本机无法验证(WT 不支持)。**结论:架构与序列结构正确,sixel 编码管线(`sixel` 包 → WT)存在保真缺陷,不再深挖——终端图片层整体将迁往 terminal-kit(见 `.scratch/terminal-kit-migration/spec.md`),由成熟库的实现替代。**
