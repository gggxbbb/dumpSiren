# 01 — 基础设施:依赖/ESM集成/终端状态管理/文案表

**Status:** done

**What to build:** 会话应用的底座,spec:`.scratch/interactive-session/spec.md`。

1. **依赖**:`pnpm add terminal-kit`(3.1.4 已在 node_modules 缓存)+ `pnpm add -D @types/terminal-kit`。验证 ESM/CJS interop:`"type":"module"` 下 `import terminalKit from "terminal-kit"` 可用;验证 @types/terminal-kit 覆盖度,不足处(如 document 模型、drawImage 签名)在 `src/session/terminal-kit.d.ts` 里补最小声明。
2. **终端状态管理** `src/session/terminal.ts`:
   - `enterSession()`:进入全屏/alt screen(若用 fullscreen),记录并还原终端状态(光标/raw mode/隐藏光标)。
   - `exitSession()`:干净还原(显示光标/退出 alt screen/复位模式)。
   - `onExitCleanup(cb)`:注册退出清理(进程退出/Ctrl-C 时执行)。
   - 提供 `isTTY` 门控:非 TTY 进入会话 → 报错"需要交互式终端"退出码 1。
3. **中文文案表** `src/session/strings.ts`:全中文 UI 文案集中一处(状态条/操作栏/按钮/提示/确认/警示),导出常量。
4. **内核复用验证**:现有 `runSync` / `store.search` / `resolveTargets` / `downloadSongs` / `buildServer` 的签名确认可用(只读调用,不修改)。

**Blocked by:** 无

- [x] terminal-kit + @types 安装,ESM interop 冒烟(tsx 或编译后跑通一个 term.clear 调用)
- [x] enterSession/exitSession 正确还原终端状态;Ctrl-C 清理路径生效
- [x] 非 TTY 进入会话报错退出码 1
- [x] strings.ts 全中文文案表(主屏/搜索/下载/确认/警示全覆盖)
- [x] typecheck 绿;现有测试套件不受影响

**实施记录:** 交付 `src/session/{terminal.ts, strings.ts, terminal-kit.d.ts, kernel-contracts.ts}`;依赖 terminal-kit@3.1.4 + @types/terminal-kit@2.5.7。pty 冒烟:alt screen `\x1b[?1049h`/`\x1b[?1049l`、光标 `\x1b[?25l`/`\x1b[?25h` 往返正确;SIGINT 触发清理回调并退出 130;非 TTY 抛 `NotTTYError`(文案「需要交互式终端」)退出码 1。内核五签名经 `kernel-contracts.ts` 编译期断言对齐。
