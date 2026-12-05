export interface KeyVault {
  set(value: string): void;
  clear(): void;
  hasKey(): boolean;
  withKey<T>(use: (value: string) => T): T;
  toJSON(): "[redacted]";
  toString(): "[redacted]";
}

/** Keeps the provider key in a closure and deliberately exposes no serializable state. */
export function createKeyVault(): KeyVault {
  let key = "";

  return Object.freeze({
    set(value: string): void {
      key = value.trim();
    },
    clear(): void {
      key = "";
    },
    hasKey(): boolean {
      return key.length > 0;
    },
    withKey<T>(use: (value: string) => T): T {
      if (key.length === 0) throw new Error("尚未設定 Claude API 金鑰。");
      return use(key);
    },
    toJSON(): "[redacted]" {
      return "[redacted]";
    },
    toString(): "[redacted]" {
      return "[redacted]";
    },
  });
}
