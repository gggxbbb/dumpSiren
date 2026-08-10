/**
 * 批量下载视图(票 06):target 输入 → 解析展开 → 确认面板 → ffmpeg 门槛 → 进度面板。
 *
 * - 批量入口:输入 apt 风格 target(CID / glob *? / 模糊,多个用空格/逗号分隔),
 *   Enter 解析(内核 resolveTargets);零命中报中文错误并停留在输入态。
 * - 确认面板:专辑分组多选,默认全选;↑↓ 移动、Space 整组增减、A 全选、N 全不选;
 *   解析中的零命中 target 以错误行提示(其余 target 照常)。
 * - ffmpeg 门槛双管齐下(1/2):下载发起时 resolveFfmpeg 无果 → 弹确认
 *   (continue 为 wav + sidecar,取消回确认面板);进度面板顶部另有常驻警示条(面板内实现)。
 * - 确认后进入进度面板(components/progress-panel.ts);下载完成自动回主屏。
 *
 * 本视图不接线 app 路由(07 做);onExit 回调即"回主屏"出口。
 * 输入模型与网格组件一致:focus() 后监听 term key,手动累积输入(非 inputField),
 * 避免与主循环 grabInput 的按键分发冲突。
 */
import type { Terminal } from "terminal-kit";
import type { SpawnImpl } from "../../download/downloader.js";
import { coverUrlForStore } from "../../download/downloader.js";
import { resolveFfmpeg as resolveFfmpegKernel } from "../../download/ffmpeg.js";
import type { LibraryRow, Store } from "../../types.js";
import { STRINGS } from "../strings.js";
import { truncateByDisplayWidth, displayWidthOfStr } from "../components/grid.logic.js";
import { createProgressPanel, type ProgressPanel } from "../components/progress-panel.js";
import {
  buildDownloadPlan,
  initialConfirmState,
  parseTargets,
  selectedCount,
  selectedSongs,
  toggleAll,
  toggleGroup,
  totalCount,
  type ConfirmState,
  type DownloadPlan,
} from "./download.logic.js";

export interface DownloadFlowOptions {
  term: Terminal;
  store: Store;
  /** 流程结束(下载完成自动返回 / 用户逐级返回)→ 回主屏。 */
  onExit(): void;
  /** 下载目录;缺省 ./siren-library(与旧 CLI 一致)。 */
  dir?: string;
  force?: boolean;
  lyric?: boolean;
  /** ffmpeg 解析注入(冒烟/测试固定结果);缺省用内核 resolveFfmpeg。 */
  resolveFfmpegImpl?: () => string | undefined;
  /** 下载器注入(冒烟/测试用假 fetch / spawn)。 */
  fetchImpl?: typeof fetch;
  spawnImpl?: SpawnImpl;
  /** 阶段切换观察钩子(冒烟断言用;生产接线方可不传)。 */
  onPhaseChange?: (phase: DownloadFlowPhase) => void;
}

export interface DownloadFlow {
  render(): void;
  focus(): void;
  destroy(): void;
}

export type DownloadFlowPhase = "input" | "confirm" | "gate" | "progress";

const INPUT_MAX_LENGTH = 300;

export function createDownloadFlow(opts: DownloadFlowOptions): DownloadFlow {
  const { term, store } = opts;
  const resolveFfmpeg = opts.resolveFfmpegImpl ?? resolveFfmpegKernel;

  let phase: DownloadFlowPhase = "input";
  let destroyed = false;
  let keyListenerAttached = false;
  let inputText = "";
  let inputError: string | null = null;
  let plan: DownloadPlan | null = null;
  let confirm: ConfirmState | null = null;
  let confirmCursor = 0;
  let confirmError: string | null = null;
  let ffmpeg: string | undefined = undefined;
  let panel: ProgressPanel | null = null;

  function setPhase(next: DownloadFlowPhase): void {
    if (phase === next) return;
    phase = next;
    opts.onPhaseChange?.(next);
  }

  // ---------- 输入态 ----------

  function submitTargets(): void {
    const targets = parseTargets(inputText);
    if (targets.length === 0) {
      inputError = STRINGS.download.noTargets;
      render();
      return;
    }
    const next = buildDownloadPlan(store, targets);
    if (next.songs.length === 0) {
      // 零命中报错(中文):逐个 target 展示,全部失败时补一句总提示
      const details = next.errors
        .map((error) => STRINGS.download.targetError(error.target))
        .join("; ");
      inputError = details.length > 0 ? `${details}; ${STRINGS.download.noTargets}` : STRINGS.download.noTargets;
      render();
      return;
    }
    inputError = null;
    plan = next;
    confirm = initialConfirmState(next);
    confirmCursor = 0;
    confirmError = null;
    setPhase("confirm");
    render();
  }

  function onInputKey(key: string): void {
    switch (key) {
      case "ENTER":
      case "KP_ENTER":
        submitTargets();
        return;
      case "ESCAPE":
        opts.onExit();
        return;
      case "BACKSPACE":
        if (inputText.length > 0) {
          inputText = inputText.slice(0, -1);
          render();
        }
        return;
      case "SPACE":
        if (inputText.length < INPUT_MAX_LENGTH) {
          inputText += " ";
          render();
        }
        return;
      default:
        if (key.length === 1 && inputText.length < INPUT_MAX_LENGTH) {
          inputText += key;
          render();
        }
        return;
    }
  }

  // ---------- 确认态 ----------

  /** 确认 → 下载发起:ffmpeg 门槛(双管齐下之 1)。 */
  function confirmAndStart(): void {
    if (confirm === null) return;
    if (selectedCount(confirm) === 0) {
      confirmError = STRINGS.download.nothingSelected;
      render();
      return;
    }
    confirmError = null;
    const found = resolveFfmpeg();
    if (found === undefined) {
      ffmpeg = undefined;
      setPhase("gate");
      render();
      return;
    }
    ffmpeg = found;
    startDownload();
  }

  function startDownload(): void {
    if (confirm === null) return;
    const songs = selectedSongs(confirm);
    detachListener();
    setPhase("progress");
    panel = createProgressPanel({
      term,
      songs,
      ffmpeg,
      dir: opts.dir ?? "./siren-library",
      force: opts.force ?? false,
      lyric: opts.lyric ?? true,
      coverUrlFor: coverUrlForStore(store),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.spawnImpl ? { spawnImpl: opts.spawnImpl } : {}),
      onExit: () => {
        // 下载完成自动回主屏 / 用户返回 / 取消剩余 → 统一出口
        opts.onExit();
      },
    });
    panel.focus();
    panel.start(songs);
  }

  function onConfirmKey(key: string): void {
    if (confirm === null) return;
    switch (key) {
      case "UP":
        if (confirmCursor > 0) {
          confirmCursor -= 1;
          render();
        }
        return;
      case "DOWN":
        if (confirmCursor < confirm.groups.length - 1) {
          confirmCursor += 1;
          render();
        }
        return;
      case "SPACE":
        confirm = toggleGroup(confirm, confirmCursor);
        render();
        return;
      case "a":
      case "A":
        confirm = toggleAll(confirm, true);
        render();
        return;
      case "n":
      case "N":
        confirm = toggleAll(confirm, false);
        render();
        return;
      case "ENTER":
      case "KP_ENTER":
        confirmAndStart();
        return;
      case "ESCAPE":
        setPhase("input");
        render();
        return;
      default:
        return;
    }
  }

  // ---------- ffmpeg 门槛确认态 ----------

  function onGateKey(key: string): void {
    switch (key) {
      case "y":
      case "Y":
      case "ENTER":
      case "KP_ENTER":
        ffmpeg = undefined;
        startDownload();
        return;
      case "n":
      case "N":
      case "ESCAPE":
        setPhase("confirm");
        render();
        return;
      default:
        return;
    }
  }

  // ---------- 渲染 ----------

  function drawBox(x1: number, y1: number, x2: number, y2: number, title: string): void {
    if (x2 <= x1 || y2 <= y1) return;
    const fill = Math.max(0, x2 - x1 - 3 - displayWidthOfStr(title));
    term.moveTo(x1, y1)(`┌ ${title} ${"─".repeat(fill)}┐`);
    for (let y = y1 + 1; y < y2; y++) {
      term.moveTo(x1, y)("│");
      term.moveTo(x2, y)("│");
    }
    term.moveTo(x1, y2)(`└${"─".repeat(Math.max(0, x2 - x1 - 1))}┘`);
  }

  /** 按显示宽度换行(截断不劈开宽字符)。 */
  function wrapText(text: string, maxWidth: number): string[] {
    const lines: string[] = [];
    let rest = text;
    while (rest.length > 0 && lines.length < 20) {
      const fit = truncateByDisplayWidth(rest, maxWidth);
      lines.push(fit);
      rest = rest.slice(fit.length);
    }
    return lines;
  }

  function renderInput(): void {
    term.clear();
    term.moveTo(1, 1).eraseLine()(`^+^W${STRINGS.app.views.download}`);
    term.moveTo(1, 3).eraseLine()(`^K${STRINGS.download.targetPrompt}`);
    term.moveTo(1, 4).eraseLine()(`^W> ${inputText}▎`);
    if (inputError !== null) {
      term.moveTo(1, 6).eraseLine()(`^R${truncateByDisplayWidth(inputError, term.width - 1)}`);
    }
    term.moveTo(1, term.height).eraseLine()(`^K${STRINGS.download.inputHint}`);
  }

  function renderConfirm(): void {
    if (confirm === null || plan === null) return;
    term.clear();
    term.moveTo(1, 1).eraseLine()(`^+^W${STRINGS.download.confirmTitle}`);
    term.moveTo(1, 2).eraseLine()(`^K${STRINGS.download.confirmBody(totalCount(confirm))}`);
    let y = 3;
    if (plan.errors.length > 0) {
      const details = plan.errors.map((error) => STRINGS.download.targetError(error.target)).join("; ");
      term.moveTo(1, y).eraseLine()(`^R${truncateByDisplayWidth(details, term.width - 1)}`);
      y += 1;
    }
    term.moveTo(1, y).eraseLine()(
      `^K${STRINGS.download.selectedCount(selectedCount(confirm), totalCount(confirm))}`,
    );
    y += 1;
    const groupHeight = Math.max(1, term.height - y - 2);
    const maxStart = Math.max(0, confirm.groups.length - groupHeight);
    const windowStart = Math.min(
      maxStart,
      Math.max(0, confirmCursor - Math.floor(groupHeight / 2)),
    );
    for (let i = 0; i < groupHeight; i++) {
      const lineY = y + i;
      term.moveTo(1, lineY).eraseLine();
      const group = confirm.groups[windowStart + i];
      if (group === undefined) continue;
      const name = group.group.albumName === "" ? STRINGS.download.singlesGroup : group.group.albumName;
      const text = STRINGS.download.groupRow(group.selected, name, group.group.songs.length);
      const fit = truncateByDisplayWidth(text, term.width - 1);
      if (windowStart + i === confirmCursor) term(`^#^W^+^k${fit}`);
      else term(`^K${fit}`);
    }
    if (confirmError !== null) {
      term.moveTo(1, term.height - 1).eraseLine()(`^R${confirmError}`);
    } else {
      term.moveTo(1, term.height - 1).eraseLine()(`^K${STRINGS.download.confirmHint}`);
    }
  }

  function renderGate(): void {
    term.clear();
    const boxW = Math.min(term.width - 4, 64);
    const boxH = 6;
    const x1 = Math.max(1, Math.floor((term.width - boxW) / 2));
    const y1 = Math.max(1, Math.floor((term.height - boxH) / 2));
    drawBox(x1, y1, x1 + boxW - 1, y1 + boxH - 1, STRINGS.confirm.ffmpegTitle);
    const bodyLines = wrapText(STRINGS.confirm.ffmpegBody, boxW - 4);
    const maxBody = Math.min(bodyLines.length, boxH - 3);
    for (let i = 0; i < maxBody; i++) {
      term.moveTo(x1 + 2, y1 + 1 + i).eraseLine()(`^K${bodyLines[i]}`);
    }
    const prompt = `[Y] ${STRINGS.confirm.ffmpegYes} · [N] ${STRINGS.confirm.ffmpegNo}`;
    term.moveTo(x1 + 2, y1 + boxH - 2).eraseLine()(`^+^W${prompt}`);
  }

  function render(): void {
    if (destroyed) return;
    switch (phase) {
      case "input":
        renderInput();
        return;
      case "confirm":
        renderConfirm();
        return;
      case "gate":
        renderGate();
        return;
      case "progress":
        panel?.render();
        return;
    }
  }

  // ---------- 输入 / 生命周期 ----------

  function onKey(key: string): void {
    if (destroyed) return;
    switch (phase) {
      case "input":
        onInputKey(key);
        return;
      case "confirm":
        onConfirmKey(key);
        return;
      case "gate":
        onGateKey(key);
        return;
      case "progress":
        // 进度面板由自身监听器处理;本监听器在进入 progress 前已 detach
        return;
    }
  }

  function attachListener(): void {
    if (!keyListenerAttached) {
      keyListenerAttached = true;
      term.on("key", onKey);
    }
  }

  function detachListener(): void {
    if (keyListenerAttached) {
      keyListenerAttached = false;
      term.off("key", onKey);
    }
  }

  function focus(): void {
    if (phase === "progress") {
      panel?.focus();
      return;
    }
    attachListener();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    detachListener();
    panel?.destroy();
    panel = null;
  }

  return { render, focus, destroy };
}
