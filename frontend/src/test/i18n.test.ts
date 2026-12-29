import { describe, expect, it } from "vitest";
import { translate } from "../i18n";
import { en } from "../i18n/en";
import { vi } from "../i18n/vi";

const VN_RE =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ]/;

const componentSources = import.meta.glob("../components/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("i18n dictionaries & component coverage", () => {
  it("keeps exact key parity between vi and en", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(vi).sort());
  });

  it("interpolates template parameters cleanly", () => {
    expect(translate("vi", "displayHighLatency", { rtt: 420 })).toContain("420 ms");
    expect(translate("en", "displayHighLatency", { rtt: 420 })).toContain("420 ms");
  });

  it("has zero hardcoded Vietnamese text inside frontend/src/components", () => {
    const entries = Object.entries(componentSources);
    expect(entries.length).toBeGreaterThan(10);

    const offenders: string[] = [];
    for (const [file, source] of entries) {
      const lines = source.split("\n");
      lines.forEach((rawLine, idx) => {
        const line = rawLine.trim();
        if (line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) return;
        if (/\.test\(sc\.group/.test(line)) return;
        // Language endonym always renders in its native script
        if (line === 'vi: "Tiếng Việt",') return;
        if (VN_RE.test(line)) {
          offenders.push(`${file}:${idx + 1}: ${line}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
