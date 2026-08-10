/**
 * terminal-kit 类型补充:只补 @types/terminal-kit 未覆盖、本项目用到的部分。
 *
 * 已核实的覆盖情况(terminal-kit@3.1.4 vs @types/terminal-kit@2.5.7):
 * - Terminal 方法(fullscreen / hideCursor / clear / grabInput / reset /
 *   moveTo / styleReset / drawImage / gridMenu / progressBar / inputField /
 *   yesOrNo / singleColumnMenu / processExit)与 ScreenBufferHD(含
 *   loadImage)均有类型,无需补充。
 * - 缺失:document 模型(Document/Element/Container/Text/Button/TextBox/
 *   EditableTextBox / SelectList 系列 / ColumnMenu 系列等模块级导出)与
 *   spChars(制表符字形表)。本文件按本项目实际用法补最小声明,后续票据
 *   用到更多 document 类时在此扩展。
 */
export {};
declare module "terminal-kit" {
  namespace Terminal {
    /**
     * progressBar 固定坐标选项。runtime 支持 x/y(lib/progressBar.js:
     * options.y 设置后直接就绪并画在指定行),@types/terminal-kit 缺失。
     */
    interface ProgressBarOptions {
      /** 进度条起始列(配合 y 使用)。 */
      x?: number | undefined;
      /** 进度条所在行(设置后无需光标定位,立即就绪)。 */
      y?: number | undefined;
    }
  }

  /** 所有 document 元素的公共构造选项(仅列本项目用到的)。 */
  interface ElementOptions {
    parent?: Element | undefined;
    /** 绘制目标:Terminal 或 ScreenBufferHD。 */
    outputDst?: Terminal | ScreenBufferHD | undefined;
    /** 输入事件源(键盘/鼠标),整屏 Document 必传 Terminal。 */
    eventSource?: Terminal | undefined;
    x?: number | undefined;
    y?: number | undefined;
    width?: number | undefined;
    height?: number | undefined;
    content?: string | readonly string[] | undefined;
    contentHasMarkup?: boolean | "ansi" | "legacyAnsi" | undefined;
    hidden?: boolean | undefined;
    disabled?: boolean | undefined;
    key?: string | undefined;
    label?: string | undefined;
    noInput?: boolean | undefined;
    noDraw?: boolean | undefined;
    /** 其余选项按需透传(如 autoWidth / autoHeight / attr / textAttr)。 */
    [name: string]: unknown;
  }

  /** document 模型基类。 */
  class Element {
    constructor(options?: ElementOptions);
    elementType: string;
    document: Document | null;
    parent: Element | null;
    children: Element[];
    x: number;
    y: number;
    width: number;
    height: number;
    hidden: boolean;
    disabled: boolean;
    /** 挂载子元素(库内实现为 Element.prototype.attach)。 */
    attach(child: Element, id?: string): void;
    destroy(isSubDestroy?: boolean, noDraw?: boolean): void;
    on(event: string, fn?: any, options?: any): this;
    off(event: string, fn?: any): this;
  }

  class Container extends Element {}

  /** 整屏文档:挂到 Terminal 上,统一分发键盘/鼠标/resize 事件。 */
  class Document extends Container {
    constructor(options?: ElementOptions);
    draw(): void;
    giveFocusTo(element: Element, type?: string): boolean;
  }

  /** 文本元素(状态条 / 标签 / 组头)。 */
  class Text extends Element {
    setContent(
      content: string | readonly string[],
      hasMarkup?: boolean | string,
      dontDraw?: boolean,
      dontResize?: boolean,
    ): void;
  }

  class Button extends Element {}
  class ToggleButton extends Element {}
  class TextBox extends Element {}
  class EditableTextBox extends TextBox {}
  class SelectList extends Element {}
  class SelectListMulti extends Element {}
  class ColumnMenu extends Element {}
  class ColumnMenuMulti extends Element {}

  /** 制表符/符号字形表(lib/spChars.js)。 */
  const spChars: Record<string, string>;
}
