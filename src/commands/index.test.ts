import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { SettingsProvider } from "../config/types";
import { TokenSpeedEngine } from "../core/engine";
import { EventManager } from "../core/events";
import { SETTINGS_ITEMS } from "../settings/defaults";
import { Renderer } from "../ui/renderer";
import { CommandManager } from "./index";

let directory = "";
mock.module("@oh-my-pi/pi-coding-agent", () => ({
  getAgentDir: () => directory,
}));
// OMP supplies this virtual module; import settings only after installing its test replacement.
const { createSettings } = await import("../config/settings");
let settings: SettingsProvider;
let engine: TokenSpeedEngine;
let renderer: Renderer;
let commands: CommandManager;

type Choice = string | ((options: string[]) => string) | undefined;
function prefix(value: string): (options: string[]) => string {
  return (options) => {
    const result = options.find((option) => option.startsWith(value));
    expect(result).toBeDefined();
    return result!;
  };
}
function setting(id: string) {
  return prefix(`${SETTINGS_ITEMS[id].label}:`);
}
function ui(
  choices: Choice[] = [],
  inputs: (string | undefined)[] = [],
  confirmations: boolean[] = [],
) {
  const notices: { message: string; kind: string }[] = [];
  const statuses: string[] = [];
  return {
    notices,
    statuses,
    context: {
      hasUI: true,
      model: { provider: "anthropic" },
      ui: {
        theme: { fg: (_color: string, text: string) => text },
        setStatus: (_key: string, text: string) => statuses.push(text),
        notify: (message: string, kind: string) =>
          notices.push({ message, kind }),
        select: async (_title: string, options: string[]) => {
          const choice = choices.shift();
          const value = typeof choice === "function" ? choice(options) : choice;
          if (value !== undefined) expect(options).toContain(value);
          return value;
        },
        input: async () => inputs.shift(),
        confirm: async () => confirmations.shift() ?? false,
      },
    } as unknown as ExtensionCommandContext,
  };
}
async function stored() {
  return JSON.parse(await readFile(join(directory, "settings.json"), "utf8"));
}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pi-token-speed-omp-"));
  await writeFile(
    join(directory, "settings.json"),
    JSON.stringify({ unrelated: "preserved" }),
  );
  settings = createSettings();
  await settings.initialize();
  engine = new TokenSpeedEngine(settings);
  renderer = new Renderer(engine, settings);
  commands = new CommandManager(renderer, engine, settings);
});
afterEach(async () => {
  engine.stop();
  await rm(directory, { recursive: true, force: true });
});

describe("OMP-native settings dialogs", () => {
  test("cancelling menus and inputs does not write settings", async () => {
    const screen = ui([setting("icon"), "Change value"], [undefined]);
    await commands.runTps("", screen.context);
    expect(await stored()).toEqual({ unrelated: "preserved" });
  });

  test("saves scalar settings, preserves unrelated data, and refreshes TPS", async () => {
    const screen = ui([
      setting("display"),
      "Change value",
      SETTINGS_ITEMS.display.values![1],
    ]);
    await commands.runTps("", screen.context);
    expect(settings.getConfig().display).toBe("ttft");
    expect(await stored()).toMatchObject({
      unrelated: "preserved",
      tokenSpeed: { display: "ttft" },
    });
    expect(screen.statuses.at(-1)).toContain("TTFT:");
  });

  test("rejects malformed colors and unordered thresholds", async () => {
    const screen = ui(
      [
        setting("colors"),
        prefix("Slow:"),
        "Change value",
        "Back",
        setting("thresholds"),
        prefix("Slow:"),
        "Change value",
        "Back",
      ],
      ["not-a-color", "999"],
    );
    await commands.runTps("", screen.context);
    expect(
      screen.notices.filter((notice) => notice.kind === "warning"),
    ).toHaveLength(2);
    expect(await stored()).toEqual({ unrelated: "preserved" });
  });

  test("base resets remove persisted keys rather than pinning defaults", async () => {
    await settings.setConfig({ icon: "🔥" });
    const screen = ui([setting("icon"), "Reset to default"]);
    await commands.runTps("", screen.context);
    expect(settings.getConfig().icon).toBe(settings.getDefaultConfig().icon);
    expect(await stored()).toEqual({ unrelated: "preserved" });
  });

  test("provider tier edits remain partial and preserve sibling overrides", async () => {
    await settings.setProviderOverrides({
      anthropic: { colors: { fast: "#112233" } },
    });
    const screen = ui(
      [
        "Provider: anthropic",
        "Edit settings",
        setting("colors"),
        prefix("Slow:"),
        "Change value",
        "Back",
        "Back",
      ],
      ["#ABCDEF"],
    );
    await commands.runTps("overrides", screen.context);
    expect(settings.getConfig().providerOverrides.anthropic).toEqual({
      colors: { fast: "#112233", slow: "#abcdef" },
    });
    expect(settings.getConfig().colors.slow).toBe(
      settings.getDefaultConfig().colors.slow,
    );
    expect(settings.resolveConfig("anthropic").colors.medium).toBe(
      settings.getConfig().colors.medium,
    );
  });

  test("provider leaf reset removes only that override; group reset removes remaining overrides", async () => {
    await settings.setProviderOverrides({
      anthropic: {
        icon: "🔥",
        colors: { fast: "#112233", slow: "#223344" },
      },
    });
    const screen = ui([
      "Provider: anthropic",
      "Edit settings",
      setting("colors"),
      prefix("Slow:"),
      "Inherit base value",
      "Back",
      "Back",
    ]);
    await commands.runTps("overrides", screen.context);
    expect(settings.getConfig().providerOverrides.anthropic).toEqual({
      icon: "🔥",
      colors: { fast: "#112233" },
    });
    const reset = ui(
      [
        "Provider: anthropic",
        "Edit settings",
        setting("colors"),
        "Reset group",
        "Back",
        "Back",
      ],
      [],
      [true],
    );
    await commands.runTps("overrides", reset.context);
    expect(settings.getConfig().providerOverrides.anthropic).toEqual({
      icon: "🔥",
    });
    await settings.initialize();
    expect(settings.getConfig().providerOverrides.anthropic).toEqual({
      icon: "🔥",
    });
  });

  test("adds trimmed providers, rejects empty ids, and does not overwrite duplicates", async () => {
    await settings.setProviderOverrides({ anthropic: { icon: "🔥" } });
    const screen = ui(
      ["Add provider", "Add provider", "Add provider"],
      ["   ", " anthropic ", " openai "],
    );
    await commands.runTps("overrides", screen.context);
    expect(settings.getConfig().providerOverrides).toEqual({
      anthropic: { icon: "🔥" },
      openai: {},
    });
    expect(screen.notices[0].message).toContain("cannot be empty");
  });

  test("requires confirmation before deleting; confirmed deletion survives reload", async () => {
    await settings.setProviderOverrides({
      anthropic: { icon: "🔥" },
      openai: {},
    });
    const screen = ui(
      [
        "Provider: anthropic",
        "Delete provider",
        "Provider: openai",
        "Delete provider",
      ],
      [],
      [false, true],
    );
    await commands.runTps("overrides", screen.context);
    await settings.initialize();
    expect(settings.getConfig().providerOverrides).toEqual({
      anthropic: { icon: "🔥" },
    });
  });

  test("headless commands explain that settings require an interactive session", async () => {
    const screen = ui();
    screen.context.hasUI = false;
    await commands.runTps("", screen.context);
    expect(screen.notices[0].message).toContain("interactive session");
    expect(await stored()).toEqual({ unrelated: "preserved" });
  });

  test("storage failures remain visible and leave the cached value unchanged", async () => {
    const original = settings.getConfig().display;
    await rm(join(directory, "settings.json"));
    await rm(directory, { recursive: true });
    const screen = ui([
      setting("display"),
      "Change value",
      SETTINGS_ITEMS.display.values![1],
    ]);
    await commands.runTps("", screen.context);
    expect(screen.notices[0].kind).toBe("error");
    expect(screen.notices[0].message).toContain("Could not save");
    expect(settings.getConfig().display).toBe(original);
  });

  test("stream lifecycle renders initial and final token speeds", async () => {
    const screen = ui();
    const events = new EventManager(engine, renderer, settings);
    await events.handleSessionStart(screen.context);
    expect(screen.statuses.at(-1)).toContain("TPS: --");
    events.handleMessageStart({ message: { role: "user" } });
    events.handleAgentEnd({ messages: [] } as never, screen.context);
    expect(screen.statuses.at(-1)).toContain("0.0 tok/s");
    events.handleSessionShutdown();
  });
});
