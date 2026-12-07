import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SNAPPER_COPILOT_ATTENTION_LINE } from "../src/actionable.js";
import {
  renderCopilotExtensionEntry,
  renderCopilotWatcherModule,
  verifyCopilotOwnedFile,
} from "../src/copilot_extension.js";
import * as processInspection from "../src/interactive.js";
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
  inspectLinuxProcess,
  inspectParentProcess,
  inspectProcessIdentity,
  inspectWin32Process,
  isCodexDaemonUpdateLoop,
  kimiMode,
  matchesExpectedExecutable,
  parseLinuxSsUnixPeerPids,
  parseLinuxStat,
  resolveCodexAppServerSocketPath,
  splitPosixCommandLine,
  splitWindowsCommandLine,
  walkNearestAncestor,
  type ParentProcessSnapshot,
} from "../src/interactive.js";
import { readVerifiedProcessIdentity } from "../src/state_dir.js";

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
      ], 42),
    ).toBe(true);
    expect(isCodexDaemonUpdateLoop(["codex", "app-server", "proxy"], 42)).toBe(false);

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
    expect(extractCodexQueueThread(["codex", "queue", "--message", "--thread", "other"])).toBeNull();
    expect(extractCodexQueueThread(["codex", "queue", "--thread=first", "--thread=other"])).toBeNull();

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

  const daemon: ParentProcessSnapshot = {
    pid: 4200,
    startToken: "tok-daemon",
    executableName: "codex",
    argv: ["codex", "app-server", "--listen", "unix://"],
    readsTerminal: false,
  };
  const socketPath = "/tmp/codex home/app-server-control.sock";
  const socketPaths = new Set([socketPath]);
  const daemonParams = { daemon, socketPath, listenUrl: "unix://" };
  const listener = 'u_str LISTEN 0 128 ' + socketPath + ' 10000 * 0 users:(("codex",pid=4200,fd=9))';
  const tuiServer = 'u_str ESTAB 0 0 ' + socketPath + ' 10001 * 10002 users:(("codex",pid=4200,fd=12))';
  const tuiPeer = 'u_str ESTAB 0 0 * 10002 * 10001 users:(("codex",pid=5200,fd=7))';
  const ssOutput = [listener, tuiServer, tuiPeer].join("\n");

  it("accounts for both ends of each daemon connection and all reported owners", () => {
    const sharedPeer = 'u_str ESTAB 0 0 /tmp/named client.sock 10002 * 10001 users:(("codex",pid=5200,fd=7),("helper",pid=5201,fd=8),("codex",pid=5200,fd=9))';
    const unrelated = "u_seq ESTAB 0 0 * 30001 * 30002";
    expect(parseLinuxSsUnixPeerPids(
      [sharedPeer, unrelated, listener, tuiServer].join("\n"), daemon.pid, socketPaths,
    )).toEqual([5200, 5201]);
    expect(parseLinuxSsUnixPeerPids("", daemon.pid, socketPaths)).toEqual([]);
  });

  it.each([
    ["unparsed socket row", [ssOutput, 'u_str unknown ' + socketPath + ' 12001 * 12002']],
    ["missing peer row", [listener, tuiServer]],
    ["missing peer PID", [listener, tuiServer, 'u_str ESTAB 0 0 * 10002 * 10001']],
    ["mismatched peer inode", [listener, tuiServer, tuiPeer.replace("* 10001", "* 10003")]],
    ["duplicate peer row", [ssOutput, tuiPeer]],
    ["malformed owner list", [listener, tuiServer, tuiPeer.slice(0, -1)]],
    ["unattributed server socket", [ssOutput, 'u_str ESTAB 0 0 ' + socketPath + ' 20001 * 20002']],
    ["missing listener", [tuiServer, tuiPeer]],
    ["pending connection", [listener.replace("LISTEN 0", "LISTEN 1"), tuiServer, tuiPeer]],
  ])("returns null for incomplete ss output ($0)", (_label, rows) => {
    expect(parseLinuxSsUnixPeerPids(rows.join("\n"), daemon.pid, socketPaths)).toBeNull();
  });

  it("resolves only the reported Linux peer PIDs and rejects a missing peer", async () => {
    const fakeProc = await mkdtemp(path.join(os.tmpdir(), "snapper-codex-proc-"));
    try {
      const pidDir = path.join(fakeProc, "5200");
      const executable = path.join(fakeProc, "codex");
      await mkdir(pidDir);
      await mkdir(executable);
      await writeFile(path.join(pidDir, "cmdline"), "codex\0");
      const stat = Array.from({ length: 22 }, (_, i) =>
        i === 0 ? "S" : i === 1 ? "100" : i === 19 ? "1234" : "0",
      );
      await writeFile(path.join(pidDir, "stat"), '5200 (codex) ' + stat.join(" "));
      await symlink(executable, path.join(pidDir, "exe"), "junction");

      const execRunner = vi.fn(async () => ({ stdout: ssOutput, stderr: "" }));
      const options = { platform: "linux", procRoot: fakeProc, execRunner } as const;
      const peers = await inspectCodexDaemonClients(daemonParams, options);
      expect(peers?.map((peer) => peer.pid)).toEqual([5200]);
      expect(execRunner).toHaveBeenCalledExactlyOnceWith(
        "ss", ["-H", "-x", "-p", "-a"], expect.objectContaining({ maxBuffer: 4 * 1024 * 1024 }),
      );

      const actualHome = path.join(fakeProc, "real-home");
      const symlinkedHome = path.join(fakeProc, "linked-home");
      const actualSocket = path.join(actualHome, "app-server-control", "real.sock");
      await mkdir(path.dirname(actualSocket), { recursive: true });
      await writeFile(actualSocket, "");
      await symlink(actualHome, symlinkedHome, "junction");
      const socketThroughLink = path.join(symlinkedHome, "app-server-control", "real.sock");
      // The temp directory itself can have a noncanonical pathname on CI.
      const canonicalSocket = await realpath(actualSocket);
      execRunner.mockResolvedValueOnce({
        stdout: ssOutput.replaceAll(socketPath, canonicalSocket), stderr: "",
      });
      await expect(inspectCodexDaemonClients(
        { ...daemonParams, socketPath: socketThroughLink }, options,
      )).resolves.toHaveLength(1);

      execRunner.mockResolvedValueOnce({
        stdout: [ssOutput,
          'u_str ESTAB 0 0 ' + socketPath + ' 20001 * 20002 users:(("codex",pid=4200,fd=13))',
          'u_str ESTAB 0 0 * 20002 * 20001 users:(("proxy",pid=9999,fd=7))',
        ].join("\n"),
        stderr: "",
      });
      await expect(inspectCodexDaemonClients(daemonParams, options)).resolves.toBeNull();

      await rm(path.join(pidDir, "exe"));
      await expect(inspectCodexDaemonClients(daemonParams, options)).resolves.toBeNull();
    } finally {
      await rm(fakeProc, { recursive: true, force: true });
    }
  });

  it.each(["ENOENT", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"])("fails closed after one failed ss call (%s)", async (code) => {
    const execRunner = vi.fn(async () => {
      throw Object.assign(new Error("ss failed"), { code });
    });
    const options = { platform: "linux", execRunner } as const;
    await expect(inspectCodexDaemonClients(daemonParams, options)).resolves.toBeNull();
    expect(execRunner).toHaveBeenCalledTimes(1);
  });

  it("fails closed on ss stderr or deadline expiration", async () => {
    await expect(inspectCodexDaemonClients(daemonParams, {
      platform: "linux",
      execRunner: async () => ({ stdout: ssOutput, stderr: "netlink dump failed" }),
    })).resolves.toBeNull();

    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const execRunner = vi.fn<NonNullable<Parameters<typeof inspectCodexDaemonClients>[1]>["execRunner"] & {}>(
        (_file, _args, options) => {
          signal = options.signal;
          return new Promise(() => {});
        },
      );
      const result = inspectCodexDaemonClients(daemonParams, { platform: "linux", execRunner });
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(result).resolves.toBeNull();
      expect(signal?.aborted).toBe(true);
      expect(execRunner).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["darwin", "win32"] as const)("fails closed for a daemon on %s and accepts the legacy direct TUI", async (platform) => {
    const tui = { ...daemon, pid: 5200, argv: ["codex"], readsTerminal: true };
    const daemonClients = vi.fn(async () => [tui]);
    await expect(checkInteractiveSession("codex", async () => daemon, { platform, daemonClients }))
      .resolves.toEqual({
        interactive: false,
        reason: 'daemon peer inspection unsupported on ' + platform,
        parent: daemon,
      });
    expect(daemonClients).not.toHaveBeenCalled();
    await expect(checkInteractiveSession("codex", async () => tui, { platform, daemonClients }))
      .resolves.toEqual({ interactive: true, reason: "", parent: tui });
    await expect(inspectCodexDaemonClients(daemonParams, { platform })).resolves.toBeNull();
  });

  it("excludes only the daemon's own PID and update loop from the unique TUI", async () => {
    const tui = { ...daemon, pid: 5200, argv: ["codex"], readsTerminal: true };
    const updater = {
      ...daemon,
      pid: 5201,
      argv: ["codex", "app-server", "daemon", "pid-update-loop", "--daemon-pid=4200"],
    };
    const options = { source: { CODEX_HOME: "/tmp/codex" }, platform: "linux" } as const;
    const check = (peers: ParentProcessSnapshot[]) => checkInteractiveSession(
      "codex", async () => daemon, { ...options, daemonClients: async () => peers },
    );
    await expect(check([daemon, tui, tui, updater])).resolves.toEqual({
      interactive: true, reason: "", parent: tui,
    });
    expect((await check([tui, { ...updater, argv: [...updater.argv.slice(0, -1), "--daemon-pid=4321"] }])).interactive)
      .toBe(false);
    expect((await check([tui, { ...updater, argv: [] }])).reason).toBe("arguments unreadable");
    const relativeSocket = { ...daemon, argv: ["codex", "app-server", "--listen", "unix://relative"] };
    expect((await checkInteractiveSession("codex", async () => relativeSocket, options)).reason)
      .toBe("subcommand");
    const pathBefore = process.env["PATH"];
    vi.stubEnv("PATH", "");
    try {
      expect((await checkInteractiveSession("codex", async () => daemon, options)).reason)
        .toBe("no interactive codex client");
    } finally {
      vi.stubEnv("PATH", pathBefore);
    }
  });

  it("uses a single Darwin ps row for start time and kernel executable name", async () => {
    const startToken = "Mon Dec  7 20:00:00 2026";
    const ps = vi.fn(async () => startToken + " S+ codex\n");
    await expect(inspectProcessIdentity(501, "darwin", ps)).resolves.toEqual({
      startToken, executableName: "codex",
    });
    expect(ps).toHaveBeenCalledExactlyOnceWith(
      "ps", ["-o", "lstart=", "-o", "state=", "-o", "ucomm=", "-p", "501"], 1_000,
    );
    ps.mockResolvedValueOnce(startToken + " Z+ codex\n");
    await expect(inspectProcessIdentity(501, "darwin", ps)).resolves.toBeNull();
    await expect(inspectProcessIdentity(501, "aix", ps)).resolves.toBeNull();
  });

  it("requires executable and creation date from the Windows PID lookup", async () => {
    const record = {
      CommandLine: "codex.exe",
      ExecutablePath: "C:\\bin\\codex.exe",
      CreationDate: "20261207200000.000000+000",
    };
    const runner = vi.fn(async () => JSON.stringify(record));
    await expect(inspectProcessIdentity(501, "win32", runner)).resolves.toMatchObject({
      executableName: record.ExecutablePath, startToken: record.CreationDate,
    });
    runner.mockResolvedValueOnce(JSON.stringify({ ...record, CreationDate: "" }));
    await expect(inspectProcessIdentity(501, "win32", runner)).resolves.toBeNull();
    runner.mockResolvedValueOnce(JSON.stringify({ ...record, ExecutablePath: "" }));
    await expect(inspectProcessIdentity(501, "win32", runner)).resolves.toBeNull();
    runner.mockRejectedValueOnce(new Error("CIM lookup timed out"));
    await expect(inspectProcessIdentity(501, "win32", runner)).resolves.toBeNull();
    await expect(inspectProcessIdentity(999_999_999, "linux")).resolves.toBeNull();
  });

  it("reads strict process identity after checking PID liveness", async () => {
    const pid = 5200;
    const identity = { startToken: "1234", executableName: "/bin/codex" };
    const probe = vi.spyOn(process, "kill").mockReturnValue(true);
    const inspect = vi.spyOn(processInspection, "inspectProcessIdentity").mockResolvedValue(identity);
    try {
      await expect(readVerifiedProcessIdentity(-1)).resolves.toBeNull();
      await expect(readVerifiedProcessIdentity(pid)).resolves.toEqual(identity);
      expect(probe).toHaveBeenCalledExactlyOnceWith(pid, 0);
      expect(inspect).toHaveBeenCalledExactlyOnceWith(pid);
    } finally {
      inspect.mockRestore();
      probe.mockRestore();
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
