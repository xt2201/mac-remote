/** NFC code-point live diff for Vietnamese Telex/VNI and emoji-safe realtime typing. */

export interface LiveDiffResult {
  prev: string;
  cur: string;
  backspaces: number;
  added: string;
  changed: boolean;
}

export function computeLiveDiff(prevRaw: unknown, curRaw: unknown): LiveDiffResult {
  const prev = String(prevRaw ?? "").normalize("NFC");
  const cur = String(curRaw ?? "").normalize("NFC");
  if (prev === cur) {
    return { prev, cur, backspaces: 0, added: "", changed: false };
  }
  const prevChars = Array.from(prev);
  const curChars = Array.from(cur);
  let k = 0;
  const minLen = Math.min(prevChars.length, curChars.length);
  while (k < minLen && prevChars[k] === curChars[k]) {
    k += 1;
  }
  const backspaces = prevChars.length - k;
  const added = curChars.slice(k).join("");
  return { prev, cur, backspaces, added, changed: backspaces > 0 || added.length > 0 };
}
