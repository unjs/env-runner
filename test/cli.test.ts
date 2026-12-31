import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));

describe("CLI", () => {
  it.each(["-h", "--help"])("prints usage with %s", (flag) => {
    const result = spawnSync(process.execPath, [cli, flag], {
      encoding: "utf8",
      timeout: 15_000,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(stripVTControlCharacters(result.stdout)).toContain(
      "Usage: env-runner <entry> [options]",
    );
  });
});
