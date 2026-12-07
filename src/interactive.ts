/**
 * Interactive-session detection for client wake hooks.
 *
 * Headless print-mode runs (`agy -p`, `grok -p`, `kimi -p`, `cursor-agent -p`,
 * `codex exec`) and subcommands (`mcp`, `acp`, `doctor`, etc.) MUST NOT receive
 * wake-arming continuation prompts, because any injected turn or stdout log line
 * alters the headless caller's output. When arguments or terminal attachment
 * cannot be verified positively, detection fails closed (`interactive: false`).
 */

import { execFile, type ExecFileOptions } from "node:child_process";
import { readFile, readlink, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { ClientName } from "./clients.js";

const execFileAsync = promisify(execFile);

export type ParsedClientMode =
  | "unknown"
  | "print"
  | "command"
  | "interactive"
  | "input";

export interface ProcessIdentity {
  readonly startToken: string;
  readonly executableName: string;
}

export interface ParentProcessSnapshot extends ProcessIdentity {
  readonly pid: number;
  readonly ppid?: number;
  readonly argv: readonly string[];
  readonly readsTerminal: boolean;
}

export type ExecCommandRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string>;

export interface InteractiveCheckResult {
  readonly interactive: boolean;
  readonly reason: string;
  readonly parent: ParentProcessSnapshot | null;
}

export type ParentProcessInspector = (
  parentPid?: number,
) => Promise<ParentProcessSnapshot | null>;

export type DaemonClientInspector = (params: {
  readonly daemon: ParentProcessSnapshot;
  readonly socketPath: string;
  readonly listenUrl: string;
}) => Promise<readonly ParentProcessSnapshot[] | null>;

export interface InteractiveCheckOptions {
  readonly source?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly daemonClients?: DaemonClientInspector;
  readonly armedThreadId?: string;
}

const AGY_BOOLS: ReadonlySet<string> = new Set([
  "c",
  "continue",
  "dangerously-skip-permissions",
  "disable-slash-commands",
  "new-project",
  "remote-agent",
  "remote-control",
  "sandbox",
]);

const AGY_VALUES: ReadonlySet<string> = new Set([
  "add-dir",
  "agent",
  "conversation",
  "effort",
  "i",
  "input-format",
  "json-schema",
  "log-file",
  "mode",
  "model",
  "output-format",
  "p",
  "print",
  "print-timeout",
  "project",
  "prompt",
  "prompt-interactive",
  "settings",
]);

const AGY_PRINT: ReadonlySet<string> = new Set(["p", "print", "prompt"]);
const AGY_PROMPTED: ReadonlySet<string> = new Set(["i", "prompt-interactive"]);

export function agyMode(args: readonly string[]): ParsedClientMode {
  let mode: ParsedClientMode = "input";
  let i = 1;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--") {
      if (i + 1 < args.length) return "command";
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      return "command";
    }
    const stripped = arg.startsWith("--") ? arg.slice(2) : arg.slice(1);
    if (stripped.length === 0 || stripped.startsWith("-") || stripped.startsWith("=")) {
      return "unknown";
    }
    const eqIdx = stripped.indexOf("=");
    const attached = eqIdx >= 0;
    const name = attached ? stripped.slice(0, eqIdx) : stripped;
    if (AGY_PRINT.has(name)) {
      return "print";
    }
    if (AGY_BOOLS.has(name)) {
      i += 1;
      continue;
    }
    if (AGY_VALUES.has(name)) {
      if (AGY_PROMPTED.has(name)) {
        mode = "interactive";
      }
      if (!attached) {
        i += 1;
        if (i >= args.length) return "unknown";
      }
      i += 1;
      continue;
    }
    return "unknown";
  }
  return mode;
}

const GROK_BOOLS: ReadonlySet<string> = new Set([
  "always-approve",
  "continue",
  "debug",
  "disable-web-search",
  "fork-session",
  "fullscreen",
  "help",
  "include-partial-messages",
  "minimal",
  "no-alt-screen",
  "no-plan",
  "no-subagents",
  "oauth",
  "restore-code",
  "verbatim",
  "version",
]);

const GROK_VALUES: ReadonlySet<string> = new Set([
  "add-dir",
  "agent",
  "agents",
  "allow",
  "allowed-tools",
  "allowedTools",
  "cwd",
  "debug-file",
  "deny",
  "disallowed-tools",
  "disallowedTools",
  "effort",
  "json-schema",
  "leader-socket",
  "max-turns",
  "model",
  "output-format",
  "permission-mode",
  "prompt-file",
  "prompt-json",
  "reasoning-effort",
  "ref",
  "rules",
  "sandbox",
  "session-id",
  "single",
  "system-prompt",
  "system-prompt-override",
  "tools",
  "worktree-ref",
]);

const GROK_OPTIONAL: ReadonlySet<string> = new Set(["resume", "worktree"]);
const GROK_PRINT: ReadonlySet<string> = new Set(["single", "prompt-file", "prompt-json"]);
const GROK_COMMANDS: ReadonlySet<string> = new Set([
  "agent",
  "clone",
  "completions",
  "dashboard",
  "disk-usage",
  "doctor",
  "du",
  "export",
  "help",
  "inspect",
  "leader",
  "login",
  "logout",
  "mcp",
  "memory",
  "models",
  "plugin",
  "sessions",
  "setup",
  "trace",
  "update",
  "usage",
  "v",
  "version",
  "worker",
  "worktree",
  "wrap",
]);

function grokShorts(
  group: string,
  args: readonly string[],
  index: number,
): readonly [ParsedClientMode, number] {
  for (let j = 0; j < group.length; j += 1) {
    const ch = group[j]!;
    if (ch === "p") return ["print", index];
    if (ch === "c" || ch === "h" || ch === "v") continue;
    if (ch === "m" || ch === "s") {
      if (j + 1 === group.length) {
        if (index + 1 >= args.length) return ["unknown", index + 1];
        return ["input", index + 1];
      }
      return ["input", index];
    }
    if (ch === "r" || ch === "w") {
      const next = args[index + 1];
      if (j + 1 === group.length && next !== undefined && !next.startsWith("-")) {
        return ["input", index + 1];
      }
      return ["input", index];
    }
    return ["unknown", index];
  }
  return ["input", index];
}

export function grokMode(args: readonly string[]): ParsedClientMode {
  let promptSeen = false;
  let i = 1;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--") return "input";
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      const attached = eqIdx >= 0;
      const name = attached ? body.slice(0, eqIdx) : body;
      if (GROK_PRINT.has(name)) return "print";
      if (GROK_BOOLS.has(name)) {
        i += 1;
        continue;
      }
      if (GROK_VALUES.has(name)) {
        if (!attached) {
          i += 1;
          if (i >= args.length) return "unknown";
        }
        i += 1;
        continue;
      }
      if (GROK_OPTIONAL.has(name)) {
        const next = args[i + 1];
        if (!attached && next !== undefined && !next.startsWith("-")) {
          i += 1;
        }
        i += 1;
        continue;
      }
      return "unknown";
    }
    if (arg.length > 1 && arg.startsWith("-")) {
      const [shortMode, nextIdx] = grokShorts(arg.slice(1), args, i);
      if (shortMode !== "input") return shortMode;
      i = nextIdx + 1;
      continue;
    }
    if (GROK_COMMANDS.has(arg)) return "command";
    if (promptSeen) return "unknown";
    promptSeen = true;
    i += 1;
  }
  return "input";
}

const KIMI_BOOLS: ReadonlySet<string> = new Set([
  "auto",
  "continue",
  "help",
  "plan",
  "version",
  "yolo",
]);

const KIMI_VALUES: ReadonlySet<string> = new Set([
  "add-dir",
  "agent",
  "agent-file",
  "model",
  "output-format",
  "prompt",
  "skills-dir",
]);

const KIMI_OPTIONAL: ReadonlySet<string> = new Set(["session"]);
const KIMI_COMMANDS: ReadonlySet<string> = new Set([
  "acp",
  "app",
  "doctor",
  "export",
  "fork",
  "help",
  "import-sessions",
  "install-desktop",
  "login",
  "migrate",
  "provider",
  "rc",
  "remote",
  "server",
  "session",
  "update",
  "upgrade",
  "vis",
  "web",
]);

function isKimiRewritten(args: readonly string[]): boolean {
  if (args.length < 2 || args[0] !== "kimi-code") return false;
  for (let i = 1; i < args.length; i += 1) {
    if (args[i] !== "") return false;
  }
  return true;
}

function kimiShorts(
  group: string,
  args: readonly string[],
  index: number,
): readonly [ParsedClientMode, number] {
  for (let j = 0; j < group.length; j += 1) {
    const ch = group[j]!;
    if (ch === "p") return ["print", index];
    if (ch === "c" || ch === "h" || ch === "V" || ch === "y") continue;
    if (ch === "m") {
      if (j + 1 === group.length) {
        if (index + 1 >= args.length) return ["unknown", index + 1];
        return ["input", index + 1];
      }
      return ["input", index];
    }
    if (ch === "S") {
      const next = args[index + 1];
      if (j + 1 === group.length && next !== undefined && !next.startsWith("-")) {
        return ["input", index + 1];
      }
      return ["input", index];
    }
    return ["unknown", index];
  }
  return ["input", index];
}

export function kimiMode(args: readonly string[]): ParsedClientMode {
  if (isKimiRewritten(args)) return "input";
  let i = 1;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--") {
      return i + 1 < args.length ? "command" : "input";
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      const attached = eqIdx >= 0;
      const name = attached ? body.slice(0, eqIdx) : body;
      if (name === "prompt") return "print";
      if (KIMI_BOOLS.has(name) && !attached) {
        i += 1;
        continue;
      }
      if (KIMI_VALUES.has(name)) {
        if (!attached) {
          i += 1;
          if (i >= args.length) return "unknown";
        }
        i += 1;
        continue;
      }
      if (KIMI_OPTIONAL.has(name)) {
        const next = args[i + 1];
        if (!attached && next !== undefined && !next.startsWith("-")) {
          i += 1;
        }
        i += 1;
        continue;
      }
      return "unknown";
    }
    if (arg.length > 1 && arg.startsWith("-")) {
      const [shortMode, nextIdx] = kimiShorts(arg.slice(1), args, i);
      if (shortMode !== "input") return shortMode;
      i = nextIdx + 1;
      continue;
    }
    if (KIMI_COMMANDS.has(arg)) return "command";
    return "unknown";
  }
  return "input";
}

const CURSOR_BOOLS: ReadonlySet<string> = new Set([
  "use-system-ca",
  "disable-auto-update",
  "stream-partial-output",
  "plan",
  "force",
  "yolo",
  "auto-review",
  "approve-mcps",
  "trust",
  "list-models",
  "skip-worktree-setup",
  "help",
  "version",
  "continue",
]);

const CURSOR_VALUES: ReadonlySet<string> = new Set([
  "api-key",
  "header",
  "endpoint",
  "output-format",
  "mode",
  "model",
  "sandbox",
  "workspace",
  "add-dir",
  "plugin-dir",
  "worktree-base",
]);

const CURSOR_OPTIONAL: ReadonlySet<string> = new Set(["resume", "worktree"]);
const CURSOR_COMMANDS: ReadonlySet<string> = new Set([
  "persist",
  "install-shell-integration",
  "uninstall-shell-integration",
  "login",
  "logout",
  "mcp",
  "plugin",
  "worker",
  "status",
  "whoami",
  "models",
  "team",
  "bedrock",
  "about",
  "update",
  "create-chat",
  "generate-rule",
  "rule",
  "agent",
  "ls",
  "resume",
  "help",
]);

function cursorShorts(
  group: string,
  args: readonly string[],
  index: number,
): readonly [ParsedClientMode, number] {
  for (let j = 0; j < group.length; j += 1) {
    const ch = group[j]!;
    if (ch === "p") return ["print", index];
    if (ch === "f" || ch === "h" || ch === "v") continue;
    if (ch === "H" || ch === "e") {
      if (j + 1 === group.length) {
        if (index + 1 >= args.length) return ["unknown", index + 1];
        return ["input", index + 1];
      }
      return ["input", index];
    }
    if (ch === "w") {
      const next = args[index + 1];
      if (j + 1 === group.length && next !== undefined && !next.startsWith("-")) {
        return ["input", index + 1];
      }
      return ["input", index];
    }
    return ["unknown", index];
  }
  return ["input", index];
}

export function cursorMode(args: readonly string[]): ParsedClientMode {
  let i = 1;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--") return "input";
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      const attached = eqIdx >= 0;
      const name = attached ? body.slice(0, eqIdx) : body;
      if (name === "print") {
        return attached ? "unknown" : "print";
      }
      if (CURSOR_BOOLS.has(name)) {
        if (attached) return "unknown";
        i += 1;
        continue;
      }
      if (CURSOR_VALUES.has(name)) {
        if (!attached) {
          i += 1;
          if (i >= args.length) return "unknown";
        }
        i += 1;
        continue;
      }
      if (CURSOR_OPTIONAL.has(name)) {
        const next = args[i + 1];
        if (!attached && next !== undefined && !next.startsWith("-")) {
          i += 1;
        }
        i += 1;
        continue;
      }
      return "unknown";
    }
    if (arg.length > 1 && arg.startsWith("-")) {
      const [shortMode, nextIdx] = cursorShorts(arg.slice(1), args, i);
      if (shortMode !== "input") return shortMode;
      i = nextIdx + 1;
      continue;
    }
    if (CURSOR_COMMANDS.has(arg)) return "command";
    i += 1;
  }
  return "input";
}

const CODEX_BOOLS: ReadonlySet<string> = new Set([
  "full-auto",
  "dangerously-bypass-approvals-and-sandbox",
  "dangerously-bypass-hook-trust",
  "approve-for-me",
  "not-so-yolo",
  "yolo",
  "oss",
  "search",
  "no-alt-screen",
  "no-daemon",
  "worktree",
  "strict-config",
  "cloud",
  "help",
  "version",
]);

const CODEX_RESUME_BOOLS: ReadonlySet<string> = new Set([
  "last",
  "all",
  "include-non-interactive",
]);

const CODEX_VALUES: ReadonlySet<string> = new Set([
  "model",
  "config",
  "profile",
  "sandbox",
  "ask-for-approval",
  "cd",
  "image",
  "add-dir",
  "enable",
  "disable",
  "local-provider",
  "color",
  "remote",
  "remote-auth-token-env",
  "env",
]);

const CODEX_COMMANDS: ReadonlySet<string> = new Set([
  "exec",
  "e",
  "review",
  "login",
  "logout",
  "mcp",
  "mcp-server",
  "plugin",
  "app-server",
  "remote-control",
  "app",
  "completion",
  "update",
  "sandbox",
  "debug",
  "apply",
  "a",
  "archive",
  "delete",
  "unarchive",
  "migrate-rollouts",
  "migrate-nfs-db",
  "cloud",
  "exec-server",
  "features",
  "help",
  "queue",
  "doctor",
  "fork",
]);

const CODEX_APP_SERVER_BOOLS: ReadonlySet<string> = new Set([
  "remote-control",
  "managed-daemon",
  "analytics-default-enabled",
  "strict-config",
]);

const CODEX_APP_SERVER_VALUES: ReadonlySet<string> = new Set([
  "listen",
  "config",
  "enable",
  "disable",
  "cloud-skills-snapshot",
  "code-mode-host",
  "startup-client-info",
  "ws-auth",
  "ws-token-file",
  "ws-token-sha256",
  "ws-shared-secret-file",
  "ws-issuer",
  "ws-audience",
  "ws-max-clock-skew-seconds",
]);

function codexShorts(
  group: string,
  args: readonly string[],
  index: number,
): readonly [ParsedClientMode, number] {
  for (let j = 0; j < group.length; j += 1) {
    const ch = group[j]!;
    if (ch === "h" || ch === "V") continue;
    if (
      ch === "m" ||
      ch === "c" ||
      ch === "p" ||
      ch === "s" ||
      ch === "a" ||
      ch === "C" ||
      ch === "i"
    ) {
      if (j + 1 === group.length) {
        if (index + 1 >= args.length) return ["unknown", index + 1];
        return ["input", index + 1];
      }
      return ["input", index];
    }
    return ["unknown", index];
  }
  return ["input", index];
}

export function codexMode(args: readonly string[]): ParsedClientMode {
  let inResume = false;
  let resumeLast = false;
  let positionals = 0;
  let i = 1;
  while (i < args.length) {
    const arg = args[i]!;
    const maxPos = inResume && !resumeLast ? 2 : 1;
    if (arg === "--") {
      const rest = args.length - (i + 1);
      return positionals + rest <= maxPos ? "input" : "unknown";
    }
    if (arg === "-") return "unknown";
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      const attached = eqIdx >= 0;
      const name = attached ? body.slice(0, eqIdx) : body;
      if (CODEX_BOOLS.has(name) || (inResume && CODEX_RESUME_BOOLS.has(name))) {
        if (attached) return "unknown";
        if (name === "last") resumeLast = true;
        i += 1;
        continue;
      }
      if (CODEX_VALUES.has(name)) {
        if (!attached) {
          i += 1;
          if (i >= args.length) return "unknown";
        }
        i += 1;
        continue;
      }
      return "unknown";
    }
    if (arg.length > 1 && arg.startsWith("-")) {
      const [shortMode, nextIdx] = codexShorts(arg.slice(1), args, i);
      if (shortMode !== "input") return shortMode;
      i = nextIdx + 1;
      continue;
    }
    if (!inResume && positionals === 0) {
      if (arg === "resume") {
        inResume = true;
        i += 1;
        continue;
      }
      if (CODEX_COMMANDS.has(arg)) return "command";
    }
    positionals += 1;
    if (positionals > maxPos) return "unknown";
    i += 1;
  }
  if (inResume && resumeLast && positionals > 1) return "unknown";
  return "input";
}

function consumeCodexRootOption(
  args: readonly string[],
  index: number,
): number | null {
  const arg = args[index]!;
  if (arg.startsWith("--")) {
    const body = arg.slice(2);
    const eqIdx = body.indexOf("=");
    const attached = eqIdx >= 0;
    const name = attached ? body.slice(0, eqIdx) : body;
    if (name === "help" || name === "version") return null;
    if (CODEX_BOOLS.has(name)) {
      return attached ? null : index + 1;
    }
    if (CODEX_VALUES.has(name)) {
      if (attached) return index + 1;
      return index + 1 < args.length ? index + 2 : null;
    }
    return null;
  }
  const group = arg.slice(1);
  if (group.includes("h") || group.includes("V")) return null;
  const [shortMode, nextIdx] = codexShorts(group, args, index);
  return shortMode === "input" ? nextIdx + 1 : null;
}

function findCodexSubcommandIndex(
  args: readonly string[],
  subcommand: string,
): number {
  let i = 1;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === subcommand) return i;
    if (!arg.startsWith("-") || arg === "-" || arg === "--") return -1;
    const next = consumeCodexRootOption(args, i);
    if (next === null) return -1;
    i = next;
  }
  return -1;
}

export function codexAppServerUnixListenUrl(
  args: readonly string[],
): string | null {
  const subIdx = findCodexSubcommandIndex(args, "app-server");
  if (subIdx < 0) return null;

  let listenUrl: string | null = null;
  let i = subIdx + 1;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      const attached = eqIdx >= 0;
      const name = attached ? body.slice(0, eqIdx) : body;
      if (CODEX_APP_SERVER_BOOLS.has(name)) {
        if (attached) return null;
        i += 1;
        continue;
      }
      if (CODEX_APP_SERVER_VALUES.has(name)) {
        const val = attached ? body.slice(eqIdx + 1) : args[i + 1];
        if (val === undefined) return null;
        if (name === "listen") listenUrl = val;
        i += attached ? 1 : 2;
        continue;
      }
      return null;
    }
    if (arg === "-c") {
      if (i + 1 >= args.length) return null;
      i += 2;
      continue;
    }
    if (arg.startsWith("-c") && arg.length > 2) {
      i += 1;
      continue;
    }
    return null;
  }

  if (listenUrl === null || !listenUrl.startsWith("unix://")) return null;
  if (listenUrl === "unix://") return listenUrl;
  return listenUrl.slice("unix://".length).trim().length > 0 ? listenUrl : null;
}

export function isCodexDaemonUpdateLoop(
  args: readonly string[],
  daemonPid: number,
): boolean {
  const subIdx = findCodexSubcommandIndex(args, "app-server");
  if (
    subIdx < 0 ||
    args[subIdx + 1] !== "daemon" ||
    args[subIdx + 2] !== "pid-update-loop"
  ) return false;
  const loopArgs = args.slice(subIdx + 3);
  return loopArgs.some((arg, i) =>
    arg === `--daemon-pid=${daemonPid}` ||
    (arg === "--daemon-pid" && loopArgs[i + 1] === String(daemonPid)),
  );
}

export function extractCodexQueueThread(args: readonly string[]): string | null {
  const subIdx = findCodexSubcommandIndex(args, "queue");
  if (subIdx < 0) return null;
  let thread: string | null = null;
  for (let i = subIdx + 1; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--resume") continue;
    const equals = arg.indexOf("=");
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    if (flag !== "--thread" && flag !== "--message") return null;
    const value = equals < 0 ? args[++i] : arg.slice(equals + 1);
    if (!value) return null;
    if (flag === "--message") continue;
    if (thread !== null) return null;
    thread = value.trim().toLowerCase();
  }
  return thread || null;
}

function resolveBasePathForPlatform(
  raw: string,
  platform: NodeJS.Platform,
): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  if (pathImpl.isAbsolute(trimmed)) {
    return pathImpl.normalize(trimmed);
  }
  return platform === process.platform ? pathImpl.resolve(trimmed) : null;
}

function resolveCodexHomeForPlatform(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  const explicit = source["CODEX_HOME"];
  if (typeof explicit === "string" && explicit.trim().length > 0) {
    return resolveBasePathForPlatform(explicit, platform);
  }
  const homeRaw =
    platform === "win32"
      ? (source["USERPROFILE"] ?? source["HOME"])
      : (source["HOME"] ?? source["USERPROFILE"]);
  const fallback =
    typeof homeRaw === "string" && homeRaw.trim().length > 0
      ? homeRaw
      : platform === process.platform
        ? os.homedir()
        : "";
  const resolvedHome = resolveBasePathForPlatform(fallback, platform);
  if (resolvedHome === null) return null;
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  return pathImpl.join(resolvedHome, ".codex");
}

export function resolveCodexAppServerSocketPath(
  listenUrl: string,
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!listenUrl.startsWith("unix://")) return null;
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const rawPath = listenUrl.slice("unix://".length);
  if (rawPath.length > 0) {
    return pathImpl.isAbsolute(rawPath) ? pathImpl.normalize(rawPath) : null;
  }
  const codexHome = resolveCodexHomeForPlatform(source, platform);
  if (codexHome === null) return null;
  return pathImpl.join(
    codexHome,
    "app-server-control",
    "app-server-control.sock",
  );
}

const SHELL_WRAPPERS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "dash",
  "ash",
  "zsh",
  "fish",
  "ksh",
  "csh",
  "tcsh",
  "cmd",
  "powershell",
  "pwsh",
  "busybox",
  "npx",
  "npm",
]);

const KNOWN_CLIENTS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "copilot",
  "cursor",
  "cursor-agent",
  "agy",
  "antigravity",
  "grok",
  "kimi",
  "kimi-code",
]);

function normalizeExecutableBase(raw: string): string {
  const normalized = raw.replaceAll("\\", "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

export function matchesExpectedExecutable(
  client: ClientName,
  executableName: string,
  argv0?: string,
): boolean {
  const candidates = [normalizeExecutableBase(executableName)];
  if (typeof argv0 === "string" && argv0.length > 0) {
    candidates.push(normalizeExecutableBase(argv0));
  }
  const matchesOne = (base: string): boolean => {
    switch (client) {
      case "antigravity":
        return base === "agy" || base === "antigravity";
      case "grok":
        return base === "grok";
      case "kimi":
        return base === "kimi" || base === "kimi-code";
      case "cursor":
        return base === "cursor-agent" || base === "node";
      case "codex":
        return base === "codex";
      case "claude":
        return base === "claude";
      case "copilot":
        return base === "copilot";
    }
  };
  return candidates.some((base) => matchesOne(base));
}

function isShellSnapshot(snap: ParentProcessSnapshot): boolean {
  const argv0Base = normalizeExecutableBase(snap.argv[0] ?? "");
  if (KNOWN_CLIENTS.has(argv0Base)) {
    return false;
  }
  const exeBase = normalizeExecutableBase(snap.executableName);
  return SHELL_WRAPPERS.has(exeBase) || SHELL_WRAPPERS.has(argv0Base);
}

function isKnownClientSnapshot(snap: ParentProcessSnapshot): boolean {
  const exeBase = normalizeExecutableBase(snap.executableName);
  const argv0Base = normalizeExecutableBase(snap.argv[0] ?? "");
  return KNOWN_CLIENTS.has(exeBase) || KNOWN_CLIENTS.has(argv0Base);
}

export function parseLinuxStat(
  statText: string,
): { readonly state: string; readonly ppid: number; readonly startToken: string } | null {
  const closeParen = statText.lastIndexOf(")");
  if (closeParen < 0) return null;
  const fields = statText
    .slice(closeParen + 1)
    .trim()
    .split(/\s+/);
  const state = fields[0];
  const ppid = Number(fields[1]);
  const startTime = fields[19];
  if (
    typeof state !== "string" ||
    state.length === 0 ||
    state === "Z" ||
    state === "X" ||
    state === "x" ||
    !Number.isInteger(ppid) ||
    typeof startTime !== "string" ||
    startTime.length === 0
  ) {
    return null;
  }
  return { state, ppid, startToken: startTime };
}

function isLinuxTerminalLink(target: string): boolean {
  return (
    target.startsWith("/dev/pts/") ||
    target.startsWith("/dev/tty") ||
    target === "/dev/console"
  );
}

const defaultExecRunner: ExecCommandRunner = async (file, args, timeoutMs) => {
  const { stdout } = await execFileAsync(file, [...args], {
    timeout: timeoutMs,
    windowsHide: true,
  });
  return stdout;
};

export async function inspectLinuxProcess(
  pid: number,
  procRoot = "/proc",
  requireExecutable = false,
): Promise<ParentProcessSnapshot | null> {
  const pidDir = `${procRoot}/${pid}`;
  try {
    const [cmdRaw, statText] = await Promise.all([
      readFile(`${pidDir}/cmdline`),
      readFile(`${pidDir}/stat`, "utf8"),
    ]);
    const parsedStat = parseLinuxStat(statText);
    if (parsedStat === null || cmdRaw.length === 0) return null;
    const parts = cmdRaw.toString("utf8").split("\0");
    if (parts.length > 0 && parts[parts.length - 1] === "") {
      parts.pop();
    }
    if (parts.length === 0) return null;

    let exeName = parts[0]!;
    try {
      exeName = await readlink(`${pidDir}/exe`);
    } catch {
      if (requireExecutable) return null;
      // Preserve argv[0] fallback for legacy ancestor detection.
    }

    const fd0Link = await readlink(`${pidDir}/fd/0`).catch(() => "");
    if (requireExecutable) {
      const currentStat = parseLinuxStat(await readFile(`${pidDir}/stat`, "utf8"));
      if (currentStat?.startToken !== parsedStat.startToken) return null;
    }
    return {
      pid,
      ppid: parsedStat.ppid,
      startToken: parsedStat.startToken,
      executableName: exeName,
      argv: parts,
      readsTerminal: isLinuxTerminalLink(fd0Link),
    };
  } catch {
    return null;
  }
}

export function splitPosixCommandLine(line: string): string[] | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let tokenStarted = false;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if (quote === null && (ch === " " || ch === "\t")) {
      if (tokenStarted) {
        args.push(current);
        current = "";
        tokenStarted = false;
      }
      i += 1;
      continue;
    }
    tokenStarted = true;
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      i += 1;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= trimmed.length) return null;
      current += trimmed[i + 1]!;
      i += 2;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }

  if (quote !== null) return null;
  if (tokenStarted) args.push(current);
  return args.length > 0 ? args : null;
}

export async function inspectDarwinProcess(
  pid: number,
  execRunner: ExecCommandRunner = defaultExecRunner,
): Promise<ParentProcessSnapshot | null> {
  try {
    const [ppidRaw, ttyRaw, startRaw, cmdRaw] = await Promise.all([
      execRunner("ps", ["-o", "ppid=", "-p", String(pid)], 1_000),
      execRunner("ps", ["-o", "tty=", "-p", String(pid)], 1_000),
      execRunner("ps", ["-o", "lstart=", "-p", String(pid)], 1_000),
      execRunner("ps", ["-o", "command=", "-p", String(pid)], 1_000),
    ]);
    const commandLine = cmdRaw.trim();
    const startToken = startRaw.trim();
    const tty = ttyRaw.trim();
    const ppid = Number(ppidRaw.trim());
    if (commandLine.length === 0 || startToken.length === 0) return null;
    const argv = splitPosixCommandLine(commandLine);
    if (argv === null) return null;
    return {
      pid,
      ppid: Number.isInteger(ppid) && ppid > 0 ? ppid : 0,
      startToken,
      executableName: argv[0] ?? "",
      argv,
      readsTerminal: tty.length > 0 && tty !== "??" && tty !== "?",
    };
  } catch {
    return null;
  }
}

export function splitWindowsCommandLine(line: string): string[] | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.includes('""')) {
    return null;
  }
  const args: string[] = [];
  let current = "";
  let inQuotes = false;
  let tokenStarted = false;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if (!inQuotes && (ch === " " || ch === "\t")) {
      if (tokenStarted) {
        args.push(current);
        current = "";
        tokenStarted = false;
      }
      i += 1;
      continue;
    }
    tokenStarted = true;
    if (ch === "\\") {
      let backslashes = 0;
      while (i < trimmed.length && trimmed[i] === "\\") {
        backslashes += 1;
        i += 1;
      }
      if (i < trimmed.length && trimmed[i] === '"') {
        current += "\\".repeat(Math.floor(backslashes / 2));
        if (backslashes % 2 === 0) {
          inQuotes = !inQuotes;
        } else {
          current += '"';
        }
        i += 1;
      } else {
        current += "\\".repeat(backslashes);
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }

  if (inQuotes) return null;
  if (tokenStarted) args.push(current);
  return args.length > 0 ? args : null;
}

interface Win32ProcessRecord {
  readonly ParentProcessId?: unknown;
  readonly SessionId?: unknown;
  readonly ExecutablePath?: unknown;
  readonly CommandLine?: unknown;
  readonly CreationDate?: unknown;
}

function parseWin32ProcessRecord(
  parsed: Win32ProcessRecord,
  pid: number,
  requireIdentity: boolean,
): ParentProcessSnapshot | null {
  const cmdLine = typeof parsed.CommandLine === "string" ? parsed.CommandLine : "";
  const argv = splitWindowsCommandLine(cmdLine);
  if (argv === null) return null;
  const startToken =
    typeof parsed.CreationDate === "string" ? parsed.CreationDate.trim() : "";
  const exePath =
    typeof parsed.ExecutablePath === "string" ? parsed.ExecutablePath.trim() : "";
  if (requireIdentity && (!startToken || !exePath)) return null;
  const ppid =
    typeof parsed.ParentProcessId === "number" && Number.isInteger(parsed.ParentProcessId)
      ? parsed.ParentProcessId
      : 0;
  const sessionId =
    typeof parsed.SessionId === "number" && Number.isInteger(parsed.SessionId)
      ? parsed.SessionId
      : 0;
  return {
    pid,
    ppid,
    startToken: startToken || String(pid),
    executableName: exePath || argv[0]!,
    argv,
    readsTerminal: sessionId > 0,
  };
}

export async function inspectWin32Process(
  pid: number,
  execRunner: ExecCommandRunner = defaultExecRunner,
  requireIdentity = false,
): Promise<ParentProcessSnapshot | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const script =
      `Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | ` +
      "Select-Object ParentProcessId,SessionId,ExecutablePath,CommandLine,CreationDate | " +
      "ConvertTo-Json -Compress";
    const stdout = await execRunner(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      1_500,
    );
    const trimmed = stdout.trim();
    if (trimmed.length === 0) return null;
    const parsed = JSON.parse(trimmed) as Win32ProcessRecord;
    return parseWin32ProcessRecord(parsed, pid, requireIdentity);
  } catch {
    return null;
  }
}

export async function inspectProcessIdentity(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  execRunner: ExecCommandRunner = defaultExecRunner,
): Promise<ProcessIdentity | null> {
  if (platform === "linux") return inspectLinuxProcess(pid, "/proc", true);
  if (platform === "win32") return inspectWin32Process(pid, execRunner, true);
  if (platform !== "darwin") return null;
  // ucomm is the kernel executable name. Read it with lstart in the same row.
  const raw = await execRunner(
    "ps", ["-o", "lstart=", "-o", "state=", "-o", "ucomm=", "-p", String(pid)], 1_000,
  );
  const match = /^(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+([^Z\s]\S*)\s+(\S+)$/.exec(raw.trim());
  return match === null ? null : { startToken: match[1]!, executableName: match[3]! };
}

export async function walkNearestAncestor(
  startPid: number,
  lookup: (pid: number) => Promise<ParentProcessSnapshot | null>,
): Promise<ParentProcessSnapshot | null> {
  let pid = startPid;
  let fallback: ParentProcessSnapshot | null = null;
  for (let depth = 0; depth < 16; depth += 1) {
    if (!Number.isInteger(pid) || pid <= 1) break;
    const snap = await lookup(pid);
    if (snap === null) break;
    if (!isShellSnapshot(snap)) {
      fallback ??= snap;
      if (isKnownClientSnapshot(snap)) {
        return snap;
      }
    }
    const nextPid = snap.ppid ?? 0;
    if (nextPid <= 1 || nextPid === pid) break;
    pid = nextPid;
  }
  return fallback;
}

export async function inspectParentProcess(
  parentPid: number = process.ppid,
  platform: NodeJS.Platform = process.platform,
  execRunner: ExecCommandRunner = defaultExecRunner,
): Promise<ParentProcessSnapshot | null> {
  if (!Number.isInteger(parentPid) || parentPid <= 1) return null;
  const lookup = (pid: number): Promise<ParentProcessSnapshot | null> => {
    if (platform === "linux") return inspectLinuxProcess(pid);
    if (platform === "darwin") return inspectDarwinProcess(pid, execRunner);
    if (platform === "win32") return inspectWin32Process(pid, execRunner);
    return Promise.resolve(null);
  };
  return walkNearestAncestor(parentPid, lookup);
}

function parserForClient(client: ClientName): (args: readonly string[]) => ParsedClientMode {
  switch (client) {
    case "antigravity":
      return agyMode;
    case "grok":
      return grokMode;
    case "kimi":
      return kimiMode;
    case "cursor":
      return cursorMode;
    case "codex":
      return codexMode;
    case "claude":
    case "copilot":
      return () => "input";
  }
}

async function safeRealpath(candidate: string): Promise<string | null> {
  try {
    return await realpath(candidate);
  } catch {
    return null;
  }
}

async function candidateSocketPaths(
  socketPath: string,
): Promise<ReadonlySet<string>> {
  const candidates = new Set<string>([socketPath]);
  const sockDir = path.dirname(socketPath);
  const homeDir = path.dirname(sockDir);
  const [directReal, realHome] = await Promise.all([
    safeRealpath(socketPath), safeRealpath(homeDir),
  ]);
  if (directReal !== null) candidates.add(directReal);
  if (realHome !== null) {
    candidates.add(
      path.join(realHome, path.basename(sockDir), path.basename(socketPath)),
    );
  }
  return candidates;
}

interface SsUnixRow {
  readonly state: string;
  readonly recvQueue: string;
  readonly address: string;
  readonly inode: string;
  readonly peerInode: string;
  readonly users: string | undefined;
}

function parseLinuxSsLine(line: string): SsUnixRow | null {
  // UNIX_DIAG supplies the local pathname and the peer inode. ss prints "*" as the
  // remote address even when that inode belongs to a named socket.
  const match = /^u_str\s+(LISTEN|ESTAB)\s+(\d+)\s+\d+\s+(.+?)\s+(\d+)\s+\*\s+(\d+)(?:\s+(.+))?$/.exec(line);
  if (match === null) return null;
  const [, state, recvQueue, address, inode, peerInode, users] = match;
  return { state: state!, recvQueue: recvQueue!, address: address!, inode: inode!, peerInode: peerInode!, users };
}

function parseSsOwners(users: string | undefined): number[] | null {
  if (users === undefined || !users.startsWith("users:(")) return null;
  const owner = /\("[^"]*",pid=([1-9]\d*),fd=\d+\)([,)]|$)/y;
  const pids = new Set<number>();
  owner.lastIndex = "users:(".length;
  let match: RegExpExecArray | null;
  while ((match = owner.exec(users)) !== null) {
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid)) return null;
    pids.add(pid);
    if (match[2] === ")") return owner.lastIndex === users.length ? [...pids] : null;
  }
  return null;
}

export function parseLinuxSsUnixPeerPids(
  ssOutput: string,
  daemonPid: number,
  socketPaths: ReadonlySet<string>,
): number[] | null {
  const rowsByInode = new Map<string, SsUnixRow | null>();
  const socketRows: SsUnixRow[] = [];
  for (const rawLine of ssOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    const row = parseLinuxSsLine(line);
    if (row === null) {
      if ([...socketPaths].some((socketPath) => line.includes(socketPath))) return null;
      continue;
    }
    rowsByInode.set(row.inode, rowsByInode.has(row.inode) ? null : row);
    if (socketPaths.has(row.address)) socketRows.push(row);
  }

  let listening = false;
  const peerPids = new Set<number>();
  for (const row of socketRows) {
    const owners = parseSsOwners(row.users);
    if (rowsByInode.get(row.inode) !== row || !owners?.includes(daemonPid)) return null;
    for (const pid of owners) peerPids.add(pid);

    if (row.state === "LISTEN") {
      // A pending connection appears in the listen backlog before ss can pair it.
      if (row.recvQueue !== "0" || row.peerInode !== "0") return null;
      listening = true;
      continue;
    }

    const peer = rowsByInode.get(row.peerInode);
    if (peer == null || peer.state !== "ESTAB" || peer.peerInode !== row.inode) return null;
    const peerOwners = parseSsOwners(peer.users);
    if (peerOwners === null) return null;
    for (const pid of peerOwners) peerPids.add(pid);
  }

  if (!listening && socketRows.length > 0) return null;
  peerPids.delete(daemonPid);
  return [...peerPids];
}

const SS_MAX_BUFFER = 4 * 1024 * 1024;
const DAEMON_PEER_DEADLINE_MS = 1_500;

type SsRunner = (
  file: string,
  args: string[],
  options: ExecFileOptions & { readonly encoding: "utf8" },
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

export async function inspectCodexDaemonClients(
  params: Parameters<DaemonClientInspector>[0],
  options: {
    readonly platform?: NodeJS.Platform;
    readonly execRunner?: SsRunner;
    readonly procRoot?: string;
  } = {},
): Promise<readonly ParentProcessSnapshot[] | null> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") return null;

  const start = performance.now();
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, DAEMON_PEER_DEADLINE_MS);
  });

  const inspect = async (): Promise<ParentProcessSnapshot[] | null> => {
    const execRunner = options.execRunner ?? execFileAsync;
    // A pathname filter omits unnamed client endpoints. Read both sides from
    // one dump and include listening sockets to detect a pending connection.
    const { stdout, stderr } = await execRunner("ss", ["-H", "-x", "-p", "-a"], {
      encoding: "utf8",
      maxBuffer: SS_MAX_BUFFER,
      killSignal: "SIGKILL",
      signal,
    });
    if (stderr.trim() || signal.aborted) return null;
    const paths = await candidateSocketPaths(params.socketPath);
    if (signal.aborted) return null;
    const pids = parseLinuxSsUnixPeerPids(stdout, params.daemon.pid, paths);
    if (pids === null) return null;
    const clients: ParentProcessSnapshot[] = [];
    for (const pid of pids) {
      const client = await inspectLinuxProcess(pid, options.procRoot, true);
      if (client === null || signal.aborted) return null;
      clients.push(client);
    }
    return clients;
  };

  try {
    const clients = await Promise.race([inspect(), deadline]);
    return performance.now() - start < DAEMON_PEER_DEADLINE_MS ? clients : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer!);
  }
}

async function checkCodexAppServerInteractive(
  daemon: ParentProcessSnapshot,
  listenUrl: string,
  options: InteractiveCheckOptions,
): Promise<InteractiveCheckResult> {
  const source = options.source ?? process.env;
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    return {
      interactive: false,
      reason: `daemon peer inspection unsupported on ${platform}`,
      parent: daemon,
    };
  }
  const socketPath = resolveCodexAppServerSocketPath(listenUrl, source, platform);
  if (socketPath === null) {
    return { interactive: false, reason: "subcommand", parent: daemon };
  }
  const clientInspector: DaemonClientInspector =
    options.daemonClients ??
    ((p) => inspectCodexDaemonClients(p, { platform }));
  const clients = await clientInspector({ daemon, socketPath, listenUrl });
  if (clients === null || clients.length === 0) {
    return { interactive: false, reason: "no interactive codex client", parent: daemon };
  }

  const seenPids = new Set<number>();
  const verified: ParentProcessSnapshot[] = [];
  for (const clientSnap of clients) {
    if (clientSnap.pid === daemon.pid) continue;
    if (clientSnap.argv.length === 0) {
      return { interactive: false, reason: "arguments unreadable", parent: clientSnap };
    }
    if (!matchesExpectedExecutable("codex", clientSnap.executableName)) {
      return { interactive: false, reason: "no codex process", parent: clientSnap };
    }
    if (
      clientSnap.executableName === daemon.executableName &&
      isCodexDaemonUpdateLoop(clientSnap.argv, daemon.pid)
    ) continue;
    const clientMode = codexMode(clientSnap.argv);
    if (clientMode === "command") {
      if (
        options.armedThreadId !== undefined &&
        extractCodexQueueThread(clientSnap.argv) === options.armedThreadId
      ) {
        continue;
      }
      return { interactive: false, reason: "subcommand", parent: clientSnap };
    }
    if (clientMode !== "input") {
      return { interactive: false, reason: "unknown argument", parent: clientSnap };
    }
    if (!clientSnap.readsTerminal) {
      return { interactive: false, reason: "input is not a terminal", parent: clientSnap };
    }
    if (!seenPids.has(clientSnap.pid)) {
      seenPids.add(clientSnap.pid);
      verified.push(clientSnap);
    }
  }

  if (verified.length !== 1) {
    return { interactive: false, reason: "ambiguous codex clients", parent: daemon };
  }
  return { interactive: true, reason: "", parent: verified[0]! };
}

export async function checkInteractiveSession(
  client: ClientName,
  inspector: ParentProcessInspector = inspectParentProcess,
  options: InteractiveCheckOptions = {},
): Promise<InteractiveCheckResult> {
  const parent = await inspector();
  if (parent === null || parent.argv.length === 0) {
    return { interactive: false, reason: "arguments unreadable", parent: null };
  }
  if (!matchesExpectedExecutable(client, parent.executableName, parent.argv[0])) {
    return { interactive: false, reason: `no ${client} process`, parent };
  }
  const mode = parserForClient(client)(parent.argv);
  if (mode === "print") {
    return { interactive: false, reason: "print mode", parent };
  }
  if (mode === "command") {
    if (client === "codex") {
      const listenUrl = codexAppServerUnixListenUrl(parent.argv);
      if (listenUrl !== null) {
        return checkCodexAppServerInteractive(parent, listenUrl, options);
      }
    }
    return { interactive: false, reason: "subcommand", parent };
  }
  if (mode === "unknown") {
    return { interactive: false, reason: "unknown argument", parent };
  }
  if (mode === "interactive") {
    return { interactive: true, reason: "", parent };
  }
  if (!parent.readsTerminal) {
    return { interactive: false, reason: "input is not a terminal", parent };
  }
  return { interactive: true, reason: "", parent };
}
