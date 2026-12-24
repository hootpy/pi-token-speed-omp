import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type {
  PartialConfig,
  ProviderOverride,
  SettingsProvider,
} from "../config/types";
import type { TokenSpeedEngine } from "../core/engine";
import type { SettingsItem } from "../settings/base";
import {
  DISPLAY_COLOR_SETTINGS_ITEMS,
  SETTINGS_ITEMS,
  TIER_SETTINGS_ITEMS,
} from "../settings/defaults";
import type { Renderer } from "../ui/renderer";

const LEAF_ITEMS = { ...TIER_SETTINGS_ITEMS, ...DISPLAY_COLOR_SETTINGS_ITEMS };
const GROUPS: Record<string, true | undefined> = {
  thresholds: true,
  colors: true,
  displayColors: true,
};

export class CommandManager {
  constructor(
    private readonly renderer: Renderer,
    private readonly engine: TokenSpeedEngine,
    private readonly settings: SettingsProvider,
  ) {}

  getArgumentCompletions(prefix: string) {
    const items = [
      {
        value: "overrides",
        label: "overrides",
        description: "Manage per-provider overrides",
      },
    ];
    const matches = items.filter((item) => item.value.startsWith(prefix));
    return matches.length ? matches : null;
  }

  async runTps(args: string, ctx: ExtensionCommandContext): Promise<void> {
    if (!ctx.hasUI) {
      ctx.ui.notify("/tps settings require an interactive session.", "warning");
      return;
    }
    if (args.trim() === "") return this.editMenu(ctx);
    if (args.trim() === "overrides") return this.editProviders(ctx);
    ctx.ui.notify(
      `Unknown argument "${args}" — usage: /tps [overrides]`,
      "warning",
    );
  }

  private refresh(ctx: ExtensionCommandContext): void {
    this.engine.initialize();
    this.engine.applyProvider(ctx.model?.provider);
    this.renderer.resetThrottle();
    this.renderer.update(ctx);
  }

  private async persist(
    ctx: ExtensionCommandContext,
    write: () => Promise<void>,
  ): Promise<void> {
    try {
      await write();
    } catch (error) {
      ctx.ui.notify(
        `[pi-token-speed] Could not save settings: ${String(error)}`,
        "error",
      );
      return;
    }
    this.refresh(ctx);
  }

  private async editMenu(
    ctx: ExtensionCommandContext,
    provider?: string,
    group?: string,
  ): Promise<void> {
    const entries = group
      ? Object.entries(LEAF_ITEMS).filter(([id]) => id.startsWith(`${group}.`))
      : Object.entries(SETTINGS_ITEMS);
    const title = `Token speed${provider === undefined ? "" : ` · ${provider}`}${group ? ` · ${group}` : ""}`;
    for (;;) {
      const config = this.settings.resolveConfig(provider);
      const block =
        provider === undefined
          ? undefined
          : this.settings.getConfig().providerOverrides[provider];
      const labels = entries.map(([id, item]) => {
        const [key, child] = id.split(".");
        const value = GROUPS[id]
          ? Object.values(
              config[id as "thresholds" | "colors" | "displayColors"],
            ).join(" | ")
          : (item.format(config) ?? "");
        const own = block?.[key as keyof ProviderOverride];
        const inherited =
          provider !== undefined &&
          (child ? !own || !Object.hasOwn(own, child) : own === undefined);
        return `${item.label}: ${value}${inherited ? " (base)" : ""}`;
      });
      const reset = group ? "Reset group" : "Reset all";
      const selected = await ctx.ui.select(title, [...labels, reset, "Back"]);
      if (selected === undefined || selected === "Back") return;
      if (selected === reset) {
        if (
          await ctx.ui.confirm(
            reset,
            provider === undefined
              ? "Restore defaults?"
              : "Inherit base settings?",
          )
        ) {
          await this.reset(
            ctx,
            group ? [group] : Object.keys(SETTINGS_ITEMS),
            provider,
          );
        }
        continue;
      }
      const entry = entries[labels.indexOf(selected)];
      if (!entry) continue;
      const [id, item] = entry;
      if (GROUPS[id]) await this.editMenu(ctx, provider, id);
      else await this.editItem(ctx, id, item, provider);
    }
  }

  private async editItem(
    ctx: ExtensionCommandContext,
    id: string,
    item: SettingsItem,
    provider?: string,
  ): Promise<void> {
    const resetLabel =
      provider === undefined ? "Reset to default" : "Inherit base value";
    const action = await ctx.ui.select(item.label, [
      "Change value",
      resetLabel,
      "Back",
    ]);
    if (action === resetLabel) return this.reset(ctx, [id], provider);
    if (action !== "Change value") return;
    const current = this.settings.resolveConfig(provider);
    const value = item.values
      ? await ctx.ui.select(`${item.label} · ${item.description}`, item.values)
      : await ctx.ui.input(
          `${item.label} · ${item.description}`,
          item.format(current) ?? "",
        );
    if (value === undefined) return;
    const result = item.setConfig(current, value);
    if (!result.valid || !result.config) {
      ctx.ui.notify(result.errors?.join("\n") ?? "Invalid value.", "warning");
      return;
    }
    // Some scalar parsers only convert values; validate the parsed value too.
    const [key, child] = id.split(".");
    const patch = result.config as Record<string, unknown>;
    const parsed = child
      ? (patch[key] as Record<string, unknown>)[child]
      : patch[key];
    const validation = item.validate(parsed);
    if (!validation.valid) {
      ctx.ui.notify(
        validation.errors?.join("\n") ?? "Invalid value.",
        "warning",
      );
      return;
    }
    if (provider === undefined) {
      await this.persist(ctx, () =>
        this.settings.setConfig(result.config as PartialConfig),
      );
    } else {
      const overrides = this.settings.getConfig().providerOverrides;
      const block = { ...overrides[provider] };
      const next = child
        ? {
            ...block,
            [key]: {
              ...(block[key as keyof ProviderOverride] as object),
              [child]: parsed,
            },
          }
        : { ...block, [key]: parsed };
      await this.persist(ctx, () =>
        this.settings.setProviderOverrides({ ...overrides, [provider]: next }),
      );
    }
  }

  private async reset(
    ctx: ExtensionCommandContext,
    ids: string[],
    provider?: string,
  ): Promise<void> {
    if (provider === undefined)
      return this.persist(ctx, () => this.settings.resetKeys(ids));
    const overrides = this.settings.getConfig().providerOverrides;
    const block = { ...overrides[provider] };
    for (const id of ids) {
      const [key, child] = id.split(".");
      if (child) {
        const nested = {
          ...(block[key as keyof ProviderOverride] as object),
        } as Record<string, unknown>;
        delete nested[child];
        if (Object.keys(nested).length) Object.assign(block, { [key]: nested });
        else delete block[key as keyof ProviderOverride];
      } else delete block[key as keyof ProviderOverride];
    }
    await this.persist(ctx, () =>
      this.settings.setProviderOverrides({ ...overrides, [provider]: block }),
    );
  }

  private async editProviders(ctx: ExtensionCommandContext): Promise<void> {
    for (;;) {
      const overrides = this.settings.getConfig().providerOverrides;
      const providers = Object.keys(overrides);
      const labels = providers.map((id) => `Provider: ${id}`);
      const selected = await ctx.ui.select("Token speed · provider overrides", [
        ...labels,
        "Add provider",
        "Back",
      ]);
      if (selected === undefined || selected === "Back") return;
      if (selected === "Add provider") {
        const value = await ctx.ui.input("Provider id (e.g. anthropic)");
        if (value === undefined) continue;
        const id = value.trim();
        if (!id) {
          ctx.ui.notify("Provider id cannot be empty.", "warning");
          continue;
        }
        if (!Object.hasOwn(overrides, id)) {
          await this.persist(ctx, () =>
            this.settings.setProviderOverrides({ ...overrides, [id]: {} }),
          );
        }
        continue;
      }
      const id = providers[labels.indexOf(selected)];
      if (id === undefined) continue;
      const action = await ctx.ui.select(`Provider: ${id}`, [
        "Edit settings",
        "Reset overrides",
        "Delete provider",
        "Back",
      ]);
      if (action === "Edit settings") await this.editMenu(ctx, id);
      if (
        action === "Reset overrides" &&
        (await ctx.ui.confirm(
          "Reset overrides",
          `Inherit all base settings for ${id}?`,
        ))
      ) {
        await this.persist(ctx, () =>
          this.settings.setProviderOverrides({ ...overrides, [id]: {} }),
        );
      }
      if (
        action === "Delete provider" &&
        (await ctx.ui.confirm("Delete provider", `Delete overrides for ${id}?`))
      ) {
        const next = { ...overrides };
        delete next[id];
        await this.persist(ctx, () => this.settings.setProviderOverrides(next));
      }
    }
  }
}
