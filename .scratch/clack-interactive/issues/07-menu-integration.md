# 07 — 裸命令主菜单 + 整合冒烟

**Status:** ready-for-agent

**What to build:** 收官票。

1. **主菜单**:裸 `dumpsiren`(无子命令、TTY)→ 先 `ffmpegGate()` → clack `intro` + 镜像状态头(DB 存在:歌曲数/专辑数;不存在:提示先 sync)+ `select` 五项:sync / search / download / dump / serve。选中后调用对应命令的**交互流程函数**(04/05/06 落地的那些——若它们的交互流程还埋在 cli.ts action 里,本票负责把流程函数抽出来供菜单复用,action 与菜单共用同一入口)。select 处 Ctrl-C 走 `cancelOrExit`。非 TTY 裸命令:现版(commander 打印 help)不变。
2. **整合检查**:全量 `pnpm build` + `pnpm test` + `pnpm typecheck` 全绿;`grep` 确认非 TTY 路径没有 import 链上的 clack 副作用(clack 只在 TTY 分支内被引用;顶层 import 可以,但任何 prompt 函数只能在 TTY 分支调用)。
3. **pty 冒烟**(hub pty 驱动真终端):裸命令菜单渲染并可选中;`search` 无参走 text prompt 出分组结果;`download` 无参走搜索→groupMultiselect;无 ffmpeg 环境下门槛 confirm 出现在首个交互元素之前。冒烟用 `--db` 指向一个种子测试库(可用现有测试的 seed 方式或真库),**不跑真 sync**。
4. 票据 01-06 的 checklist 逐项复核,spec 的"核心原则"逐条对照(尤其:非 TTY 零 clack、-y/--json 契约不变)。

**Blocked by:** 04 — search 分组;05 — download 交互;06 — 命令美化

- [ ] 裸命令 TTY 主菜单:ffmpegGate → 状态头 → select → 进入对应交互流程
- [ ] 交互流程函数复用:菜单与 action 共用,无重复实现
- [ ] build + test + typecheck 全绿
- [ ] pty 冒烟四条路径通过(菜单/search/download/ffmpeg 门槛)
- [ ] spec 原则逐条核对;01-06 checklist 复核
