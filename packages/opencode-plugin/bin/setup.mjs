#!/usr/bin/env node

import {
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { accessSync, constants, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parse,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OPENCODE_PLUGIN_PACKAGE = "@remembrance-ai/opencode-plugin";
const LEGACY_OPENCODE_PLUGIN_PACKAGE = "@remembrance/opencode-plugin";
const MCP_SERVER_PACKAGE = "@remembrance-ai/mcp-server";

function isPackageSpec(value, packageName) {
  return value === packageName || value.startsWith(`${packageName}@`);
}

const TREE_OPTIONS = { allowTrailingComma: true, disallowComments: false };
// Each object that setup reads or edits, with the names it reads there.
const SETUP_KEYS = [
  [[], ["plugin", "mcp"]],
  [["mcp"], ["remembrance", "servers"]],
  [
    ["mcp", "remembrance"],
    ["type", "command", "enabled", "environment"],
  ],
  [["mcp", "remembrance", "environment"], ["REMEMBRANCE_PLUGIN_HOST"]],
  [["mcp", "servers"], ["remembrance"]],
];

function isOurPlugin(entry) {
  const name = Array.isArray(entry) ? entry[0] : entry;
  return (
    typeof name === "string" &&
    (isPackageSpec(name, OPENCODE_PLUGIN_PACKAGE) ||
      isPackageSpec(name, LEGACY_OPENCODE_PLUGIN_PACKAGE))
  );
}

export function defaultOpenCodeConfigPath(env = process.env, home = homedir()) {
  if (env.OPENCODE_CONFIG?.trim()) {
    return resolve(env.OPENCODE_CONFIG.trim());
  }
  const configRoot =
    env.OPENCODE_CONFIG_DIR?.trim() ||
    join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "opencode");
  return resolve(configRoot, "opencode.json");
}

function parseConfig(source, label = "OpenCode config") {
  const errors = [];
  const parsed = parse(source.trim() ? source : "{}", errors, TREE_OPTIONS);
  if (
    errors.length > 0 ||
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    const detail =
      errors.length > 0
        ? printParseErrorCode(errors[0].error)
        : "root must be an object";
    throw new Error(
      `${label} is not valid JSONC (${detail}); no changes were written.`,
    );
  }
  return parsed;
}

function serverEntry(serverSpec) {
  return {
    type: "local",
    command: ["npx", "-y", serverSpec],
    enabled: true,
    environment: {
      REMEMBRANCE_PLUGIN_HOST: "opencode",
    },
  };
}

function hasOwn(value, name) {
  return (
    value !== null && typeof value === "object" && Object.hasOwn(value, name)
  );
}

function hasOurServer({ mcp }) {
  return hasOwn(mcp, "remembrance") || hasOwn(mcp?.servers, "remembrance");
}

// True for exactly the server entry that setup writes, at any plain x.y.z
// version. Every other version text is the user's choice.
function hasOnlySetupServer({ mcp }) {
  const spec = mcp.remembrance?.command?.[2];
  const prefix = `${MCP_SERVER_PACKAGE}@`;
  return (
    !hasOwn(mcp.servers, "remembrance") &&
    typeof spec === "string" &&
    spec.startsWith(prefix) &&
    /^\d+\.\d+\.\d+$/.test(spec.slice(prefix.length)) &&
    isDeepStrictEqual(mcp.remembrance, serverEntry(spec))
  );
}

async function readIfExists(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    return undefined;
  }
}

// OpenCode reads opencode.json and then opencode.jsonc in its global folder. A
// plugin list in the second file replaces the first one, so an edit must land
// in the file that decides. A path that the user chose is used as it is.
async function chooseOpenCodeConfigPath(env = process.env) {
  const jsonPath = defaultOpenCodeConfigPath(env);
  if (env.OPENCODE_CONFIG?.trim() || env.OPENCODE_CONFIG_DIR?.trim()) {
    return jsonPath;
  }
  const jsoncPath = `${jsonPath}c`;
  const jsoncSource = await readIfExists(jsoncPath);
  if (jsoncSource === undefined) return jsonPath;
  const jsonSource = await readIfExists(jsonPath);
  if (jsonSource === undefined) return jsoncPath;

  const jsonc = parseConfig(jsoncSource, `OpenCode config ${jsoncPath}`);
  if (!hasOwn(jsonc, "plugin") && !hasOurServer(jsonc)) return jsonPath;
  const json = parseConfig(jsonSource, `OpenCode config ${jsonPath}`);
  if (
    (!hasOurServer(json) || hasOnlySetupServer(json)) &&
    (hasOwn(jsonc, "plugin") || !hasOwn(json, "plugin"))
  ) {
    return jsoncPath;
  }
  throw new Error(
    `Both opencode.json and opencode.jsonc in ${dirname(jsonPath)} hold plugin or Remembrance settings, and OpenCode prefers opencode.jsonc. No changes were written. Keep these settings in one of the two files, then run setup again.`,
  );
}

export function updateOpenCodeConfigText(source, version) {
  const initial = source.trim() ? source : "{}\n";
  const parsed = parseConfig(initial);

  // A repeated name would make an edit land on another property than the one
  // OpenCode reads, so stop before any edit.
  const tree = parseTree(initial, [], TREE_OPTIONS);
  for (const [path, names] of SETUP_KEYS) {
    const node = findNodeAtLocation(tree, path);
    if (node?.type !== "object") continue;
    for (const name of names) {
      const count = node.children.filter(
        (property) => property.children[0].value === name,
      ).length;
      if (count > 1) {
        throw new Error(
          `OpenCode config repeats the key "${[...path, name].join(".")}"; no changes were written.`,
        );
      }
    }
  }
  // A remote server here (such as a hosted connection) or a second server of
  // the same name is the user's choice: stop before any edit.
  const { remembrance: ours, servers } = parsed.mcp ?? {};
  if (
    ours &&
    typeof ours === "object" &&
    !Array.isArray(ours) &&
    ours.type === "remote"
  ) {
    throw new Error(
      'OpenCode config already has a remote MCP server at "mcp.remembrance", such as a hosted Remembrance connection; no changes were written. Keep it, or remove that entry and run setup again to use the local server.',
    );
  }
  if (
    servers &&
    typeof servers === "object" &&
    !Array.isArray(servers) &&
    Object.hasOwn(servers, "remembrance")
  ) {
    throw new Error(
      'OpenCode config already defines "mcp.servers.remembrance"; no changes were written. Keep it, or remove that entry and run setup again to use the local server.',
    );
  }
  if (parsed.plugin !== undefined && !Array.isArray(parsed.plugin)) {
    throw new Error(
      'OpenCode config "plugin" is not a list; no changes were written.',
    );
  }
  const plugins = parsed.plugin ?? [];
  const mine = plugins.filter(isOurPlugin);
  const withOptions = mine.filter(
    (entry) => Array.isArray(entry) && entry.length > 1,
  );
  if (withOptions.length > 1) {
    throw new Error(
      "OpenCode config has more than one Remembrance plugin entry with options (keep one); no changes were written.",
    );
  }

  const pluginSpec = `${OPENCODE_PLUGIN_PACKAGE}@${version}`;
  const serverSpec = `${MCP_SERVER_PACKAGE}@${version}`;
  const formattingOptions = {
    insertSpaces: true,
    tabSize: 2,
    eol: initial.includes("\r\n") ? "\r\n" : "\n",
  };
  let next = initial;
  const edit = (path, value) => {
    next = applyEdits(next, modify(next, path, value, { formattingOptions }));
  };
  // Other entries keep their source text: only our entry's name is edited.
  if (parsed.plugin === undefined) {
    edit(["plugin"], [pluginSpec]);
  } else if (mine.length === 0) {
    edit(["plugin", -1], pluginSpec);
  } else {
    const kept = withOptions[0] ?? mine[0];
    const keptIndex = plugins.indexOf(kept);
    const keptName = Array.isArray(kept) ? kept[0] : kept;
    if (mine.length === 1) {
      if (keptName !== pluginSpec) {
        edit(
          Array.isArray(kept)
            ? ["plugin", keptIndex, 0]
            : ["plugin", keptIndex],
          pluginSpec,
        );
      }
    } else {
      // Removing list elements with modify() can corrupt a one-line list, so
      // rebuild the list from the source text of the kept elements.
      const list = findNodeAtLocation(parseTree(next, [], TREE_OPTIONS), [
        "plugin",
      ]);
      const parts = [];
      list.children.forEach((child, index) => {
        if (index === keptIndex) {
          const name = Array.isArray(kept) ? child.children[0] : child;
          parts.push(
            next.slice(child.offset, name.offset) +
              JSON.stringify(pluginSpec) +
              next.slice(
                name.offset + name.length,
                child.offset + child.length,
              ),
          );
        } else if (!isOurPlugin(plugins[index])) {
          parts.push(next.slice(child.offset, child.offset + child.length));
        }
      });
      next =
        next.slice(0, list.offset) +
        `[${parts.join(", ")}]` +
        next.slice(list.offset + list.length);
    }
  }
  // Keep the user's own command and environment, such as an absolute npx
  // and a PATH; write the whole entry only when its shape is not ours.
  const remembrance = parsed.mcp?.remembrance;
  const environment = remembrance?.environment;
  const serverAt = Array.isArray(remembrance?.command)
    ? remembrance.command.flatMap((element, index) =>
        typeof element === "string" &&
        isPackageSpec(element, MCP_SERVER_PACKAGE)
          ? [index]
          : [],
      )
    : [];
  if (
    remembrance?.type === "local" &&
    serverAt.length === 1 &&
    (environment === undefined ||
      (environment !== null &&
        typeof environment === "object" &&
        !Array.isArray(environment)))
  ) {
    if (remembrance.command[serverAt[0]] !== serverSpec) {
      edit(["mcp", "remembrance", "command", serverAt[0]], serverSpec);
    }
    if (remembrance.enabled !== true) {
      edit(["mcp", "remembrance", "enabled"], true);
    }
    if (environment?.REMEMBRANCE_PLUGIN_HOST !== "opencode") {
      edit(
        ["mcp", "remembrance", "environment", "REMEMBRANCE_PLUGIN_HOST"],
        "opencode",
      );
    }
  } else {
    edit(["mcp", "remembrance"], serverEntry(serverSpec));
  }
  return next.endsWith(formattingOptions.eol)
    ? next
    : `${next}${formattingOptions.eol}`;
}

export async function configureOpenCode({
  configPath: chosenPath,
  dryRun = false,
  packageVersion,
} = {}) {
  const configPath = chosenPath ?? (await chooseOpenCodeConfigPath());
  const version = packageVersion ?? (await readPackageVersion());
  let source = "";
  let existingMode = 0o600;
  try {
    source = await readFile(configPath, "utf8");
    existingMode = (await stat(configPath)).mode & 0o777;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const updated = updateOpenCodeConfigText(source, version);
  if (dryRun) {
    return { configPath, updated, version, written: false };
  }

  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${configPath}.remembrance-${process.pid}.tmp`;
  await writeFile(temporaryPath, updated, { mode: existingMode });
  await chmod(temporaryPath, existingMode);
  await rename(temporaryPath, configPath);
  return { configPath, updated, version, written: true };
}

async function readPackageVersion() {
  const parsed = JSON.parse(
    await readFile(resolve(packageRoot, "package.json"), "utf8"),
  );
  if (typeof parsed.version !== "string" || !parsed.version.trim()) {
    throw new Error("The installed opencode plugin has no package version.");
  }
  return parsed.version.trim();
}

export function parseArguments(argv) {
  let configPath;
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "setup") continue;
    if (argument === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (argument === "--config") {
      const value = argv[index + 1];
      if (!value) throw new Error("--config requires a path.");
      configPath = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  return { configPath, dryRun };
}

function commandOnPath(name, env) {
  const extensions =
    process.platform === "win32"
      ? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";")
      : [""];
  return (env.PATH || "").split(delimiter).some(
    (directory) =>
      directory &&
      extensions.some((extension) => {
        try {
          accessSync(join(directory, name + extension), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
  );
}

export async function runSetupCli(
  argv,
  io = {
    log: (message) => console.log(message),
    write: (message) => process.stdout.write(message),
    error: (message) => console.error(message),
  },
  env = process.env,
) {
  try {
    const result = await configureOpenCode(parseArguments(argv));
    if (result.written) {
      // The config is still written: opencode may be installed later.
      const missing = commandOnPath("opencode", env)
        ? ""
        : "\nopencode was not found on PATH. Install it from https://opencode.ai before restarting.";
      io.log(
        `Configured Remembrance plugin and MCP in ${result.configPath}. Restart opencode, then run the connection doctor (run_connection_doctor).${missing}`,
      );
    } else {
      io.write(result.updated);
    }
    return 0;
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

function isInvokedDirectly(argvPath) {
  if (!argvPath) return false;
  try {
    return (
      realpathSync(resolve(argvPath)) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return resolve(argvPath) === fileURLToPath(import.meta.url);
  }
}

const invokedDirectly = isInvokedDirectly(process.argv[1]);

/* v8 ignore start -- exercised by the install smoke as a real subprocess */
if (invokedDirectly) {
  runSetupCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
/* v8 ignore stop */
