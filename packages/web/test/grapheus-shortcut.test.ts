// @vitest-environment jsdom
// Grapheus kısayolu: basılan tuşlar Electron kısayol biçimine çevrilir.

import { describe, expect, it } from "vitest";
import { comboOf } from "../src/colloquium/GrapheusSettings.tsx";

const press = (code: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}, key = "x") => ({
  key,
  code,
  metaKey: !!mods.meta,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
});

describe("Grapheus kısayolu", () => {
  it("harf, rakam, boşluk ve noktalama tuşlarını fiziksel tuşa göre okur", () => {
    // macOS'ta ⌥G "©" üretir; kısayol yine G olur.
    expect(comboOf(press("KeyG", { alt: true }, "©"))).toBe("Alt+G");
    expect(comboOf(press("Space", { alt: true, shift: true }, " "))).toBe("Alt+Shift+Space");
    expect(comboOf(press("Digit5", { meta: true, shift: true }))).toBe("Command+Shift+5");
    expect(comboOf(press("Period", { ctrl: true, alt: true }))).toBe("Control+Alt+.");
    expect(comboOf(press("ArrowUp", { meta: true, alt: true }))).toBe("Command+Alt+Up");
  });
  it("yalnızca değiştiriciye basılınca bekler; değiştiricisiz tuşu reddeder, F tuşlarını tek başına kabul eder", () => {
    expect(comboOf(press("ShiftLeft", { shift: true }, "Shift"))).toBeNull();
    expect(comboOf(press("KeyA", {}, "a"))).toBe("invalid");
    expect(comboOf(press("F9", {}, "F9"))).toBe("F9");
    expect(comboOf(press("IntlBackslash", { alt: true }))).toBe("invalid");
  });
});
