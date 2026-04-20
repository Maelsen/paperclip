import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { filterProcessEnvForChild, runChildProcess } from "./server-utils.js";

function isPidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidExit(pid: number, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !isPidAlive(pid);
}

describe("runChildProcess", () => {
  it("waits for onSpawn before sending stdin to the child", async () => {
    const spawnDelayMs = 150;
    const startedAt = Date.now();
    let onSpawnCompletedAt = 0;

    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      [
        "-e",
        "let data='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>data+=chunk);process.stdin.on('end',()=>process.stdout.write(data));",
      ],
      {
        cwd: process.cwd(),
        env: {},
        stdin: "hello from stdin",
        timeoutSec: 5,
        graceSec: 1,
        onLog: async () => {},
        onSpawn: async () => {
          await new Promise((resolve) => setTimeout(resolve, spawnDelayMs));
          onSpawnCompletedAt = Date.now();
        },
      },
    );
    const finishedAt = Date.now();

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("hello from stdin");
    expect(onSpawnCompletedAt).toBeGreaterThanOrEqual(startedAt + spawnDelayMs);
    expect(finishedAt - startedAt).toBeGreaterThanOrEqual(spawnDelayMs);
  });

  it.skipIf(process.platform === "win32")("kills descendant processes on timeout via the process group", async () => {
    let descendantPid: number | null = null;

    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      [
        "-e",
        [
          "const { spawn } = require('node:child_process');",
          "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
          "process.stdout.write(String(child.pid));",
          "setInterval(() => {}, 1000);",
        ].join(" "),
      ],
      {
        cwd: process.cwd(),
        env: {},
        timeoutSec: 1,
        graceSec: 1,
        onLog: async () => {},
        onSpawn: async () => {},
      },
    );

    descendantPid = Number.parseInt(result.stdout.trim(), 10);
    expect(result.timedOut).toBe(true);
    expect(Number.isInteger(descendantPid) && descendantPid > 0).toBe(true);

    expect(await waitForPidExit(descendantPid!, 2_000)).toBe(true);
  });
});

describe("filterProcessEnvForChild", () => {
  it("passes through shell and locale essentials", () => {
    const filtered = filterProcessEnvForChild({
      PATH: "/usr/bin",
      HOME: "/home/agent",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      TERM: "xterm-256color",
      TZ: "Europe/Berlin",
    });
    expect(filtered.PATH).toBe("/usr/bin");
    expect(filtered.HOME).toBe("/home/agent");
    expect(filtered.LANG).toBe("en_US.UTF-8");
    expect(filtered.LC_ALL).toBe("en_US.UTF-8");
    expect(filtered.TERM).toBe("xterm-256color");
    expect(filtered.TZ).toBe("Europe/Berlin");
  });

  it("strips known secret names that agents must never inherit from the host", () => {
    const filtered = filterProcessEnvForChild({
      PATH: "/usr/bin",
      GMAIL_REFRESH_TOKEN: "secret-refresh-token",
      GMAIL_CLIENT_SECRET: "secret-client-secret",
      OPENAI_API_KEY: "sk-secret",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      HUBSPOT_PRIVATE_APP_TOKEN: "hs-secret",
      GOOGLE_APPLICATION_CREDENTIALS: "/path/to/creds.json",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      AWS_ACCESS_KEY_ID: "aws-key",
      GITHUB_TOKEN: "gh-secret",
    });
    expect(filtered.PATH).toBe("/usr/bin");
    expect(filtered.GMAIL_REFRESH_TOKEN).toBeUndefined();
    expect(filtered.GMAIL_CLIENT_SECRET).toBeUndefined();
    expect(filtered.OPENAI_API_KEY).toBeUndefined();
    expect(filtered.ANTHROPIC_API_KEY).toBeUndefined();
    expect(filtered.HUBSPOT_PRIVATE_APP_TOKEN).toBeUndefined();
    expect(filtered.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(filtered.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(filtered.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(filtered.GITHUB_TOKEN).toBeUndefined();
  });

  it("also strips arbitrary non-allowlisted names (e.g. unknown API keys)", () => {
    const filtered = filterProcessEnvForChild({
      PATH: "/usr/bin",
      SOME_INTERNAL_TOKEN: "x",
      CUSTOM_VENDOR_KEY: "y",
    });
    expect(filtered.SOME_INTERNAL_TOKEN).toBeUndefined();
    expect(filtered.CUSTOM_VENDOR_KEY).toBeUndefined();
  });

  it("accepts all LC_* locale variants via prefix match", () => {
    const filtered = filterProcessEnvForChild({
      LC_CTYPE: "en_US.UTF-8",
      LC_NUMERIC: "en_US.UTF-8",
      LC_MESSAGES: "en_US.UTF-8",
    });
    expect(filtered.LC_CTYPE).toBe("en_US.UTF-8");
    expect(filtered.LC_NUMERIC).toBe("en_US.UTF-8");
    expect(filtered.LC_MESSAGES).toBe("en_US.UTF-8");
  });

  it("defaults to process.env when called without an argument", () => {
    const filtered = filterProcessEnvForChild();
    // The test runner always has at least PATH set.
    expect(typeof filtered.PATH === "string" || typeof filtered.Path === "string").toBe(true);
  });
});

describe("runChildProcess env isolation", () => {
  const LEAK_KEYS = [
    "PAPERCLIP_LEAK_TEST_GMAIL_REFRESH_TOKEN",
    "PAPERCLIP_LEAK_TEST_OPENAI_API_KEY",
    "PAPERCLIP_LEAK_TEST_HUBSPOT_TOKEN",
  ];

  afterEach(() => {
    for (const key of LEAK_KEYS) {
      delete process.env[key];
    }
  });

  it("does not forward non-allowlisted host env vars to the spawned child", async () => {
    for (const key of LEAK_KEYS) {
      process.env[key] = `leaked-value-for-${key}`;
    }

    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      [
        "-e",
        `const keys = ${JSON.stringify(LEAK_KEYS)};` +
          "const out = Object.fromEntries(keys.map(k => [k, process.env[k] ?? null]));" +
          "process.stdout.write(JSON.stringify(out));",
      ],
      {
        cwd: process.cwd(),
        env: {},
        timeoutSec: 5,
        graceSec: 1,
        onLog: async () => {},
      },
    );

    expect(result.exitCode).toBe(0);
    const observed = JSON.parse(result.stdout) as Record<string, string | null>;
    for (const key of LEAK_KEYS) {
      expect(observed[key]).toBeNull();
    }
  });

  it("still forwards per-agent env passed via opts.env", async () => {
    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      ["-e", "process.stdout.write(process.env.PAPERCLIP_TEST_AGENT_SECRET ?? '')"],
      {
        cwd: process.cwd(),
        env: { PAPERCLIP_TEST_AGENT_SECRET: "per-agent-value" },
        timeoutSec: 5,
        graceSec: 1,
        onLog: async () => {},
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("per-agent-value");
  });
});
