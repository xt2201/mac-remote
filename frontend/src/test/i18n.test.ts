import { describe, expect, it } from "vitest";
import { translate } from "../i18n";
import { en } from "../i18n/en";
import { vi } from "../i18n/vi";

describe("i18n dictionaries", () => {
  it("keeps exact key parity between vi and en", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(vi).sort());
  });

  it("interpolates template parameters cleanly", () => {
    expect(translate("vi", "displayHighLatency", { rtt: 420 })).toContain("420 ms");
    expect(translate("en", "displayHighLatency", { rtt: 420 })).toContain("420 ms");
  });
});
