import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { providers } from "../config/builtins";
import { InvalidConfig } from "../core/resolve";

export function providerContext(file: string) {
  let env: Record<string, string | undefined> = {};
  try {
    env = parseEnv(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new InvalidConfig("Cannot read Lab configuration.");
  }
  const secret = env.LAB_QWEN_API_KEY?.trim();
  const address = env.LAB_QWEN_BASE_URL?.trim();
  const url = address && URL.canParse(address) ? new URL(address) : null;
  const valid = !!url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
    !/[?#\r\n]/.test(address!);
  return {
    credentials() {
      if (!valid || !secret || !address || /[\r\n]/.test(secret))
        throw new InvalidConfig("Configure LAB_QWEN_API_KEY and an HTTPS LAB_QWEN_BASE_URL in lab/.env.local, then restart Lab.");
      return { apiKey: secret, baseUrl: address };
    },
    statuses: providers.map(p => ({ ...p, keyConfigured: p.provider === "qwen" && !!secret,
      addressConfigured: p.provider === "qwen" && valid })),
    assertSafe(value: unknown) {
      const content = JSON.stringify(value);
      if ((secret && content.includes(JSON.stringify(secret).slice(1, -1))) ||
          (address && content.includes(JSON.stringify(address).slice(1, -1))) ||
          /\b(?:sk-[\w-]{10,}|Bearer\s+\S+|(?:LAB_)?[\w]*API[_ -]?KEY\s*[=:])/i.test(content))
        throw new InvalidConfig("Remove credentials from preset data.");
    },
  };
}
