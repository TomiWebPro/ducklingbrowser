"use client";

import { invoke } from "@tauri-apps/api/core";
import { Eye, EyeOff, Loader2, SendHorizontal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuBot,
  LuCheck,
  LuChevronDown,
  LuKey,
  LuPencil,
  LuPlus,
  LuRefreshCw,
  LuShieldAlert,
  LuSquare,
  LuTrash2,
  LuX,
} from "react-icons/lu";
import { ChangeCard, type ChangeCardData } from "@/components/change-card";
import {
  AnimatedTabs,
  AnimatedTabsContent,
  AnimatedTabsList,
  AnimatedTabsTrigger,
} from "@/components/ui/animated-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FadingScrollArea } from "@/components/ui/fading-scroll-area";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type AgentPermissionsStatus,
  AI_PROVIDERS,
  type AiKeyInfo,
  type AiTab,
  CATALOG_KEY_OPTIONAL,
  type ProbeResult,
  providerLabel,
  providerMeta,
  useAiKeys,
  useCliAgents,
  validateEndpoint,
} from "@/lib/ai";
import { translateBackendError } from "@/lib/backend-errors";
import { showErrorToast, showSuccessToast } from "@/lib/toast-utils";
import { cn } from "@/lib/utils";

interface AiDialogProps {
  isOpen: boolean;
  onClose: () => void;
  subPage?: boolean;
  /** Which tab to display first when the dialog mounts; defaults to "chat". */
  initialTab?: AiTab;
}

interface AgentChatResult {
  reply: string;
  cards: ChangeCardData[];
  usage?: { total_tokens: number } | null;
  steps_used?: number;
  stepsUsed?: number;
  run_id?: string;
  runId?: string;
}

interface ChatMessageView {
  role: "user" | "assistant";
  content: string;
}

interface AgentSessionInfo {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

interface AgentSessionDetail {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  keyId?: string | null;
  model?: string | null;
  useAgent?: string | null;
  profileId?: string | null;
  autoApprove: boolean;
  messages: { role: string; content: string; createdAt: string }[];
}

function resultRunId(result: AgentChatResult): string {
  return result.runId ?? result.run_id ?? "";
}

function SessionChatPanel({
  sessionId,
  keys,
  onNeedKeys,
}: {
  sessionId: string;
  keys: AiKeyInfo[];
  onNeedKeys: () => void;
}) {
  const { t } = useTranslation();
  const agents = useCliAgents(true);
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [chatModels, setChatModels] = useState<string[]>([]);
  const [chatModelsLoading, setChatModelsLoading] = useState(false);
  const [chatModelFilter, setChatModelFilter] = useState("");
  const [useAgent, setUseAgent] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [cards, setCards] = useState<ChangeCardData[]>([]);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState<string>("");
  const [fullAuto, setFullAuto] = useState(false);
  const [permissions, setPermissions] = useState<AgentPermissionsStatus | null>(
    null,
  );
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [busyCards, setBusyCards] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Load current permission status (including CLI --unlock-all-permissions flag).
  useEffect(() => {
    invoke<AgentPermissionsStatus>("agent_permissions_status")
      .then(setPermissions)
      .catch(() => {});
  }, []);

  // Load the persisted history + per-tab config so the user can leave this
  // tab and come back later without losing the conversation.
  useEffect(() => {
    let cancelled = false;
    invoke<AgentSessionDetail>("agent_session_get", { id: sessionId })
      .then((session) => {
        if (cancelled) return;
        setMessages(
          session.messages.map((m) => ({
            role: m.role === "user" ? "user" : "assistant",
            content: m.content,
          })),
        );
        if (session.keyId) setSelectedKey(session.keyId);
        if (session.model) setSelectedModel(session.model);
        if (session.useAgent) setUseAgent(session.useAgent);
        if (session.profileId) setSelectedProfileId(session.profileId);
        setFullAuto(session.autoApprove);
      })
      .catch(() => {
        // Session deleted elsewhere — panel keeps working ephemerally.
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const persistConfig = useCallback(
    (patch: {
      keyId?: string | null;
      model?: string | null;
      useAgent?: string | null;
      profileId?: string | null;
      autoApprove?: boolean;
    }) => {
      invoke("agent_session_set_config", {
        id: sessionId,
        keyId: patch.keyId,
        model: patch.model,
        useAgent: patch.useAgent,
        profileId: patch.profileId,
        autoApprove: patch.autoApprove,
      }).catch(() => {});
    },
    [sessionId],
  );

  useEffect(() => {
    if (keys.length > 0 && !keys.some((k) => k.id === selectedKey)) {
      setSelectedKey(keys[0].id);
    }
  }, [keys, selectedKey]);

  const activeKeyRecord = keys.find((k) => k.id === selectedKey);

  const loadChatModels = useCallback(async (keyRec: AiKeyInfo | undefined) => {
    if (!keyRec) {
      setChatModels([]);
      return;
    }
    const fallback = providerMeta(keyRec.provider)?.models ?? [];
    setChatModels(
      fallback.includes(keyRec.model) ? fallback : [keyRec.model, ...fallback],
    );
    setChatModelsLoading(true);
    try {
      const live = await invoke<string[]>("ai_keys_models", {
        provider: keyRec.provider,
        id: keyRec.id,
      });
      if (live.length > 0) {
        setChatModels(
          live.includes(keyRec.model) ? live : [keyRec.model, ...live],
        );
      }
    } catch {
      // Fall back to provider suggestions cleanly.
    } finally {
      setChatModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (useAgent || !activeKeyRecord) return;
    setSelectedModel((prev) => prev || activeKeyRecord.model);
    void loadChatModels(activeKeyRecord);
  }, [activeKeyRecord, useAgent, loadChatModels]);

  // Profiles drive the per-profile automation toggle + model/agent pair.
  const [fullProfiles, setFullProfiles] = useState<
    {
      id: string;
      name: string;
      agent_key_id?: string | null;
      agent_id?: string | null;
      agent_auto_approve?: boolean;
    }[]
  >([]);
  useEffect(() => {
    invoke<
      {
        id: string;
        name: string;
        agent_key_id?: string | null;
        agent_id?: string | null;
        agent_auto_approve?: boolean;
      }[]
    >("list_browser_profiles")
      .then((loaded) => {
        setFullProfiles(loaded);
        setProfiles(loaded.map((p) => ({ id: p.id, name: p.name })));
      })
      .catch(() => {});
  }, []);

  const handleProfileChange = useCallback(
    (value: string) => {
      const profileId = value === "__none__" ? "" : value;
      setSelectedProfileId(profileId);
      if (!profileId) {
        persistConfig({ profileId: null });
        return;
      }
      // Single write so rapid consecutive loads cannot clobber each other.
      const full = fullProfiles.find((p) => p.id === profileId);
      const patch: {
        keyId?: string | null;
        useAgent?: string | null;
        profileId?: string | null;
        autoApprove?: boolean;
      } = { profileId };
      if (!full) {
        persistConfig(patch);
        return;
      }
      if (full.agent_key_id && keys.some((k) => k.id === full.agent_key_id)) {
        setSelectedKey(full.agent_key_id);
        setUseAgent("");
        patch.keyId = full.agent_key_id;
        patch.useAgent = null;
      }
      if (full.agent_id) {
        setUseAgent(full.agent_id);
        patch.useAgent = full.agent_id;
      }
      setFullAuto(full.agent_auto_approve === true);
      persistConfig(patch);
    },
    [fullProfiles, keys, persistConfig],
  );

  const handleFullAutoChange = useCallback(
    async (checked: boolean) => {
      setFullAuto(checked);
      persistConfig({ autoApprove: checked });
      // Persist per profile when a profile is in scope, in addition to the
      // per-tab session config above.
      if (selectedProfileId) {
        try {
          await invoke("update_profile_agent_auto_approve", {
            profileId: selectedProfileId,
            autoApprove: checked,
          });
        } catch (e) {
          showErrorToast(translateBackendError(t, e));
        }
      }
    },
    [selectedProfileId, t, persistConfig],
  );

  const handleModelChange = useCallback(
    (v: string) => {
      if (v.startsWith("agent:")) {
        setUseAgent(v.slice(6));
        persistConfig({ useAgent: v.slice(6) });
      } else {
        setUseAgent("");
        setSelectedKey(v);
        const keyRec = keys.find((k) => k.id === v);
        const nextModel = keyRec?.model ?? "";
        setSelectedModel(nextModel);
        persistConfig({ keyId: v, model: nextModel, useAgent: null });
      }
    },
    [keys, persistConfig],
  );

  const handleSessionModelPick = useCallback(
    (m: string) => {
      setSelectedModel(m);
      persistConfig({ model: m });
    },
    [persistConfig],
  );

  const handleUnlockAllChange = useCallback(
    async (checked: boolean) => {
      try {
        const next = await invoke<AgentPermissionsStatus>(
          "agent_set_unlock_all_permissions",
          { enabled: checked },
        );
        setPermissions(next);
        if (next.effectiveUnlocked) {
          setFullAuto(true);
          persistConfig({ autoApprove: true });
        }
      } catch (e) {
        showErrorToast(translateBackendError(t, e));
      }
    },
    [persistConfig, t],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  });

  const effectiveAuto = fullAuto || Boolean(permissions?.effectiveUnlocked);
  const activeModel = selectedModel.trim() || activeKeyRecord?.model || "";

  const send = async () => {
    const message = input.trim();
    if (!message || running) return;
    if (!selectedKey && !useAgent) {
      showErrorToast(t("agentChat.noKeySelected"));
      return;
    }
    setMessages((prev) => [...prev, { role: "user", content: message }]);
    setInput("");
    setRunning(true);
    setCards([]);
    try {
      const result = await invoke<AgentChatResult>("agent_chat", {
        keyId: useAgent ? null : selectedKey || null,
        model: useAgent ? null : activeModel || null,
        message,
        useAgent: useAgent || null,
        autoApprove: effectiveAuto,
        profileId: selectedProfileId || null,
        sessionId,
      });
      setRunId(resultRunId(result));
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: result.reply },
      ]);
      setCards(result.cards);
    } catch (e) {
      const error = translateBackendError(t, e);
      setMessages((prev) => [...prev, { role: "assistant", content: error }]);
    } finally {
      setRunning(false);
    }
  };

  const cancelThisRun = async () => {
    if (!runId) return;
    try {
      await invoke("agent_cancel_run", { runId });
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  };

  const confirmCard = async (id: string) => {
    setBusyCards((prev) => new Set(prev).add(id));
    try {
      const result = await invoke<{
        applied: Array<{ id: string }>;
        errors: Array<{ id: string; error: string }>;
      }>("agent_chat_confirm", { cardIds: [id] });
      const applied = result.applied.some((a) => a.id === id);
      if (applied) {
        const title =
          cards.find((c) => c.id === id)?.title ?? t("changeCard.confirm");
        showSuccessToast(t("changeCard.applied"));
        setCards((prev) => prev.filter((c) => c.id !== id));
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: `${t("changeCard.applied")}: ${title}`,
          },
        ]);
      } else {
        const err = result.errors.find((e) => e.id === id);
        showErrorToast(
          err?.error
            ? translateBackendError(t, err.error)
            : t("changeCard.applyFailed"),
        );
      }
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusyCards((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const declineCard = async (id: string) => {
    try {
      await invoke("agent_chat_decline", { cardIds: [id] });
      showSuccessToast(t("changeCard.declined"));
      setCards((prev) => prev.filter((c) => c.id !== id));
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  };

  const confirmAllCards = async () => {
    if (cards.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const result = await invoke<{
        applied: Array<{ id: string }>;
        errors: Array<{ id: string; error: string }>;
      }>("agent_chat_confirm", { cardIds: cards.map((c) => c.id) });
      const appliedIds = new Set(result.applied.map((a) => a.id));
      setCards((prev) => prev.filter((c) => !appliedIds.has(c.id)));
      if (result.applied.length > 0) {
        showSuccessToast(
          t("agentChat.executedOk", { count: result.applied.length }),
        );
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: t("agentChat.executedOk", {
              count: result.applied.length,
            }),
          },
        ]);
      }
      for (const err of result.errors) {
        showErrorToast(translateBackendError(t, err.error));
      }
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmAndContinue = async () => {
    if (cards.length === 0 || running || bulkBusy) return;
    setBulkBusy(true);
    setRunning(true);
    try {
      const result = await invoke<AgentChatResult>(
        "agent_chat_confirm_and_continue",
        {
          cardIds: cards.map((c) => c.id),
          sessionId,
          keyId: useAgent ? null : selectedKey || null,
          model: useAgent ? null : activeModel || null,
          useAgent: useAgent || null,
          autoApprove: effectiveAuto,
          profileId: selectedProfileId || null,
          followUp: null,
        },
      );
      setRunId(resultRunId(result));
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: t("agentChat.executedOk", { count: cards.length }),
        },
        { role: "assistant", content: result.reply },
      ]);
      setCards(result.cards);
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBulkBusy(false);
      setRunning(false);
    }
  };

  if (keys.length === 0 && !useAgent && agents.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <LuKey className="size-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">{t("agentChat.empty")}</p>
        <Button onClick={onNeedKeys}>{t("agentChat.goToKeys")}</Button>
      </div>
    );
  }

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {profiles.length > 0 && (
          <Select
            value={selectedProfileId || "__none__"}
            onValueChange={handleProfileChange}
          >
            <SelectTrigger className="w-40">
              <SelectValue placeholder={t("agentChat.profilePlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">
                {t("agentChat.noProfile")}
              </SelectItem>
              {profiles.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select
          value={useAgent ? `agent:${useAgent}` : selectedKey}
          onValueChange={(v) => {
            if (v === "__divider__") return;
            handleModelChange(v);
          }}
        >
          <SelectTrigger className="w-44">
            <SelectValue placeholder={t("agentChat.pickModel")} />
          </SelectTrigger>
          <SelectContent>
            {agents.map((a) => (
              <SelectItem key={a.id} value={`agent:${a.id}`}>
                {a.display_name}
              </SelectItem>
            ))}
            {agents.length > 0 && (
              <SelectItem value="__divider__" disabled>
                {t("agentChat.orDirect")}
              </SelectItem>
            )}
            {keys.map((k) => (
              <SelectItem key={k.id} value={k.id}>
                {k.name} ({k.provider})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!useAgent && activeKeyRecord && (
          <div className="flex items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 max-w-44 justify-between gap-1 font-mono text-xs"
                  title={activeModel || t("aiKeys.model")}
                >
                  <span className="truncate">
                    {activeModel || t("aiKeys.pickModel")}
                  </span>
                  <LuChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-64 p-1.5">
                <div className="mb-1 flex items-center gap-1">
                  <Input
                    value={chatModelFilter}
                    onChange={(e) => setChatModelFilter(e.target.value)}
                    placeholder={t("aiKeys.modelFilterPlaceholder")}
                    className="h-7 flex-1 text-xs"
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter" && chatModelFilter.trim()) {
                        handleSessionModelPick(chatModelFilter.trim());
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    disabled={chatModelsLoading}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void loadChatModels(activeKeyRecord);
                    }}
                    title={t("aiKeys.refreshModels")}
                    aria-label={t("aiKeys.refreshModels")}
                  >
                    <LuRefreshCw
                      className={cn(
                        "size-3.5",
                        chatModelsLoading && "animate-spin",
                      )}
                    />
                  </Button>
                </div>
                <div className="max-h-56 overflow-y-auto">
                  {chatModelFilter.trim() &&
                    !chatModels.includes(chatModelFilter.trim()) && (
                      <DropdownMenuItem
                        onSelect={() => {
                          handleSessionModelPick(chatModelFilter.trim());
                          setChatModelFilter("");
                        }}
                      >
                        <span className="truncate font-mono text-xs">
                          {t("agentChat.useCustomModel", {
                            model: chatModelFilter.trim(),
                          })}
                        </span>
                      </DropdownMenuItem>
                    )}
                  {chatModels
                    .filter((m) =>
                      chatModelFilter.trim()
                        ? m
                            .toLowerCase()
                            .includes(chatModelFilter.trim().toLowerCase())
                        : true,
                    )
                    .map((m) => (
                      <DropdownMenuItem
                        key={m}
                        onSelect={() => handleSessionModelPick(m)}
                      >
                        <span className="flex-1 truncate font-mono text-xs">
                          {m}
                        </span>
                        {m === activeModel && (
                          <LuCheck className="ml-2 size-3.5 shrink-0 text-primary" />
                        )}
                      </DropdownMenuItem>
                    ))}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
        <div
          className="flex items-center gap-1.5"
          title={
            selectedProfileId
              ? t("agentChat.fullAutomationProfileHint")
              : t("agentChat.fullAutomationHint")
          }
        >
          <Checkbox
            id="agent-full-auto"
            checked={effectiveAuto}
            disabled={
              running ||
              Boolean(useAgent) ||
              Boolean(permissions?.effectiveUnlocked)
            }
            onCheckedChange={(checked) =>
              void handleFullAutoChange(Boolean(checked))
            }
          />
          <Label
            htmlFor="agent-full-auto"
            className="cursor-pointer text-xs font-medium whitespace-nowrap"
          >
            {t("agentChat.fullAutomation")}
          </Label>
        </div>
        <div
          className="flex items-center gap-1.5"
          title={t("agentChat.unlockAllHint")}
        >
          <Checkbox
            id="agent-unlock-all"
            checked={Boolean(permissions?.effectiveUnlocked)}
            disabled={running || Boolean(permissions?.cliUnlocked)}
            onCheckedChange={(checked) =>
              void handleUnlockAllChange(Boolean(checked))
            }
          />
          <Label
            htmlFor="agent-unlock-all"
            className="flex cursor-pointer items-center gap-1 text-xs font-medium whitespace-nowrap"
          >
            <LuShieldAlert className="size-3.5 text-warning" />
            {t("agentChat.unlockAllPermissions")}
          </Label>
        </div>
        {running && runId && (
          <button
            type="button"
            onClick={() => void cancelThisRun()}
            title={t("agentChat.cancelRun")}
            className="flex shrink-0 items-center gap-1.5 rounded-full bg-warning/10 px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <LuSquare className="size-3" />
            {t("agentChat.cancelRun")}
          </button>
        )}
      </div>

      {permissions?.effectiveUnlocked ? (
        <p className="shrink-0 rounded-md bg-warning/15 px-2.5 py-1 text-xs text-foreground">
          {permissions.cliUnlocked
            ? t("agentChat.unlockAllCliActive", {
                depth: permissions.maxSubagentDepth,
              })
            : t("agentChat.unlockAllActive", {
                depth: permissions.maxSubagentDepth,
              })}
        </p>
      ) : (
        fullAuto &&
        !useAgent && (
          <p className="shrink-0 rounded-md bg-warning/10 px-2 py-1 text-xs text-muted-foreground">
            {t("agentChat.fullAutomationActive")}
          </p>
        )
      )}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-1 py-1"
      >
        {messages.length === 0 && (
          <p className="text-center text-sm text-muted-foreground">
            {t("agentChat.welcome")}
          </p>
        )}
        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : ""}>
            <div
              className={
                m.role === "user"
                  ? "max-w-[85%] rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground"
                  : "max-w-[95%] rounded-lg bg-muted px-3 py-2 text-sm"
              }
            >
              {m.content}
            </div>
          </div>
        ))}
        {running && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t("agentChat.working")}
          </div>
        )}
      </div>

      {cards.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("changeCard.sectionTitle")}
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={bulkBusy || running}
                onClick={() => void confirmAllCards()}
              >
                {t("agentChat.confirmAll")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={bulkBusy || running}
                onClick={() => void confirmAndContinue()}
                title={t("agentChat.confirmAndContinueHint")}
              >
                {t("agentChat.confirmAndContinue")}
              </Button>
            </div>
          </div>
          <FadingScrollArea className="max-h-64">
            <div className="space-y-2 pr-1">
              {cards.map((card) => (
                <ChangeCard
                  key={card.id}
                  card={card}
                  busy={busyCards.has(card.id)}
                  onConfirm={confirmCard}
                  onDecline={declineCard}
                />
              ))}
            </div>
          </FadingScrollArea>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2 border-t pt-3">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={t("agentChat.placeholder")}
          disabled={running}
        />
        <Button
          size="icon"
          onClick={() => void send()}
          disabled={running || !input.trim()}
          aria-label={t("agentChat.send")}
        >
          <SendHorizontal className="size-4" />
        </Button>
      </div>
    </>
  );
}

interface UsageEntryView {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd?: number | null;
  calls: number;
}

function AiStatsPanel() {
  const { t } = useTranslation();
  const [stats, setStats] = useState<{
    by_key?: Record<string, UsageEntryView>;
    byKey?: Record<string, UsageEntryView>;
    by_provider?: Record<string, UsageEntryView>;
    byProvider?: Record<string, UsageEntryView>;
  } | null>(null);

  useEffect(() => {
    invoke<{
      by_key?: Record<string, UsageEntryView>;
      byKey?: Record<string, UsageEntryView>;
      by_provider?: Record<string, UsageEntryView>;
      byProvider?: Record<string, UsageEntryView>;
    }>("ai_usage_stats")
      .then(setStats)
      .catch(() => {});
  }, []);

  const totals = (() => {
    if (!stats) return null;
    // The backend serializes usage buckets as camelCase (`byKey`); tolerate
    // both casings so a shape mismatch can never crash this panel.
    const buckets = stats.byKey ?? stats.by_key ?? {};
    let prompt = 0;
    let completion = 0;
    let total = 0;
    let calls = 0;
    let cost: number | null = null;
    for (const e of Object.values(buckets)) {
      prompt += e.prompt_tokens;
      completion += e.completion_tokens;
      total += e.total_tokens;
      calls += e.calls;
      if (e.cost_usd !== null && e.cost_usd !== undefined) {
        cost = (cost ?? 0) + e.cost_usd;
      }
    }
    return { prompt, completion, total, calls, cost };
  })();

  const handleReset = async () => {
    try {
      await invoke("ai_usage_reset");
      setStats({ by_key: {}, by_provider: {} });
      showSuccessToast(t("aiStats.resetDone"));
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  };

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{t("aiStats.title")}</h3>
        {totals && totals.calls > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => void handleReset()}
          >
            {t("aiStats.reset")}
          </Button>
        )}
      </div>
      {!totals || totals.calls === 0 ? (
        <p className="text-xs text-muted-foreground">{t("aiStats.noData")}</p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm tabular-nums">
            {t("aiStats.totalsLine", {
              total: totals.total,
              prompt: totals.prompt,
              completion: totals.completion,
              calls: totals.calls,
            })}
            {totals.cost !== null ? ` • $${totals.cost.toFixed(4)}` : ""}
          </p>
          {Object.entries(stats?.byProvider ?? stats?.by_provider ?? {})
            .length > 0 && (
            <div className="space-y-1">
              <p className="text-[10px] tracking-wide text-muted-foreground uppercase">
                {t("aiStats.byProviderTitle")}
              </p>
              {Object.entries(
                stats?.byProvider ?? stats?.by_provider ?? {},
              ).map(([id, e]) => (
                <p
                  key={id}
                  className="text-xs tabular-nums text-muted-foreground"
                >
                  {providerLabel(t, id)}: {e.total_tokens}
                  {e.cost_usd !== null && e.cost_usd !== undefined
                    ? ` • $${e.cost_usd.toFixed(4)}`
                    : ""}
                </p>
              ))}
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t("aiStats.description")}
      </p>
    </section>
  );
}

function EndpointsPanel({
  keys,
  loadKeys,
}: {
  keys: AiKeyInfo[];
  loadKeys: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [provider, setProvider] = useState<string>("openai");
  const [name, setName] = useState("");
  const [model, setModel] = useState(
    providerMeta("openai")?.defaultModel ?? "gpt-4o-mini",
  );
  const [keyValue, setKeyValue] = useState("");
  const [endpoint, setEndpoint] = useState(
    providerMeta("openai")?.defaultEndpoint ?? "",
  );
  const [endpointTouched, setEndpointTouched] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [modelOptions, setModelOptions] = useState<string[]>(
    providerMeta("openai")?.models ?? [],
  );
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsLiveCount, setModelsLiveCount] = useState<number | null>(null);
  const [modelsLiveError, setModelsLiveError] = useState<
    null | "key" | "fetch"
  >(null);
  const [modelFilter, setModelFilter] = useState("");
  const [savedKeyModels, setSavedKeyModels] = useState<
    Record<string, string[]>
  >({});
  const [savedModelsLoadingId, setSavedModelsLoadingId] = useState<string>("");
  const fetchSeq = useRef(0);

  const meta = providerMeta(provider);
  const isOpencodeGo = provider === "opencode";
  const endpointError = (() => {
    if (!meta?.showEndpoint) return null;
    if (!endpoint.trim()) {
      return meta.requireEndpoint && (endpointTouched || !keyValue)
        ? "required"
        : null;
    }
    return validateEndpoint(endpoint);
  })();

  /** Query the endpoint's live model catalog; fall back to the static
   * shortcuts when unreachable. Live ids replace the defaults entirely.
   * With `markFailure`, an empty catalog flips the caption to a warning so a
   * manual refresh never silently leaves just the defaults — and when the
   * provider needs a key and none was entered, it says so explicitly instead
   * of attempting an anonymous fetch that can only 401. */
  const refreshModels = useCallback(
    async (
      nextProvider: string,
      nextEndpoint: string,
      nextKey: string,
      markFailure = false,
    ) => {
      if (
        markFailure &&
        !nextKey.trim() &&
        !CATALOG_KEY_OPTIONAL.has(nextProvider)
      ) {
        setModelsLiveCount(null);
        setModelsLiveError("key");
        return;
      }
      const seq = ++fetchSeq.current;
      setModelsLoading(true);
      if (markFailure) setModelsLiveError(null);
      try {
        const live = await invoke<string[]>("ai_keys_models", {
          provider: nextProvider,
          key: nextKey.trim() ? nextKey.trim() : null,
          endpoint: nextEndpoint.trim() ? nextEndpoint.trim() : null,
        });
        if (seq !== fetchSeq.current) return;
        if (live.length > 0) {
          // Live catalog replaces the static defaults entirely — appending
          // them would bury real offerings under known entries.
          setModelOptions(live);
          setModelsLiveCount(live.length);
        } else {
          // Keep whatever is showing; never overwrite a good list with an
          // empty one.
          setModelsLiveCount(null);
          if (markFailure) setModelsLiveError("fetch");
        }
      } catch {
        // Unreachable endpoint or bad input: keep the static shortcuts.
        if (seq !== fetchSeq.current) return;
        setModelsLiveCount(null);
        if (markFailure) setModelsLiveError("fetch");
      } finally {
        if (seq === fetchSeq.current) setModelsLoading(false);
      }
    },
    [],
  );

  // Query the live catalog once on mount so the list reflects the
  // endpoint, not just the static shortcuts (best-effort without a key).
  useEffect(() => {
    void refreshModels(
      "openai",
      providerMeta("openai")?.defaultEndpoint ?? "",
      "",
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshModels]);

  // Auto-fetch available models shortly after pasting/typing a key (e.g. OpenCode Go).
  useEffect(() => {
    const trimmed = keyValue.trim();
    if (trimmed.length < 6) return;
    if (meta?.showEndpoint && endpoint.trim() && validateEndpoint(endpoint)) {
      return;
    }
    const timer = setTimeout(() => {
      void refreshModels(provider, endpoint, trimmed, false);
    }, 450);
    return () => clearTimeout(timer);
  }, [keyValue, provider, endpoint, meta?.showEndpoint, refreshModels]);

  const fetchSavedKeyModels = async (k: AiKeyInfo) => {
    setSavedModelsLoadingId(k.id);
    try {
      const live = await invoke<string[]>("ai_keys_models", {
        provider: k.provider,
        id: k.id,
      });
      const fallback = providerMeta(k.provider)?.models ?? [];
      const merged =
        live.length > 0
          ? live
          : fallback.includes(k.model)
            ? fallback
            : [k.model, ...fallback];
      setSavedKeyModels((prev) => ({ ...prev, [k.id]: merged }));
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setSavedModelsLoadingId("");
    }
  };

  const handleUpdateSavedModel = async (k: AiKeyInfo, nextModel: string) => {
    setBusyIds((prev) => new Set(prev).add(k.id));
    try {
      await invoke<AiKeyInfo>("ai_keys_update_model", {
        id: k.id,
        model: nextModel,
      });
      showSuccessToast(t("aiKeys.modelUpdated", { model: nextModel }));
      await loadKeys();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(k.id);
        return next;
      });
    }
  };

  const handleProviderChange = (value: string) => {
    setProvider(value);
    const next = providerMeta(value);
    if (next) {
      if (next.defaultModel) setModel(next.defaultModel);
      // The whole point of picking a provider: the box always shows that
      // provider's URL (editable). Custom has none, so it clears for input.
      setEndpoint(next.defaultEndpoint ?? "");
      setEndpointTouched(false);
      // Options follow the provider immediately; the live catalog refines them.
      setModelOptions(next.models);
      setModelsLiveCount(null);
      setModelsLiveError(null);
      setModelFilter("");
      void refreshModels(value, next.defaultEndpoint ?? "", keyValue);
    }
  };

  const handleSave = async (testAfter: boolean) => {
    const effectiveName = isOpencodeGo && !name.trim() ? "OpenCode Go" : name;
    if (
      (!isOpencodeGo && !effectiveName.trim()) ||
      !model.trim() ||
      !keyValue.trim()
    ) {
      showErrorToast(t("aiKeys.emptyFields"));
      return;
    }
    if (meta?.showEndpoint && endpoint.trim() && validateEndpoint(endpoint)) {
      setEndpointTouched(true);
      showErrorToast(t("aiKeys.endpointInvalid"));
      return;
    }
    if (meta?.requireEndpoint && !endpoint.trim()) {
      setEndpointTouched(true);
      showErrorToast(t("aiKeys.endpointRequired"));
      return;
    }
    setSaving(true);
    try {
      await invoke<AiKeyInfo>("ai_keys_save", {
        provider,
        name: effectiveName,
        model,
        key: keyValue,
        endpoint:
          meta?.showEndpoint && endpoint.trim() ? endpoint.trim() : null,
      });
      if (testAfter) {
        const result = await invoke<ProbeResult>("ai_keys_test", {
          provider,
          model,
          key: keyValue,
          endpoint:
            meta?.showEndpoint && endpoint.trim() ? endpoint.trim() : null,
        });
        if (result.ok) {
          showSuccessToast(t("aiKeys.testSuccess"));
        } else {
          showErrorToast(t("aiKeys.testFailed", { detail: result.detail }));
        }
      }
      showSuccessToast(t("aiKeys.saved"));
      setKeyValue("");
      setName("");
      setShowKey(false);
      setEndpointTouched(false);
      await loadKeys();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      await invoke("ai_keys_delete", { id });
      showSuccessToast(t("aiKeys.deleted"));
      await loadKeys();
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleTest = async (keyInfo: AiKeyInfo) => {
    setBusyIds((prev) => new Set(prev).add(keyInfo.id));
    try {
      const result = await invoke<ProbeResult>("ai_keys_test", {
        provider: keyInfo.provider,
        model: keyInfo.model,
        id: keyInfo.id,
      });
      if (result.ok) {
        showSuccessToast(t("aiKeys.testSuccess"));
      } else {
        showErrorToast(t("aiKeys.testFailed", { detail: result.detail }));
      }
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(keyInfo.id);
        return next;
      });
    }
  };

  const filteredModels =
    modelFilter.trim() === ""
      ? modelOptions
      : modelOptions.filter((m) =>
          m.toLowerCase().includes(modelFilter.toLowerCase()),
        );

  return (
    <div className="space-y-6 px-1 py-1">
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t("aiKeys.addTitle")}</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>{t("aiKeys.provider")}</Label>
            <Select value={provider} onValueChange={handleProviderChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AI_PROVIDERS.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {providerLabel(t, p.id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="flex items-center gap-1.5">
              {t("aiKeys.model")}
              {modelsLoading && (
                <Loader2
                  className="size-3 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              )}
            </Label>
            <div className="flex gap-2">
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={meta?.defaultModel || "gpt-4o-mini"}
                className="min-w-0 flex-1"
              />
              <DropdownMenu
                onOpenChange={(open) => {
                  if (!open) setModelFilter("");
                }}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 px-2"
                    title={t("aiKeys.chooseModel")}
                    aria-label={t("aiKeys.chooseModel")}
                    disabled={modelOptions.length === 0 || modelsLoading}
                  >
                    <LuChevronDown className="size-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="max-h-64 w-64 overflow-y-auto"
                >
                  <div className="p-1">
                    <Input
                      value={modelFilter}
                      onChange={(e) => setModelFilter(e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder={t("aiKeys.filterModels")}
                      className="h-7 text-xs"
                    />
                  </div>
                  {filteredModels.map((m) => (
                    <DropdownMenuItem
                      key={m}
                      onClick={() => setModel(m)}
                      className="font-mono text-xs"
                    >
                      {m}
                    </DropdownMenuItem>
                  ))}
                  {filteredModels.length === 0 && (
                    <p className="px-2 py-1.5 text-xs text-muted-foreground">
                      {t("aiKeys.filterNoMatch")}
                    </p>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={modelsLoading}
                onClick={() => {
                  void refreshModels(provider, endpoint, keyValue, true);
                }}
                title={t("aiKeys.refreshModels")}
              >
                <LuRefreshCw
                  className={modelsLoading ? "size-3 animate-spin" : "size-3"}
                />
                <span className="ml-1 hidden @xl:inline">
                  {modelsLoading
                    ? t("aiKeys.refreshingModels")
                    : t("aiKeys.refreshModels")}
                </span>
              </Button>
            </div>
            <p
              className={cn(
                "text-xs",
                modelsLiveError ? "text-warning" : "text-muted-foreground",
              )}
            >
              {modelsLiveError === "key"
                ? t("aiKeys.modelsNeedKey")
                : modelsLiveError === "fetch"
                  ? t("aiKeys.modelsLiveFailed")
                  : modelsLiveCount !== null
                    ? t("aiKeys.modelsLive", { count: modelsLiveCount })
                    : modelOptions.length === 0
                      ? t("aiKeys.modelsEmpty")
                      : t("aiKeys.modelsStatic")}
            </p>
          </div>
        </div>
        {meta?.showEndpoint && (
          <div className="space-y-1.5">
            <Label>{t("aiKeys.endpoint")}</Label>
            <Input
              value={endpoint}
              onChange={(e) => {
                setEndpoint(e.target.value);
                setEndpointTouched(true);
              }}
              onBlur={() => {
                if (!validateEndpoint(endpoint)) {
                  void refreshModels(provider, endpoint, keyValue);
                }
              }}
              placeholder={
                meta.endpointPlaceholder || t("aiKeys.endpointPlaceholder")
              }
              className={cn(endpointError && "border-destructive")}
              aria-invalid={Boolean(endpointError)}
            />
            {endpointError ? (
              <p className="text-xs text-destructive">
                {endpointError === "required"
                  ? t("aiKeys.endpointRequired")
                  : t("aiKeys.endpointInvalid")}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("aiKeys.endpointHint")}
              </p>
            )}
          </div>
        )}
        {!isOpencodeGo && (
          <div className="space-y-1.5">
            <Label>{t("aiKeys.name")}</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("aiKeys.namePlaceholder")}
            />
          </div>
        )}
        <div className="space-y-1.5">
          <Label>{t("aiKeys.key")}</Label>
          <div className="relative">
            <Input
              type={showKey ? "text" : "password"}
              value={keyValue}
              onChange={(e) => setKeyValue(e.target.value)}
              onBlur={() => {
                if (keyValue.trim()) {
                  void refreshModels(provider, endpoint, keyValue);
                }
              }}
              placeholder="sk-..."
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShowKey((s) => !s)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label={showKey ? t("aiKeys.hideKey") : t("aiKeys.showKey")}
            >
              {showKey ? (
                <EyeOff className="size-4" />
              ) : (
                <Eye className="size-4" />
              )}
            </button>
          </div>
        </div>
        <div className="flex gap-2 pt-1">
          <Button
            onClick={() => void handleSave(false)}
            disabled={saving}
            className="flex-1"
          >
            {saving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <LuPlus className="size-4" />
            )}
            {t("aiKeys.save")}
          </Button>
          <Button
            variant="secondary"
            onClick={() => void handleSave(true)}
            disabled={saving}
            className="flex-1"
          >
            {saving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <LuRefreshCw className="size-4" />
            )}
            {t("aiKeys.saveAndTest")}
          </Button>
        </div>
      </section>

      <AiStatsPanel />

      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t("aiKeys.storedTitle")}</h3>
        {keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("aiKeys.empty")}</p>
        ) : (
          <div className="space-y-2">
            {keys.map((k) => (
              <div
                key={k.id}
                className="flex items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">
                      {k.name}
                    </span>
                    <Badge variant="secondary" className="text-xs">
                      {providerLabel(t, k.provider)}
                    </Badge>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {k.model} · {k.masked_key}
                    {k.endpoint ? ` · ${k.endpoint}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <DropdownMenu
                    onOpenChange={(open) => {
                      if (open && !savedKeyModels[k.id]) {
                        void fetchSavedKeyModels(k);
                      }
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1 text-xs"
                        disabled={busyIds.has(k.id)}
                      >
                        <span className="max-w-28 truncate font-mono">
                          {k.model}
                        </span>
                        <LuChevronDown className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="max-h-60 w-60 overflow-y-auto p-1">
                      <DropdownMenuItem
                        onSelect={(e) => {
                          e.preventDefault();
                          void fetchSavedKeyModels(k);
                        }}
                      >
                        <LuRefreshCw
                          className={cn(
                            "mr-2 size-3.5",
                            savedModelsLoadingId === k.id && "animate-spin",
                          )}
                        />
                        <span className="text-xs">
                          {t("aiKeys.refreshModels")}
                        </span>
                      </DropdownMenuItem>
                      {(
                        savedKeyModels[k.id] ??
                        providerMeta(k.provider)?.models ?? [k.model]
                      ).map((m) => (
                        <DropdownMenuItem
                          key={m}
                          onSelect={() => void handleUpdateSavedModel(k, m)}
                        >
                          <span className="flex-1 truncate font-mono text-xs">
                            {m}
                          </span>
                          {m === k.model && (
                            <LuCheck className="ml-2 size-3.5 shrink-0 text-primary" />
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={busyIds.has(k.id)}
                    onClick={() => void handleTest(k)}
                    title={t("aiKeys.test")}
                    aria-label={t("aiKeys.test")}
                  >
                    {busyIds.has(k.id) ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <LuRefreshCw className="size-4" />
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={busyIds.has(k.id)}
                    onClick={() => void handleDelete(k.id)}
                    title={t("aiKeys.delete")}
                    aria-label={t("aiKeys.delete")}
                    className={cn(
                      "text-muted-foreground hover:text-destructive",
                    )}
                  >
                    <LuTrash2 className="size-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function AiDialog({
  isOpen,
  onClose,
  subPage,
  initialTab = "chat",
}: AiDialogProps) {
  const { t } = useTranslation();
  const { keys, loadKeys } = useAiKeys(t, isOpen);
  const [activeTab, setActiveTab] = useState<AiTab>(initialTab);
  const [sessions, setSessions] = useState<AgentSessionInfo[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [renamingId, setRenamingId] = useState<string>("");
  const [renameValue, setRenameValue] = useState("");
  const [activeRuns, setActiveRuns] = useState<
    { run_id: string; label: string; step: string; elapsed_ms: number }[]
  >([]);

  const loadSessions = useCallback(
    async (selectId?: string) => {
      try {
        const list = await invoke<AgentSessionInfo[]>("agent_sessions_list");
        setSessions(list);
        if (list.length === 0) {
          const created = await invoke<AgentSessionDetail>(
            "agent_session_create",
            { name: null },
          );
          setSessions([
            {
              id: created.id,
              name: created.name,
              createdAt: created.createdAt,
              updatedAt: created.updatedAt,
              messageCount: 0,
            },
          ]);
          setActiveSessionId(created.id);
        } else if (selectId && list.some((s) => s.id === selectId)) {
          setActiveSessionId(selectId);
        } else if (!list.some((s) => s.id === activeSessionId)) {
          setActiveSessionId(list[0].id);
        }
      } catch {
        // Session store unavailable — chat still works without persistence.
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [activeSessionId],
  );

  useEffect(() => {
    if (isOpen) void loadSessions();
  }, [isOpen, loadSessions]);

  // Global registry of in-flight runs across all tabs, so several session
  // agents can work in parallel with per-run Stop buttons.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const poll = () => {
      void invoke<
        { run_id: string; label: string; step: string; elapsed_ms: number }[]
      >("agent_active_runs")
        .then((runs) => {
          if (!cancelled) setActiveRuns(runs);
        })
        .catch(() => {});
    };
    poll();
    const timer = setInterval(poll, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOpen]);

  const goToEndpoints = useCallback(() => {
    setActiveTab("endpoints");
  }, []);

  const handleNewSession = useCallback(async () => {
    try {
      const created = await invoke<AgentSessionDetail>("agent_session_create", {
        name: null,
      });
      await loadSessions(created.id);
    } catch (e) {
      showErrorToast(translateBackendError(t, e));
    }
  }, [loadSessions, t]);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      try {
        await invoke("agent_session_delete", { id });
        if (renamingId === id) setRenamingId("");
        await loadSessions();
      } catch (e) {
        showErrorToast(translateBackendError(t, e));
      }
    },
    [loadSessions, renamingId, t],
  );

  const handleRenameSession = useCallback(
    async (id: string) => {
      if (!renameValue.trim()) return;
      try {
        await invoke("agent_session_rename", { id, name: renameValue.trim() });
        setRenamingId("");
        await loadSessions(id);
      } catch (e) {
        showErrorToast(translateBackendError(t, e));
      }
    },
    [loadSessions, renameValue, t],
  );

  const stopRun = useCallback(
    async (runId: string) => {
      try {
        await invoke("agent_cancel_run", { runId });
      } catch (e) {
        showErrorToast(translateBackendError(t, e));
      }
    },
    [t],
  );

  const activeSession = sessions.find((s) => s.id === activeSessionId);

  return (
    <Dialog open={isOpen} onOpenChange={onClose} subPage={subPage}>
      <DialogContent className="max-w-2xl flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LuBot className="size-4 text-muted-foreground" />
            {t("ai.title")}
          </DialogTitle>
        </DialogHeader>

        <AnimatedTabs
          key={initialTab}
          defaultValue={initialTab}
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as AiTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <AnimatedTabsList
            className={cn(
              "w-full",
              subPage &&
                "!bg-transparent !p-0 !h-auto !rounded-none justify-start gap-4",
            )}
          >
            <AnimatedTabsTrigger
              value="chat"
              className={cn(
                "flex-1",
                subPage &&
                  "!flex-none !rounded-none !bg-transparent !shadow-none data-[state=active]:!bg-transparent data-[state=active]:!text-foreground data-[state=active]:!shadow-none text-muted-foreground hover:text-foreground !px-1 !py-1 text-xs",
              )}
            >
              <LuBot className="size-3.5" />
              {t("ai.tabs.chat")}
            </AnimatedTabsTrigger>
            <AnimatedTabsTrigger
              value="endpoints"
              className={cn(
                "flex-1",
                subPage &&
                  "!flex-none !rounded-none !bg-transparent !shadow-none data-[state=active]:!bg-transparent data-[state=active]:!text-foreground data-[state=active]:!shadow-none text-muted-foreground hover:text-foreground !px-1 !py-1 text-xs",
              )}
            >
              <LuKey className="size-3.5" />
              {t("ai.tabs.endpoints")}
            </AnimatedTabsTrigger>
          </AnimatedTabsList>

          <AnimatedTabsContent
            value="chat"
            className="mt-4 min-h-0 flex-1 flex-col gap-3 data-[state=active]:flex"
          >
            <div className="flex shrink-0 items-center gap-1 overflow-x-auto pb-1">
              {sessions.map((s) => (
                <div key={s.id} className="flex shrink-0 items-center">
                  {renamingId === s.id ? (
                    <div className="flex items-center gap-1">
                      <Input
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void handleRenameSession(s.id);
                          if (e.key === "Escape") setRenamingId("");
                        }}
                        placeholder={t("agentChat.renamePlaceholder")}
                        className="h-7 w-32 text-xs"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        onClick={() => void handleRenameSession(s.id)}
                        aria-label={t("agentChat.renameChat")}
                      >
                        <LuCheck className="size-3" />
                      </Button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveSessionId(s.id)}
                      title={s.name}
                      className={cn(
                        "max-w-32 truncate rounded-md px-2 py-1 text-xs transition-colors",
                        s.id === activeSessionId
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                      )}
                    >
                      {s.name}
                    </button>
                  )}
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 shrink-0"
                onClick={() => void handleNewSession()}
                title={t("agentChat.newChat")}
                aria-label={t("agentChat.newChat")}
              >
                <LuPlus className="size-3.5" />
              </Button>
              {activeSession && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    onClick={() => {
                      setRenamingId(activeSession.id);
                      setRenameValue(activeSession.name);
                    }}
                    title={t("agentChat.renameChat")}
                    aria-label={t("agentChat.renameChat")}
                  >
                    <LuPencil className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => void handleDeleteSession(activeSession.id)}
                    title={t("agentChat.deleteChat")}
                    aria-label={t("agentChat.deleteChat")}
                  >
                    <LuX className="size-3.5" />
                  </Button>
                </>
              )}
            </div>
            {activeRuns.length > 0 && (
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                {activeRuns.map((r) => (
                  <button
                    key={r.run_id}
                    type="button"
                    onClick={() => void stopRun(r.run_id)}
                    title={`${r.label}: ${r.step}`}
                    className="flex shrink-0 items-center gap-1.5 rounded-full bg-warning/10 px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <span className="size-1.5 animate-pulse rounded-full bg-warning" />
                    <span className="max-w-40 truncate">{r.label}</span>
                    <LuSquare className="size-3" />
                  </button>
                ))}
              </div>
            )}
            {sessions.map((s) => (
              <div
                key={s.id}
                className={cn(
                  "min-h-0 flex-1 flex-col gap-3",
                  s.id === activeSessionId ? "flex" : "hidden",
                )}
              >
                <SessionChatPanel
                  sessionId={s.id}
                  keys={keys}
                  onNeedKeys={goToEndpoints}
                />
              </div>
            ))}
          </AnimatedTabsContent>

          <AnimatedTabsContent value="endpoints" className="mt-4">
            <FadingScrollArea className="max-h-[70vh] flex-1">
              <EndpointsPanel keys={keys} loadKeys={loadKeys} />
            </FadingScrollArea>
          </AnimatedTabsContent>
        </AnimatedTabs>
      </DialogContent>
    </Dialog>
  );
}
