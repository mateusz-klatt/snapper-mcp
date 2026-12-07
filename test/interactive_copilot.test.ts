import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { SNAPPER_COPILOT_ATTENTION_LINE } from "../src/actionable.js";
import {
  renderCopilotExtensionEntry,
  renderCopilotWatcherModule,
  verifyCopilotOwnedFile,
} from "../src/copilot_extension.js";
import {
  agyMode,
  checkInteractiveSession,
  codexAppServerUnixListenUrl,
  codexMode,
  cursorMode,
  extractCodexQueueThread,
  grokMode,
  inspectCodexDaemonClients,
  inspectDarwinProcess,
  inspectLinuxProcCodexClients,
  inspectLinuxProcess,
  inspectParentProcess,
  inspectWin32Process,
  isCodexDaemonUpdateLoop,
  kimiMode,
  matchesExpectedExecutable,
  parseDarwinLsofUnixPeerPids,
  parseLinuxSsUnixPeerPids,
  parseLinuxStat,
  parseWin32CodexClientSnapshots,
  resolveCodexAppServerSocketPath,
  splitPosixCommandLine,
  splitWindowsCommandLine,
  walkNearestAncestor,
  type ParentProcessSnapshot,
} from "../src/interactive.js";

describe("interactive argv grammars & process inspection", () => {
  it("classifies Antigravity (agy) invocations", () => {
    expect(agyMode(["agy"])).toBe("input");
    expect(agyMode(["agy", "-c", "--sandbox"])).toBe("input");
    expect(agyMode(["agy", "--model", "gemini-3", "-i", "hi"])).toBe("interactive");
    expect(agyMode(["agy", "--prompt-interactive=hello"])).toBe("interactive");
    expect(agyMode(["agy", "-p", "do work"])).toBe("print");
    expect(agyMode(["agy", "--print=work"])).toBe("print");
    expect(agyMode(["agy", "--prompt", "work"])).toBe("print");
    expect(agyMode(["agy", "chat"])).toBe("command");
    expect(agyMode(["agy", "--", "sub"])).toBe("command");
    expect(agyMode(["agy", "--"])).toBe("input");
    expect(agyMode(["agy", "--model"])).toBe("unknown");
    expect(agyMode(["agy", "--unknown-flag"])).toBe("unknown");
    expect(agyMode(["agy", "---"])).toBe("unknown");
  });

  it("classifies Grok invocations", () => {
    expect(grokMode(["grok"])).toBe("input");
    expect(grokMode(["grok", "-c", "-m", "grok-4", "-r", "sess1", "initial prompt"])).toBe(
      "input",
    );
    expect(grokMode(["grok", "-ms", "val", "--resume", "s1", "--"])).toBe("input");
    expect(grokMode(["grok", "-p", "headless"])).toBe("print");
    expect(grokMode(["grok", "-cp"])).toBe("print");
    expect(grokMode(["grok", "--single", "one"])).toBe("print");
    expect(grokMode(["grok", "--prompt-file=/tmp/p"])).toBe("print");
    expect(grokMode(["grok", "mcp"])).toBe("command");
    expect(grokMode(["grok", "-m"])).toBe("unknown");
    expect(grokMode(["grok", "--model"])).toBe("unknown");
    expect(grokMode(["grok", "-z"])).toBe("unknown");
    expect(grokMode(["grok", "--bogus"])).toBe("unknown");
    expect(grokMode(["grok", "p1", "p2"])).toBe("unknown");
  });

  it("classifies Kimi invocations including rewritten argv", () => {
    expect(kimiMode(["kimi"])).toBe("input");
    expect(kimiMode(["kimi-code", "", ""])).toBe("input");
    expect(kimiMode(["kimi", "--yolo", "-m", "k2", "-S", "s1"])).toBe("input");
    expect(kimiMode(["kimi", "--session", "s2", "--"])).toBe("input");
    expect(kimiMode(["kimi", "--", "extra"])).toBe("command");
    expect(kimiMode(["kimi", "-p", "hi"])).toBe("print");
    expect(kimiMode(["kimi", "--prompt=hi"])).toBe("print");
    expect(kimiMode(["kimi", "acp"])).toBe("command");
    expect(kimiMode(["kimi", "-m"])).toBe("unknown");
    expect(kimiMode(["kimi", "--model"])).toBe("unknown");
    expect(kimiMode(["kimi", "-x"])).toBe("unknown");
    expect(kimiMode(["kimi", "--yolo=true"])).toBe("unknown");
    expect(kimiMode(["kimi", "positional"])).toBe("unknown");
  });

  it("classifies Cursor invocations including Linux node wrapper", () => {
    expect(cursorMode(["cursor-agent"])).toBe("input");
    expect(
      cursorMode([
        "cursor-agent",
        "--use-system-ca",
        "/opt/cursor/index.js",
        "--resume",
        "chat1",
        "-f",
        "-e",
        "https://api",
        "-w",
        "wt",
      ]),
    ).toBe("input");
    expect(cursorMode(["cursor-agent", "--"])).toBe("input");
    expect(cursorMode(["cursor-agent", "-pf"])).toBe("print");
    expect(cursorMode(["cursor-agent", "--print"])).toBe("print");
    expect(cursorMode(["cursor-agent", "--print=bad"])).toBe("unknown");
    expect(cursorMode(["cursor-agent", "--trust=true"])).toBe("unknown");
    expect(cursorMode(["cursor-agent", "--model"])).toBe("unknown");
    expect(cursorMode(["cursor-agent", "-H"])).toBe("unknown");
    expect(cursorMode(["cursor-agent", "-z"])).toBe("unknown");
    expect(cursorMode(["cursor-agent", "--unknown"])).toBe("unknown");
    expect(cursorMode(["cursor-agent", "mcp"])).toBe("command");
  });

  it("classifies Codex invocations", () => {
    expect(codexMode(["codex"])).toBe("input");
    expect(codexMode(["codex", "-m", "gpt-5", "-C", "/repo", "fix bug"])).toBe("input");
    expect(
      codexMode([
        "codex",
        "-c",
        "k=v",
        "-a",
        "on-request",
        "-s",
        "workspace-write",
        "-p",
        "default",
        "-hV",
        "-mmodel",
        "--add-dir",
        "/tmp",
        "--search",
        "--oss",
        "--full-auto",
        "--no-alt-screen",
        "--yolo",
        "--dangerously-bypass-approvals-and-sandbox",
        "--color=never",
      ]),
    ).toBe("input");
    expect(codexMode(["codex", "--"])).toBe("input");
    expect(codexMode(["codex", "--", "single prompt"])).toBe("input");
    expect(codexMode(["codex", "--", "p1", "p2"])).toBe("unknown");
    expect(codexMode(["codex", "exec", "headless prompt"])).toBe("command");
    expect(codexMode(["codex", "--image", "a.png", "exec", "x"])).toBe("command");
    expect(codexMode(["codex", "-i", "a.png", "exec", "x"])).toBe("command");
    expect(
      codexMode(["codex", "--enable", "foo", "--disable", "bar", "--local-provider", "ollama", "exec"]),
    ).toBe("command");
    expect(codexMode(["codex", "mcp"])).toBe("command");
    expect(codexMode(["codex", "-m"])).toBe("unknown");
    expect(codexMode(["codex", "--image"])).toBe("unknown");
    expect(codexMode(["codex", "--full-auto=true"])).toBe("unknown");
    expect(codexMode(["codex", "--future-flag", "exec"])).toBe("unknown");
    expect(codexMode(["codex", "-z"])).toBe("unknown");
    expect(codexMode(["codex", "-"])).toBe("unknown");
    expect(codexMode(["codex", "p1", "p2"])).toBe("unknown");
    expect(
      codexMode([
        "codex",
        "--no-daemon",
        "--worktree",
        "--approve-for-me",
        "--not-so-yolo",
        "--dangerously-bypass-hook-trust",
        "--strict-config",
        "--cloud",
        "--remote",
        "unix://",
        "--remote-auth-token-env",
        "CODEX_TOKEN",
        "--env",
        "env-1",
      ]),
    ).toBe("input");
    expect(codexMode(["codex", "resume"])).toBe("input");
    expect(codexMode(["codex", "resume", "--last", "continue work"])).toBe("input");
    expect(
      codexMode([
        "codex",
        "resume",
        "--all",
        "--include-non-interactive",
        "sess-1",
        "continue work",
      ]),
    ).toBe("input");
    expect(codexMode(["codex", "resume", "--last", "sess-1", "extra"])).toBe("unknown");
    expect(codexMode(["codex", "resume", "sess-1", "p1", "p2"])).toBe("unknown");
    expect(codexMode(["codex", "resume", "--last=true"])).toBe("unknown");
    expect(codexMode(["codex", "app-server", "--listen", "unix://"])).toBe("command");
    expect(codexMode(["codex", "app-server", "proxy"])).toBe("command");
    expect(codexMode(["codex", "plugin", "list"])).toBe("command");
    expect(codexMode(["codex", "remote-control"])).toBe("command");
  });

  it("splits POSIX command lines with single quotes, double quotes, and escapes", async () => {
    expect(
      splitPosixCommandLine(
        "'/Applications/My Tools/codex' --model \"gpt 5\" \\\"escaped\\\" 'single quoted'",
      ),
    ).toEqual([
      "/Applications/My Tools/codex",
      "--model",
      "gpt 5",
      '"escaped"',
      "single quoted",
    ]);
    expect(splitPosixCommandLine('codex "a\\"b"')).toEqual(["codex", 'a"b']);
    expect(splitPosixCommandLine("   ")).toBeNull();
    expect(splitPosixCommandLine("codex \\")).toBeNull();
    expect(splitPosixCommandLine("codex 'unterminated")).toBeNull();
    expect(splitPosixCommandLine('codex "unterminated')).toBeNull();

    const quotedDarwin = await inspectDarwinProcess(501, async (_file, args) => {
      const fmt = args[1];
      if (fmt === "ppid=") return "100\n";
      if (fmt === "tty=") return "ttys004\n";
      if (fmt === "lstart=") return "Sun Nov 15 16:05:00 2026\n";
      return "'/Applications/My Tools/codex' --image 'my shot.png' exec 'run check'\n";
    });
    expect(quotedDarwin?.executableName).toBe("/Applications/My Tools/codex");
    expect(quotedDarwin?.argv).toEqual([
      "/Applications/My Tools/codex",
      "--image",
      "my shot.png",
      "exec",
      "run check",
    ]);
    expect(codexMode(quotedDarwin!.argv)).toBe("command");
  });

  it("splits Windows command lines strictly and refuses doubled quotes", () => {
    expect(
      splitWindowsCommandLine(
        '"C:\\Program Files\\Codex\\codex.exe" --model "gpt 5" \\"q\\" \\\\"r"',
      ),
    ).toEqual(["C:\\Program Files\\Codex\\codex.exe", "--model", "gpt 5", '"q"', "\\r"]);
    expect(splitWindowsCommandLine("")).toBeNull();
    expect(splitWindowsCommandLine('codex "" --flag')).toBeNull();
    expect(splitWindowsCommandLine('codex "unterminated')).toBeNull();
  });

  it("inspects Linux, Darwin, and Windows processes and walks past shell wrappers", async () => {
    expect(matchesExpectedExecutable("cursor", "/opt/cursor/node", "/bin/cursor-agent")).toBe(
      true,
    );
    expect(matchesExpectedExecutable("claude", "C:\\bin\\claude.exe")).toBe(true);
    expect(matchesExpectedExecutable("copilot", "/usr/bin/copilot")).toBe(true);

    expect(parseLinuxStat("bad stat")).toBeNull();
    const zombieStat =
      "42 (sh) Z 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 98765 0 0";
    expect(parseLinuxStat(zombieStat)).toBeNull();
    const liveStat =
      "42 (agy) S 10 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 98765 0 0";
    expect(parseLinuxStat(liveStat)).toEqual({
      state: "S",
      ppid: 10,
      startToken: "98765",
    });

    if (process.platform === "linux") {
      const selfSnap = await inspectLinuxProcess(process.pid);
      expect(selfSnap).not.toBeNull();
      expect(selfSnap?.pid).toBe(process.pid);
    }
    expect(await inspectLinuxProcess(999_999_999)).toBeNull();

    const darwinSnap = await inspectDarwinProcess(500, async (_file, args) => {
      const fmt = args[1];
      if (fmt === "ppid=") return "100\n";
      if (fmt === "tty=") return "ttys002\n";
      if (fmt === "lstart=") return "Sun Nov 15 16:00:00 2026\n";
      return "/usr/local/bin/grok --continue\n";
    });
    expect(darwinSnap).toEqual({
      pid: 500,
      ppid: 100,
      startToken: "Sun Nov 15 16:00:00 2026",
      executableName: "/usr/local/bin/grok",
      argv: ["/usr/local/bin/grok", "--continue"],
      readsTerminal: true,
    });
    expect(
      await inspectDarwinProcess(500, async () => {
        throw new Error("ps failed");
      }),
    ).toBeNull();

    const winSnap = await inspectWin32Process(600, async () =>
      JSON.stringify({
        ParentProcessId: 200,
        SessionId: 1,
        ExecutablePath: "C:\\Users\\dev\\bin\\codex.exe",
        CommandLine: '"C:\\Users\\dev\\bin\\codex.exe" --model gpt-5',
        CreationDate: "20261115160000.000000+000",
      }),
    );
    expect(winSnap).toEqual({
      pid: 600,
      ppid: 200,
      startToken: "20261115160000.000000+000",
      executableName: "C:\\Users\\dev\\bin\\codex.exe",
      argv: ["C:\\Users\\dev\\bin\\codex.exe", "--model", "gpt-5"],
      readsTerminal: true,
    });
    expect(await inspectWin32Process(600, async () => "")).toBeNull();

    // Ancestor walk skips bash wrapper and finds client process:
    const table = new Map<number, ParentProcessSnapshot>([
      [
        300,
        {
          pid: 300,
          ppid: 250,
          startToken: "t300",
          executableName: "/bin/bash",
          argv: ["/bin/bash", "-c", "snapper-mcp hook"],
          readsTerminal: false,
        },
      ],
      [
        250,
        {
          pid: 250,
          ppid: 100,
          startToken: "t250",
          executableName: "/usr/local/bin/agy",
          argv: ["agy"],
          readsTerminal: true,
        },
      ],
    ]);
    const nearest = await walkNearestAncestor(300, async (p) => table.get(p) ?? null);
    expect(nearest?.pid).toBe(250);

    expect(await inspectParentProcess(0, "linux")).toBeNull();
    expect(await inspectParentProcess(200, "aix")).toBeNull();
  });

  it("enforces interactive session checks across positive and negative controls", async () => {
    expect((await checkInteractiveSession("grok", async () => null)).interactive).toBe(false);
    expect(
      (
        await checkInteractiveSession("grok", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "python",
          argv: ["python"],
          readsTerminal: true,
        }))
      ).reason,
    ).toBe("no grok process");

    expect(
      (
        await checkInteractiveSession("grok", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "grok",
          argv: ["grok", "-p", "hi"],
          readsTerminal: true,
        }))
      ).reason,
    ).toBe("print mode");

    expect(
      (
        await checkInteractiveSession("codex", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "codex",
          argv: ["codex", "exec", "hi"],
          readsTerminal: true,
        }))
      ).reason,
    ).toBe("subcommand");

    expect(
      (
        await checkInteractiveSession("kimi", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "kimi",
          argv: ["kimi", "--bogus"],
          readsTerminal: true,
        }))
      ).reason,
    ).toBe("unknown argument");

    expect(
      (
        await checkInteractiveSession("cursor", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "cursor-agent",
          argv: ["cursor-agent"],
          readsTerminal: false,
        }))
      ).reason,
    ).toBe("input is not a terminal");

    expect(
      (
        await checkInteractiveSession("antigravity", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "agy",
          argv: ["agy", "-i", "start"],
          readsTerminal: false,
        }))
      ).interactive,
    ).toBe(true);

    expect(
      (
        await checkInteractiveSession("claude", async () => ({
          pid: 10,
          startToken: "1",
          executableName: "claude",
          argv: ["claude"],
          readsTerminal: true,
        }))
      ).interactive,
    ).toBe(true);
  });

  it("parses Codex app-server unix listen URLs, helper subcommands, and control socket paths", () => {
    expect(
      codexAppServerUnixListenUrl([
        "codex",
        "-c",
        "k=v",
        "--enable",
        "codex_hooks",
        "--remote=unix://",
        "--no-daemon",
        "app-server",
        "--remote-control",
        "--managed-daemon",
        "--analytics-default-enabled",
        "-c",
        "features.codex_hooks=true",
        "-cmodel=gpt-5",
        "--listen",
        "unix://",
      ]),
    ).toBe("unix://");
    expect(
      codexAppServerUnixListenUrl([
        "codex",
        "app-server",
        "--listen=unix:///tmp/custom-codex.sock",
      ]),
    ).toBe("unix:///tmp/custom-codex.sock");

    expect(codexAppServerUnixListenUrl(["codex"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "--help", "app-server", "--listen", "unix://"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "-h", "app-server", "--listen", "unix://"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "--no-daemon=true", "app-server"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "--model"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "--bogus", "app-server"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "-z", "app-server"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "--", "app-server"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "proxy"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "--remote-control=true"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "--listen"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "--stdio"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "-c"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "--listen", "stdio://"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "--listen", "ws://127.0.0.1:9000"])).toBeNull();
    expect(codexAppServerUnixListenUrl(["codex", "app-server", "--listen", "unix://   "])).toBeNull();

    expect(
      isCodexDaemonUpdateLoop([
        "codex",
        "app-server",
        "daemon",
        "pid-update-loop",
        "--daemon-pid",
        "42",
      ]),
    ).toBe(true);
    expect(isCodexDaemonUpdateLoop(["codex", "app-server", "proxy"])).toBe(false);

    expect(
      extractCodexQueueThread([
        "codex",
        "queue",
        "--thread",
        "ABCDEF00-1111-4111-8111-111111111111",
        "--message",
        "hi",
      ]),
    ).toBe("abcdef00-1111-4111-8111-111111111111");
    expect(
      extractCodexQueueThread([
        "codex",
        "queue",
        "--thread=ABCDEF00-2222-4222-8222-222222222222",
      ]),
    ).toBe("abcdef00-2222-4222-8222-222222222222");
    expect(extractCodexQueueThread(["codex", "queue", "--thread"])).toBeNull();
    expect(extractCodexQueueThread(["codex", "queue", "--thread="])).toBeNull();
    expect(extractCodexQueueThread(["codex", "queue", "--resume"])).toBeNull();
    expect(extractCodexQueueThread(["codex", "exec", "task"])).toBeNull();

    expect(
      resolveCodexAppServerSocketPath("unix://", { CODEX_HOME: "/var/codex" }, "linux"),
    ).toBe("/var/codex/app-server-control/app-server-control.sock");
    expect(
      resolveCodexAppServerSocketPath("unix://", { HOME: "/home/dev" }, "linux"),
    ).toBe("/home/dev/.codex/app-server-control/app-server-control.sock");
    expect(
      resolveCodexAppServerSocketPath("unix://", { USERPROFILE: "C:\\Users\\dev" }, "win32"),
    ).toBe("C:\\Users\\dev\\.codex\\app-server-control\\app-server-control.sock");
    expect(
      resolveCodexAppServerSocketPath("unix:///tmp/my.sock", {}, "linux"),
    ).toBe("/tmp/my.sock");
    expect(resolveCodexAppServerSocketPath("unix://relative.sock", {}, "linux")).toBeNull();
    expect(resolveCodexAppServerSocketPath("ws://127.0.0.1:9000", {}, "linux")).toBeNull();
    expect(resolveCodexAppServerSocketPath("unix://", {}, "aix")).toBeNull();
    expect(
      resolveCodexAppServerSocketPath("unix://", { CODEX_HOME: "relative-dir" }, "aix"),
    ).toBeNull();
    expect(
      resolveCodexAppServerSocketPath("unix://", { CODEX_HOME: "rel-local" }, process.platform),
    ).toContain("app-server-control");
    expect(resolveCodexAppServerSocketPath("unix://", {}, process.platform)).toContain(
      "app-server-control",
    );
  });

  it("discovers and validates Codex app-server clients across Linux, Darwin, and Windows", async () => {
    const sock = "/tmp/codex-home/app-server-control/app-server-control.sock";
    const sockSet = new Set([sock]);

    // 1. Linux `ss -H -x -p` parser:
    const ssOut = [
      "",
      "u_str LISTEN 0 128 /tmp/codex-home/app-server-control/app-server-control.sock 10000 * 0 users:((\"codex\",pid=4200,fd=9))",
      "u_str ESTAB 0 0 /tmp/codex-home/app-server-control/app-server-control.sock 10001 * 10002 users:((\"codex\",pid=4200,fd=12))",
      "u_str ESTAB 0 0 * 10002 * 10001 users:((\"codex\",pid=5200,fd=7))",
      "u_str ESTAB 0 0 * 20002 /tmp/codex-home/app-server-control/app-server-control.sock 20001 users:((\"codex\",pid=5200,fd=8))",
      "u_str ESTAB 0 0 /tmp/other.sock 30001 * 30002 users:((\"other\",pid=9000,fd=3))",
      "u_str ESTAB 0 0 /tmp/a 40001 /tmp/b 40002",
      "malformed line",
    ].join("\n");
    expect(parseLinuxSsUnixPeerPids(ssOut, 4200, sockSet)).toEqual([5200]);

    const ssMissingClientPid = [
      "u_str ESTAB 0 0 /tmp/codex-home/app-server-control/app-server-control.sock 10001 * 10002 users:((\"codex\",pid=4200,fd=12))",
      "u_str ESTAB 0 0 * 10002 * 10001",
    ].join("\n");
    expect(parseLinuxSsUnixPeerPids(ssMissingClientPid, 4200, sockSet)).toBeNull();

    // 2. Darwin `lsof -nP -U -F pfdn` parser:
    const lsofOut = [
      "p4200",
      "f12",
      "d0x1111",
      `n${sock}->0x2222`,
      "p5200",
      "f7",
      "d0x2222",
      "n->0x1111",
      "p5201",
      "f8",
      "d0x3333",
      `n${sock}`,
      "pbad",
      "x",
    ].join("\n");
    expect(parseDarwinLsofUnixPeerPids(lsofOut, 4200, sockSet)).toEqual([5200, 5201]);

    // 3. Windows `Win32_Process` JSON parser:
    expect(parseWin32CodexClientSnapshots("   ", 4200)).toEqual([]);
    expect(parseWin32CodexClientSnapshots("{bad-json", 4200)).toBeNull();
    expect(parseWin32CodexClientSnapshots("[null]", 4200)).toBeNull();
    expect(
      parseWin32CodexClientSnapshots(
        JSON.stringify({ ProcessId: 0, CommandLine: "codex.exe" }),
        4200,
      ),
    ).toBeNull();
    expect(
      parseWin32CodexClientSnapshots(
        JSON.stringify({ ProcessId: 5200, CommandLine: 'codex "" bad' }),
        4200,
      ),
    ).toBeNull();
    expect(
      parseWin32CodexClientSnapshots(
        JSON.stringify([
          {
            ProcessId: 4200,
            SessionId: 1,
            ExecutablePath: "C:\\bin\\codex.exe",
            CommandLine: '"C:\\bin\\codex.exe" app-server --listen unix://',
          },
          {
            ProcessId: 4201,
            SessionId: 1,
            ExecutablePath: "C:\\bin\\codex.exe",
            CommandLine:
              '"C:\\bin\\codex.exe" app-server daemon pid-update-loop --daemon-pid 4200',
          },
          {
            ProcessId: 5200,
            SessionId: 1,
            ExecutablePath: "C:\\bin\\codex.exe",
            CommandLine: '"C:\\bin\\codex.exe"',
            CreationDate: "20261207200000.000000+000",
          },
        ]),
        4200,
      ),
    ).toEqual([
      {
        pid: 5200,
        ppid: 0,
        startToken: "20261207200000.000000+000",
        executableName: "C:\\bin\\codex.exe",
        argv: ["C:\\bin\\codex.exe"],
        readsTerminal: true,
      },
    ]);
    // Second app-server daemon on Windows fails closed:
    expect(
      parseWin32CodexClientSnapshots(
        JSON.stringify({
          ProcessId: 4999,
          SessionId: 1,
          CommandLine: "codex.exe app-server --listen unix://",
        }),
        4200,
      ),
    ).toBeNull();

    // 4. Fake `/proc` directory for Linux `inspectCodexDaemonClients` (`ss` + `/proc` fallback):
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "snapper-codex-proc-"));
    try {
      const fakeProc = path.join(tmpRoot, "proc");
      await mkdir(path.join(fakeProc, "not-a-pid"), { recursive: true });
      const writeProc = async (
        pid: number,
        cmdline: string,
        environText: string | null,
        ttyLink?: string,
      ): Promise<void> => {
        const pidDir = path.join(fakeProc, String(pid));
        await mkdir(path.join(pidDir, "fd"), { recursive: true });
        await writeFile(path.join(pidDir, "cmdline"), cmdline, "utf8");
        const statFields = Array.from({ length: 22 }, (_, idx) =>
          idx === 0 ? "S" : idx === 1 ? "100" : idx === 19 ? `tok-${pid}` : "0",
        );
        await writeFile(
          path.join(pidDir, "stat"),
          `${pid} (codex) ${statFields.join(" ")}\n`,
          "utf8",
        );
        if (environText !== null) {
          await writeFile(path.join(pidDir, "environ"), environText, "utf8");
        }
        if (ttyLink !== undefined && process.platform !== "win32") {
          await symlink(ttyLink, path.join(pidDir, "fd", "0"));
        }
      };

      await writeProc(
        4200,
        "codex\0app-server\0--listen\0unix://\0",
        "CODEX_HOME=/tmp/codex-home\0",
      );
      await writeProc(
        4201,
        "codex\0app-server\0daemon\0pid-update-loop\0",
        "CODEX_HOME=/tmp/codex-home\0",
      );
      await writeProc(5200, "codex\0", "CODEX_HOME=/tmp/codex-home\0");
      await writeProc(5202, "codex\0", "HOME=/home/other\0");
      await writeProc(5203, "codex\0", null);
      await writeProc(5204, "codex\0", "PATH=/usr/bin\0");
      await writeProc(5205, "bash\0", "CODEX_HOME=/tmp/codex-home\0");

      const daemonSnap: ParentProcessSnapshot = {
        pid: 4200,
        ppid: 1,
        startToken: "tok-4200",
        executableName: "codex",
        argv: ["codex", "app-server", "--listen", "unix://"],
        readsTerminal: false,
      };

      // Linux via `ss`:
      const viaSs = await inspectCodexDaemonClients(
        { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
        {
          platform: "linux",
          source: { CODEX_HOME: "/tmp/codex-home" },
          procRoot: fakeProc,
          execRunner: async (file) => {
            if (file === "ss") {
              throw new Error("ENOENT");
            }
            return ssOut;
          },
        },
      );
      expect(viaSs?.map((s) => s.pid)).toEqual([5200]);

      // Linux via `ss` when peer PID exited before `/proc/<pid>` read -> null:
      const viaSsExited = await inspectCodexDaemonClients(
        { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
        {
          platform: "linux",
          source: { CODEX_HOME: "/tmp/codex-home" },
          procRoot: fakeProc,
          execRunner: async () =>
            [
              `u_str ESTAB 0 0 ${sock} 10001 * 10002 users:(("codex",pid=4200,fd=12))`,
              "u_str ESTAB 0 0 * 10002 * 10001 users:((\"codex\",pid=9999,fd=7))",
            ].join("\n"),
        },
      );
      expect(viaSsExited).toBeNull();

      // Linux via `ss` with 0 connected peers -> []:
      const viaSsEmpty = await inspectCodexDaemonClients(
        { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
        {
          platform: "linux",
          source: { CODEX_HOME: "/tmp/codex-home" },
          procRoot: fakeProc,
          execRunner: async () => "",
        },
      );
      expect(viaSsEmpty).toEqual([]);

      // Linux `/proc` fallback when `ss` is unavailable:
      const viaProcFallback = await inspectCodexDaemonClients(
        { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
        {
          platform: "linux",
          source: { CODEX_HOME: "/tmp/codex-home" },
          procRoot: fakeProc,
          execRunner: async () => {
            throw new Error("ss missing");
          },
        },
      );
      expect(viaProcFallback?.map((s) => s.pid)).toEqual([5200]);

      // `/proc` fallback refuses explicit non-default `unix:///custom.sock` and missing procRoot:
      expect(
        await inspectCodexDaemonClients(
          { daemon: daemonSnap, socketPath: "/custom.sock", listenUrl: "unix:///custom.sock" },
          {
            platform: "linux",
            source: { CODEX_HOME: "/tmp/codex-home" },
            procRoot: fakeProc,
            execRunner: async () => {
              throw new Error("ss missing");
            },
          },
        ),
      ).toBeNull();
      expect(
        await inspectLinuxProcCodexClients(4200, "/tmp/codex-home", path.join(tmpRoot, "missing")),
      ).toBeNull();

      // Duplicate daemon in `/proc` fallback fails closed:
      await writeProc(
        4300,
        "codex\0app-server\0--listen\0unix://\0",
        "CODEX_HOME=/tmp/codex-home\0",
      );
      expect(
        await inspectLinuxProcCodexClients(4200, "/tmp/codex-home", fakeProc),
      ).toBeNull();

      // Real symlinked socket directory on current platform hits `candidateSocketPaths` realpath branches:
      const realHome = path.join(tmpRoot, "real-codex-home");
      const realSockDir = path.join(realHome, "app-server-control");
      await mkdir(realSockDir, { recursive: true });
      const realSockFile = path.join(realSockDir, "app-server-control.sock");
      await writeFile(realSockFile, "", "utf8");

      // Darwin `inspectCodexDaemonClients`:
      const viaDarwin = await inspectCodexDaemonClients(
        { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
        {
          platform: "darwin",
          execRunner: async (file, args) => {
            if (file.includes("lsof")) {
              return ["p4200", "f12", "d0x1111", `n${sock}->0x2222`, "p5200", "f7", "d0x2222", "n->0x1111"].join("\n");
            }
            const fmt = args[1];
            if (fmt === "ppid=") return "100\n";
            if (fmt === "tty=") return "ttys003\n";
            if (fmt === "lstart=") return "Mon Dec 7 20:00:00 2026\n";
            return "/usr/local/bin/codex\n";
          },
        },
      );
      expect(viaDarwin).toHaveLength(1);
      expect(viaDarwin?.[0]?.pid).toBe(5200);
      expect(viaDarwin?.[0]?.readsTerminal).toBe(true);

      expect(
        await inspectCodexDaemonClients(
          { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
          {
            platform: "darwin",
            execRunner: async () => {
              throw new Error("lsof failed");
            },
          },
        ),
      ).toBeNull();

      // Windows `inspectCodexDaemonClients` + realpath candidate resolution on win32:
      const viaWin32 = await inspectCodexDaemonClients(
        { daemon: daemonSnap, socketPath: realSockFile, listenUrl: "unix://" },
        {
          platform: "win32",
          execRunner: async () =>
            JSON.stringify({
              ProcessId: 5200,
              ParentProcessId: 100,
              SessionId: 1,
              ExecutablePath: "C:\\bin\\codex.exe",
              CommandLine: '"C:\\bin\\codex.exe"',
            }),
        },
      );
      expect(viaWin32?.map((s) => s.pid)).toEqual([5200]);

      expect(
        await inspectCodexDaemonClients(
          { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
          {
            platform: "win32",
            execRunner: async () => {
              throw new Error("powershell failed");
            },
          },
        ),
      ).toBeNull();

      // Unsupported platform:
      expect(
        await inspectCodexDaemonClients(
          { daemon: daemonSnap, socketPath: sock, listenUrl: "unix://" },
          { platform: "aix" },
        ),
      ).toBeNull();

      // `checkInteractiveSession` edge branches for app-server:
      expect(
        (
          await checkInteractiveSession(
            "codex",
            async () => daemonSnap,
            { source: {}, platform: "aix" },
          )
        ).reason,
      ).toBe("subcommand");

      expect(
        (
          await checkInteractiveSession(
            "codex",
            async () => ({
              ...daemonSnap,
              argv: ["codex", "app-server", "--listen", "unix:///tmp/c.sock"],
            }),
            { source: {}, platform: "aix" },
          )
        ).reason,
      ).toBe("no interactive codex client");

      if (process.platform === "win32") {
        const selfWin = await inspectWin32Process(process.pid);
        expect(selfWin?.pid).toBe(process.pid);
      }

      expect(
        (
          await checkInteractiveSession("codex", async () => daemonSnap, {
            source: { CODEX_HOME: "/tmp/codex-home" },
            platform: "linux",
            daemonClients: async () => [
              {
                pid: 5200,
                startToken: "tok",
                executableName: "codex",
                argv: [],
                readsTerminal: true,
              },
            ],
          })
        ).reason,
      ).toBe("arguments unreadable");

      // Duplicate snapshots for the same TUI client PID deduplicate to 1 interactive client:
      const deduped = await checkInteractiveSession("codex", async () => daemonSnap, {
        source: { CODEX_HOME: "/tmp/codex-home" },
        platform: "linux",
        daemonClients: async () => [
          {
            pid: 5200,
            startToken: "tok-5200",
            executableName: "codex",
            argv: ["codex"],
            readsTerminal: true,
          },
          {
            pid: 5200,
            startToken: "tok-5200",
            executableName: "codex",
            argv: ["codex"],
            readsTerminal: true,
          },
        ],
      });
      expect(deduped.interactive).toBe(true);
      expect(deduped.parent?.pid).toBe(5200);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("copilot_extension", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("verifies SHA-256 ownership headers and runs the generated watcher module", async () => {
    const entry = renderCopilotExtensionEntry({
      command: "snapper-mcp",
      configPath: "/etc/snapper/config.json",
    });
    const watcherSource = renderCopilotWatcherModule();

    expect(verifyCopilotOwnedFile(entry)).toBe(true);
    expect(verifyCopilotOwnedFile(watcherSource)).toBe(true);
    expect(verifyCopilotOwnedFile(`${watcherSource}// user edit\n`)).toBe(false);
    expect(verifyCopilotOwnedFile("no header")).toBe(false);

    // Dynamically import generated watcher.mjs to verify runtime behavior!
    const dir = await mkdtemp(path.join(os.tmpdir(), "snapper-copilot-ext-"));
    tempDirs.push(dir);
    const modPath = path.join(dir, "watcher.mjs");
    await writeFile(modPath, watcherSource, "utf8");
    const mod = (await import(pathToFileURL(modPath).href)) as {
      interactiveHost: (s: unknown) => boolean;
      runExtension: (opts: Record<string, unknown>) => Promise<() => void>;
    };

    // Headless `copilot -p` (`canvases: false`) -> silent no-op, zero spawns, zero logs:
    let spawnedCount = 0;
    const headlessStop = await mod.runExtension({
      joinSession: async () => ({
        sessionId: "sess-headless",
        capabilities: { ui: { canvases: false } },
      }),
      command: "snapper-mcp",
      args: ["watch"],
      spawn: () => {
        spawnedCount += 1;
        return {};
      },
    });
    expect(spawnedCount).toBe(0);
    headlessStop();

    // Interactive TUI (`canvases: true`) -> coalesces while busy, dispatches on session.idle:
    const sessionEvents = new EventEmitter();
    const sentPrompts: unknown[] = [];
    const childStdout = new PassThrough();
    const childStderr = new PassThrough();
    const childEmitter = Object.assign(new EventEmitter(), {
      stdout: childStdout,
      stderr: childStderr,
      kill: () => undefined,
    });
    const signals = new EventEmitter();

    const stop = await mod.runExtension({
      joinSession: async () => ({
        sessionId: "sess-tui-1",
        capabilities: { ui: { canvases: true } },
        on: (ev: string, fn: () => void) => sessionEvents.on(ev, fn),
        send: async (payload: unknown) => {
          sentPrompts.push(payload);
        },
        log: async () => undefined,
      }),
      command: "snapper-mcp",
      args: ["watch", "--client", "copilot"],
      signals,
      spawn: () => {
        spawnedCount += 1;
        return childEmitter;
      },
    });

    expect(spawnedCount).toBe(1);
    sessionEvents.emit("assistant.turn_start");
    childStdout.write(`${SNAPPER_COPILOT_ATTENTION_LINE}\n`);
    childStdout.write(`${SNAPPER_COPILOT_ATTENTION_LINE}\n`);
    await new Promise((r) => setTimeout(r, 25));
    expect(sentPrompts).toHaveLength(0);

    sessionEvents.emit("session.idle");
    await new Promise((r) => setTimeout(r, 25));
    expect(sentPrompts).toHaveLength(1);
    expect(sentPrompts[0]).toMatchObject({
      source: "automation-snapper",
      mode: "enqueue",
    });

    stop();
  });
});
