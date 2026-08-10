# 06 — sync / serve / dump 美化

**Status:** ready-for-agent

**What to build:** 三个命令的 TTY 美化,非 TTY 全部走现版路径:

1. **sync**:TTY 下用 clack `spinner` 替代 `\r` 行——开始 `Syncing SIREN metadata…`,进度消息 `songs 450/898` → `albums 12/120`(spinner.message 更新),完成 `outro` 汇总(`sync complete: N Songs, M Albums`,沿用现版文案),失败 spinner.stop + 错误退出码 1(现版语义)。非 TTY:现版(无 `\r`,只打最终汇总)不动。sync 无交互元素,**不触发 ffmpegGate**。
2. **serve**:启动成功后 clack `note` 展示 `http://host:port`(TTY;非 TTY 保持现版 console.log 行)。ffmpeg 未解析时 `ffmpegWarn()` 一行(serve 消费 ffmpeg 但无交互)。
3. **dump**:commander `requiredOption("--format")` 降级为普通 `option`;TTY 缺 `--format` → clack `select`(json/csv/xml,`cancelOrExit`);非 TTY 缺 `--format` → 报错(现版 commander 的 required 报错语义,可手工 `console.error` + 退出码 1,信息风格贴近 commander 原报错)。dump **不触发** ffmpegGate(spec 明确豁免)。`--out`/`--album` 行为不变。

**Blocked by:** 03 — 交互原语

- [ ] sync TTY:spinner 进度 + outro 汇总;非 TTY 输出不变;失败路径退出码 1
- [ ] serve TTY:URL note + ffmpegWarn;非 TTY 现版日志行
- [ ] dump:requiredOption 降级;TTY 缺 format → select;非 TTY 缺 format → 报错退出码 1
- [ ] 现有测试(含 server/dump)全绿;typecheck 通过
