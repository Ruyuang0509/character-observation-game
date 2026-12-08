import { describe, expect, it } from "vitest";

import { createKeyVault } from "./key-vault.js";

describe("KeyVault", () => {
  it("只透過 callback 提供金鑰，序列化與字串化一律遮蔽", () => {
    const vault = createKeyVault();
    vault.set("  sk-ant-CANARY-vault-test  ");

    expect(vault.hasKey()).toBe(true);
    expect(vault.withKey((key) => key.endsWith("vault-test"))).toBe(true);
    expect(String(vault)).toBe("[redacted]");
    expect(JSON.stringify(vault)).toBe('"[redacted]"');
    expect(Object.keys(vault)).not.toContain("key");
  });

  it("清除後不再提供舊金鑰", () => {
    const vault = createKeyVault();
    vault.set("sk-ant-CANARY-clear-test");
    vault.clear();

    expect(vault.hasKey()).toBe(false);
    expect(() => vault.withKey((key) => key)).toThrow("尚未設定");
  });
});
