"use client";

import { invoke } from "@tauri-apps/api/core";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuCompass,
  LuPlus,
  LuRefreshCw,
  LuServer,
  LuTrash2,
} from "react-icons/lu";
import { AnimatedSwitch } from "@/components/ui/animated-switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  DiscoveredMcpInfo,
  ExternalMcpCatalogEntry,
  ExternalMcpServerInfo,
} from "@/lib/ai";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

function parseKeyValueLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

export function ExternalMcpPanel({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [servers, setServers] = useState<ExternalMcpServerInfo[]>([]);
  const [catalog, setCatalog] = useState<ExternalMcpCatalogEntry[]>([]);
  const [discovered, setDiscovered] = useState<DiscoveredMcpInfo[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [showCustomForm, setShowCustomForm] = useState(false);

  // Catalog prompt state when an entry requires env vars (e.g. GitHub token)
  const [configuringCatalog, setConfiguringCatalog] =
    useState<ExternalMcpCatalogEntry | null>(null);
  const [catalogEnvDraft, setCatalogEnvDraft] = useState<
    Record<string, string>
  >({});

  // Custom server form state
  const [customName, setCustomName] = useState("");
  const [customTransport, setCustomTransport] = useState<"http" | "stdio">(
    "http",
  );
  const [customUrl, setCustomUrl] = useState("");
  const [customHeadersRaw, setCustomHeadersRaw] = useState("");
  const [customCommand, setCustomCommand] = useState("npx");
  const [customArgsRaw, setCustomArgsRaw] = useState("");
  const [customEnvRaw, setCustomEnvRaw] = useState("");
  const [savingCustom, setSavingCustom] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [srvList, catList, discList] = await Promise.all([
        invoke<ExternalMcpServerInfo[]>("external_mcp_list"),
        invoke<ExternalMcpCatalogEntry[]>("external_mcp_catalog"),
        invoke<DiscoveredMcpInfo[]>("external_mcp_discover"),
      ]);
      setServers(srvList);
      setCatalog(catList);
      setDiscovered(discList);
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  }, [t]);

  useEffect(() => {
    if (isOpen) {
      void loadAll();
    }
  }, [isOpen, loadAll]);

  const setBusy = (id: string, on: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleRefreshDiscover = async () => {
    setDiscoverLoading(true);
    try {
      setDiscovered(await invoke<DiscoveredMcpInfo[]>("external_mcp_discover"));
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setDiscoverLoading(false);
    }
  };

  const handleImportDiscovered = async (item: DiscoveredMcpInfo) => {
    const busyKey = `disc:${item.sourceClient}:${item.name}`;
    setBusy(busyKey, true);
    try {
      const imported = await invoke<ExternalMcpServerInfo>(
        "external_mcp_import_discovered",
        {
          sourceClient: item.sourceClient,
          name: item.name,
        },
      );
      showSuccessToast(
        t("integrations.externalMcp.imported", { name: item.name }),
      );
      void invoke<ExternalMcpServerInfo>("external_mcp_test", {
        id: imported.id,
      }).finally(() => void loadAll());
      await loadAll();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusy(busyKey, false);
    }
  };

  const handleInstallCatalog = async (
    entry: ExternalMcpCatalogEntry,
    envValues?: Record<string, string>,
  ) => {
    if (entry.requiredEnv.length > 0 && !envValues) {
      const initial: Record<string, string> = {};
      for (const key of entry.requiredEnv) initial[key] = "";
      setCatalogEnvDraft(initial);
      setConfiguringCatalog(entry);
      return;
    }
    const busyKey = `cat:${entry.id}`;
    setBusy(busyKey, true);
    try {
      const saved = await invoke<ExternalMcpServerInfo>("external_mcp_save", {
        input: {
          name: entry.name,
          transport: entry.transport,
          command: entry.command,
          args: entry.args,
          env: envValues ?? null,
          url: entry.url,
          enabled: true,
        },
      });
      setConfiguringCatalog(null);
      showSuccessToast(
        t("integrations.externalMcp.installed", { name: entry.name }),
      );
      void invoke<ExternalMcpServerInfo>("external_mcp_test", {
        id: saved.id,
      }).finally(() => void loadAll());
      await loadAll();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusy(busyKey, false);
    }
  };

  const handleTest = async (srv: ExternalMcpServerInfo) => {
    setBusy(srv.id, true);
    try {
      const updated = await invoke<ExternalMcpServerInfo>("external_mcp_test", {
        id: srv.id,
      });
      await loadAll();
      if (updated.lastError) {
        showErrorToast(updated.lastError);
      } else {
        showSuccessToast(
          t("integrations.externalMcp.tested", {
            count: updated.cachedTools.length,
          }),
        );
      }
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusy(srv.id, false);
    }
  };

  const handleToggleEnabled = async (
    srv: ExternalMcpServerInfo,
    enabled: boolean,
  ) => {
    setBusy(srv.id, true);
    try {
      await invoke<ExternalMcpServerInfo>("external_mcp_set_enabled", {
        id: srv.id,
        enabled,
      });
      await loadAll();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusy(srv.id, false);
    }
  };

  const handleDelete = async (srv: ExternalMcpServerInfo) => {
    setBusy(srv.id, true);
    try {
      await invoke("external_mcp_delete", { id: srv.id });
      await loadAll();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusy(srv.id, false);
    }
  };

  const handleSaveCustom = async () => {
    if (!customName.trim()) {
      showErrorToast(t("integrations.externalMcp.nameRequired"));
      return;
    }
    setSavingCustom(true);
    try {
      const saved = await invoke<ExternalMcpServerInfo>("external_mcp_save", {
        input: {
          name: customName.trim(),
          transport: customTransport,
          command: customTransport === "stdio" ? customCommand.trim() : null,
          args:
            customTransport === "stdio"
              ? customArgsRaw
                  .split(/\s+/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              : null,
          env:
            customTransport === "stdio"
              ? parseKeyValueLines(customEnvRaw)
              : null,
          url: customTransport === "http" ? customUrl.trim() : null,
          headers:
            customTransport === "http"
              ? parseKeyValueLines(customHeadersRaw)
              : null,
          enabled: true,
        },
      });
      setCustomName("");
      setCustomUrl("");
      setCustomArgsRaw("");
      setCustomEnvRaw("");
      setCustomHeadersRaw("");
      setShowCustomForm(false);
      showSuccessToast(
        t("integrations.externalMcp.installed", { name: saved.name }),
      );
      void invoke<ExternalMcpServerInfo>("external_mcp_test", {
        id: saved.id,
      }).finally(() => void loadAll());
      await loadAll();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setSavingCustom(false);
    }
  };

  return (
    <div className="mt-2 space-y-4 border-t pt-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-medium">
            {t("integrations.externalMcp.title")}
          </h4>
          <p className="text-xs text-muted-foreground">
            {t("integrations.externalMcp.description")}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setShowCustomForm((v) => !v)}
        >
          <LuPlus className="size-3.5" />
          {t("integrations.externalMcp.addCustom")}
        </Button>
      </div>

      {showCustomForm && (
        <div className="space-y-3 rounded-lg border bg-card p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">
                {t("integrations.externalMcp.serverName")}
              </Label>
              <Input
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Context7 / My MCP"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">
                {t("integrations.externalMcp.transport")}
              </Label>
              <Select
                value={customTransport}
                onValueChange={(v) => setCustomTransport(v as "http" | "stdio")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="http">HTTP / Streamable</SelectItem>
                  <SelectItem value="stdio">Stdio (npx / uvx)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {customTransport === "http" ? (
            <>
              <div className="space-y-1">
                <Label className="text-xs">
                  {t("integrations.externalMcp.url")}
                </Label>
                <Input
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="https://mcp.context7.com/mcp"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">
                  {t("integrations.externalMcp.headersOptional")}
                </Label>
                <textarea
                  value={customHeadersRaw}
                  onChange={(e) => setCustomHeadersRaw(e.target.value)}
                  rows={2}
                  placeholder="Authorization=Bearer ..."
                  className="w-full rounded-md border bg-background px-3 py-1.5 font-mono text-xs"
                />
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("integrations.externalMcp.command")}
                  </Label>
                  <Input
                    value={customCommand}
                    onChange={(e) => setCustomCommand(e.target.value)}
                    placeholder="npx"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">
                    {t("integrations.externalMcp.args")}
                  </Label>
                  <Input
                    value={customArgsRaw}
                    onChange={(e) => setCustomArgsRaw(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-memory"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">
                  {t("integrations.externalMcp.envOptional")}
                </Label>
                <textarea
                  value={customEnvRaw}
                  onChange={(e) => setCustomEnvRaw(e.target.value)}
                  rows={2}
                  placeholder="API_KEY=..."
                  className="w-full rounded-md border bg-background px-3 py-1.5 font-mono text-xs"
                />
              </div>
            </>
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowCustomForm(false)}
            >
              {t("common.buttons.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={savingCustom}
              onClick={() => void handleSaveCustom()}
            >
              {savingCustom && <Loader2 className="size-3.5 animate-spin" />}
              {t("common.buttons.save")}
            </Button>
          </div>
        </div>
      )}

      {servers.length > 0 && (
        <div className="space-y-2">
          <Label className="text-[10px] tracking-wide text-muted-foreground uppercase">
            {t("integrations.externalMcp.configuredLabel")}
          </Label>
          <div className="space-y-2">
            {servers.map((srv) => {
              const busy = busyIds.has(srv.id);
              return (
                <div
                  key={srv.id}
                  className="flex flex-col gap-1.5 rounded-md border bg-card px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <LuServer className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium">
                          {srv.name}
                        </span>
                        <Badge variant="secondary" className="text-[10px]">
                          {srv.transport}
                        </Badge>
                        <Badge variant="outline" className="text-[10px]">
                          {t("integrations.externalMcp.toolsCount", {
                            count: srv.cachedTools.length,
                          })}
                        </Badge>
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {srv.transport === "http"
                          ? srv.url
                          : `${srv.command ?? ""} ${srv.args.join(" ")}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <AnimatedSwitch
                        checked={srv.enabled}
                        disabled={busy}
                        onCheckedChange={(v) =>
                          void handleToggleEnabled(srv, v)
                        }
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        disabled={busy}
                        onClick={() => void handleTest(srv)}
                        title={t("integrations.externalMcp.testTools")}
                        aria-label={t("integrations.externalMcp.testTools")}
                      >
                        <LuRefreshCw
                          className={cn("size-3.5", busy && "animate-spin")}
                        />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-8 text-muted-foreground hover:text-destructive"
                        disabled={busy}
                        onClick={() => void handleDelete(srv)}
                        aria-label={t("common.buttons.delete")}
                      >
                        <LuTrash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                  {srv.lastError && (
                    <p className="text-xs text-destructive">{srv.lastError}</p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-[10px] tracking-wide text-muted-foreground uppercase">
            {t("integrations.externalMcp.discoveredLabel")}
          </Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            disabled={discoverLoading}
            onClick={() => void handleRefreshDiscover()}
          >
            <LuCompass
              className={cn("size-3.5", discoverLoading && "animate-spin")}
            />
            {t("integrations.externalMcp.scanInstalled")}
          </Button>
        </div>
        {discovered.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("integrations.externalMcp.noneDiscovered")}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-2">
            {discovered.map((item) => {
              const busyKey = `disc:${item.sourceClient}:${item.name}`;
              return (
                <div
                  key={`${item.sourceClient}:${item.name}`}
                  className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium">{item.name}</p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {item.sourceClient} · {item.transport}
                    </p>
                  </div>
                  {item.alreadyImported ? (
                    <Badge variant="secondary" className="text-[10px]">
                      <LuCheck className="mr-1 size-3" />
                      {t("integrations.externalMcp.importedBadge")}
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyIds.has(busyKey)}
                      onClick={() => void handleImportDiscovered(item)}
                    >
                      {t("integrations.externalMcp.import")}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {configuringCatalog && (
        <div className="space-y-2 rounded-lg border bg-card p-3">
          <p className="text-xs font-medium">
            {t("integrations.externalMcp.configureEnvTitle", {
              name: configuringCatalog.name,
            })}
          </p>
          {configuringCatalog.requiredEnv.map((envKey) => (
            <div key={envKey} className="space-y-1">
              <Label className="font-mono text-xs">{envKey}</Label>
              <Input
                type="password"
                value={catalogEnvDraft[envKey] ?? ""}
                onChange={(e) =>
                  setCatalogEnvDraft((prev) => ({
                    ...prev,
                    [envKey]: e.target.value,
                  }))
                }
                placeholder={envKey}
              />
            </div>
          ))}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setConfiguringCatalog(null)}
            >
              {t("common.buttons.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() =>
                void handleInstallCatalog(configuringCatalog, catalogEnvDraft)
              }
            >
              {t("integrations.mcp.add")}
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label className="text-[10px] tracking-wide text-muted-foreground uppercase">
          {t("integrations.externalMcp.directoryLabel")}
        </Label>
        <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-2">
          {catalog.map((entry) => {
            const installed = servers.some(
              (s) => s.name.toLowerCase() === entry.name.toLowerCase(),
            );
            const busyKey = `cat:${entry.id}`;
            return (
              <div
                key={entry.id}
                className="flex items-start justify-between gap-2 rounded-md border bg-card px-3 py-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium">
                      {entry.name}
                    </span>
                    <Badge variant="secondary" className="text-[10px]">
                      {entry.transport}
                    </Badge>
                  </div>
                  <p className="line-clamp-2 text-[11px] text-muted-foreground">
                    {entry.description}
                  </p>
                </div>
                {installed ? (
                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                    <LuCheck className="mr-1 size-3" />
                    {t("integrations.externalMcp.installedBadge")}
                  </Badge>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={busyIds.has(busyKey)}
                    onClick={() => void handleInstallCatalog(entry)}
                  >
                    {t("integrations.mcp.add")}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
