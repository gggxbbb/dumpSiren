import { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";

/** 内存 Writable:收集写入文本,默认非 TTY、80 列。 */
export class MemoryStream extends Writable {
  chunks: string[] = [];
  isTTY = false;
  columns = 80;

  override _write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(String(chunk));
    callback();
  }

  get text(): string {
    return this.chunks.join("");
  }

  get stripped(): string {
    return stripVTControlCharacters(this.text);
  }
}

