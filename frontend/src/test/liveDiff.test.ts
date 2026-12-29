import { describe, expect, it } from "vitest";
import { computeLiveDiff } from "../core/liveDiff";

describe("core/liveDiff", () => {
  it("reports unchanged when NFC-equivalent Vietnamese strings match", () => {
    const nfd = "e\u0302\u0301"; // decomposed ế
    const nfc = "ế";
    expect(computeLiveDiff(nfd, nfc).changed).toBe(false);
  });

  it("handles Vietnamese Telex composition replacement", () => {
    expect(computeLiveDiff("tie", "tiế")).toEqual({
      prev: "tie",
      cur: "tiế",
      backspaces: 1,
      added: "ế",
      changed: true,
    });
  });

  it("handles emoji code-points without splitting surrogate pairs", () => {
    expect(computeLiveDiff("hi 🚀", "hi ")).toEqual({
      prev: "hi 🚀",
      cur: "hi ",
      backspaces: 1,
      added: "",
      changed: true,
    });
  });
});
