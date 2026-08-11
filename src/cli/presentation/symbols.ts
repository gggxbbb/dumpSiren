/** 符号体系:◆ ✓ ✗ ! · › ○;unicode 不支持时落 ASCII fallback(* OK ERR ! · > -)。 */
export interface Symbols {
  section: string;
  success: string;
  error: string;
  warning: string;
  info: string;
  pointer: string;
  cancelled: string;
}

export function symbolsFor(unicode: boolean): Symbols {
  return unicode
    ? { section: "◆", success: "✓", error: "✗", warning: "!", info: "·", pointer: "›", cancelled: "○" }
    : { section: "*", success: "OK", error: "ERR", warning: "!", info: "·", pointer: ">", cancelled: "-" };
}
