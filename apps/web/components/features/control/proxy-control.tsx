"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Activity, RefreshCw, Zap } from "lucide-react";
import { api, type MihomoProxyInfo } from "@/lib/api";
import { useAuthState } from "@/lib/auth-queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { BackendStatus } from "@/lib/types/dashboard";

interface ProxyControlProps {
  activeBackendId?: number;
  backendStatus: BackendStatus;
  autoRefresh: boolean;
}

type DelayState = number | "testing" | "timeout" | "error";

const PROXY_MODES = [
  { value: "rule", key: "modeRule" },
  { value: "global", key: "modeGlobal" },
  { value: "direct", key: "modeDirect" },
] as const;

function groupTypePriority(type: string): number {
  switch (type.toLowerCase()) {
    case "selector":
      return 0;
    case "urltest":
    case "fallback":
    case "loadbalance":
      return 1;
    default:
      return 2;
  }
}

async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const current = items[cursor];
      cursor += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

export function ProxyControl({
  activeBackendId,
  backendStatus,
  autoRefresh,
}: ProxyControlProps) {
  const t = useTranslations("nodes");
  const { data: authState } = useAuthState();
  const isShowcase = authState?.showcaseMode ?? false;

  const [proxies, setProxies] = useState<Record<string, MihomoProxyInfo>>({});
  const [mode, setMode] = useState<string>("");
  const [delays, setDelays] = useState<Record<string, DelayState>>({});
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  const [testingGroup, setTestingGroup] = useState<string | null>(null);
  const [changingMode, setChangingMode] = useState(false);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!activeBackendId) return;
      if (!silent) {
        setLoading(true);
        setDelays({});
        setProxies({});
        setMode("");
      }
      try {
        const [proxyRes, configRes] = await Promise.all([
          api.getGatewayControlProxies(activeBackendId),
          api.getGatewayControlConfigs(activeBackendId).catch(() => ({ mode: "" })),
        ]);
        setProxies(proxyRes?.proxies ?? {});
        setMode(configRes?.mode ?? "");
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : t("loadFailed"));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeBackendId, t],
  );

  useEffect(() => {
    if (!activeBackendId) return;
    const initial = setTimeout(() => {
      void loadAll();
    }, 0);
    const timer = autoRefresh
      ? setInterval(() => {
          void loadAll(true);
        }, 10000)
      : null;
    return () => {
      clearTimeout(initial);
      if (timer) clearInterval(timer);
    };
  }, [autoRefresh, activeBackendId, loadAll]);

  const groups = useMemo(() => {
    return Object.values(proxies)
      .filter((item) => Array.isArray(item.all))
      .sort((a, b) => {
        const byType = groupTypePriority(a.type) - groupTypePriority(b.type);
        if (byType !== 0) return byType;
        return a.name.localeCompare(b.name);
      });
  }, [proxies]);

  const handleRefresh = () => {
    if (!activeBackendId) return;
    setRefreshing(true);
    setDelays({});
    void loadAll(true);
  };

  const handleSelect = async (group: MihomoProxyInfo, name: string) => {
    if (!activeBackendId || isShowcase || busyGroup) return;
    if (group.now === name) return;
    setBusyGroup(group.name);
    try {
      await api.selectGatewayProxy(activeBackendId, group.name, name);
      setProxies((prev) => ({
        ...prev,
        [group.name]: { ...prev[group.name], now: name },
      }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setBusyGroup(null);
    }
  };

  const handleDelayTest = async (group: MihomoProxyInfo) => {
    if (!activeBackendId || testingGroup) return;
    const candidates = (group.all ?? []).filter((name) => !!name);
    if (candidates.length === 0) return;
    setTestingGroup(group.name);
    setDelays((prev) => {
      const next = { ...prev };
      for (const name of candidates) next[name] = "testing";
      return next;
    });

    await mapWithConcurrency(candidates, 6, async (name) => {
      try {
        const result = await api.testGatewayProxyDelay(activeBackendId, name);
        setDelays((prev) => ({ ...prev, [name]: result.delay }));
      } catch (err) {
        const status = (err as { status?: number } | null)?.status;
        const timedOut = status === 408 || status === 504 || /timeout|timed out/i.test(String((err as Error)?.message ?? ""));
        setDelays((prev) => ({ ...prev, [name]: timedOut ? "timeout" : "error" }));
      }
    });

    setTestingGroup(null);
  };

  const handleModeChange = async (nextMode: string) => {
    if (!activeBackendId || isShowcase || changingMode || nextMode === mode) return;
    setChangingMode(true);
    try {
      await api.setGatewayControlMode(
        activeBackendId,
        nextMode as "rule" | "global" | "direct",
      );
      setMode(nextMode);
      setError(null);
      void loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setChangingMode(false);
    }
  };

  const renderDelay = (name: string) => {
    const value = delays[name];
    if (value === undefined) return null;
    if (value === "testing") {
      return <span className="text-xs text-muted-foreground">…</span>;
    }
    if (value === "timeout") {
      return <span className="text-xs text-amber-500">{t("delayTimeout")}</span>;
    }
    if (value === "error") {
      return <span className="text-xs text-destructive">{t("delayError")}</span>;
    }
    const color = value > 0 && value < 200
      ? "text-emerald-500"
      : value < 500
        ? "text-amber-500"
        : "text-destructive";
    return <span className={cn("text-xs font-mono tabular-nums", color)}>{value}ms</span>;
  };

  if (!activeBackendId) {
    return (
      <div className="p-12 text-center text-muted-foreground border rounded-xl">
        {t("noBackend")}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Activity className="w-4 h-4" />
                {t("title")}
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-1">
                {t("groupCount", { count: groups.length })}
                {backendStatus !== "healthy" ? ` · ${backendStatus}` : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-md border p-0.5">
                {PROXY_MODES.map((item) => (
                  <Button
                    key={item.value}
                    size="sm"
                    variant={mode === item.value ? "default" : "ghost"}
                    className="h-7 px-2.5 text-xs"
                    disabled={isShowcase || changingMode}
                    onClick={() => void handleModeChange(item.value)}
                  >
                    {t(item.key)}
                  </Button>
                ))}
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={handleRefresh}
                disabled={loading || refreshing}
              >
                <RefreshCw className={cn("w-4 h-4 mr-1.5", refreshing && "animate-spin")} />
                {t("refresh")}
              </Button>
            </div>
          </div>
        </CardHeader>
      </Card>

      {isShowcase && (
        <div className="text-xs text-muted-foreground border rounded-lg px-3 py-2">
          {t("showcaseHint")}
        </div>
      )}
      {error && (
        <div className="text-sm text-destructive border border-destructive/40 bg-destructive/5 rounded-lg px-3 py-2">
          {error}
        </div>
      )}

      {loading && groups.length === 0 ? (
        <div className="p-10 text-center text-sm text-muted-foreground border rounded-xl">
          {t("loading")}
        </div>
      ) : groups.length === 0 ? (
        <div className="p-10 text-center text-sm text-muted-foreground border rounded-xl">
          {t("empty")}
        </div>
      ) : (
        <div className="grid gap-4">
          {groups.map((group) => {
            const options = group.all ?? [];
            const isSelector = group.type.toLowerCase() === "selector";
            const testing = testingGroup === group.name;
            return (
              <Card key={group.name} className="overflow-hidden">
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <CardTitle className="text-sm font-semibold truncate">{group.name}</CardTitle>
                      <Badge variant="outline" className="text-[10px] font-normal">
                        {group.type}
                      </Badge>
                      {group.now && (
                        <span className="text-xs text-muted-foreground truncate">
                          {t("current")}: {group.now}
                        </span>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      disabled={testing || options.length === 0}
                      onClick={() => void handleDelayTest(group)}
                    >
                      <Zap className={cn("w-3.5 h-3.5 mr-1", testing && "animate-pulse")} />
                      {testing ? t("testing") : t("testAll")}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {options.map((option) => {
                      const active = group.now === option;
                      const delay = renderDelay(option);
                      if (isSelector) {
                        return (
                          <Button
                            key={option}
                            size="sm"
                            variant={active ? "default" : "outline"}
                            className="h-7 px-2.5 text-xs max-w-full"
                            disabled={isShowcase || !!busyGroup || active}
                            title={option}
                            onClick={() => void handleSelect(group, option)}
                          >
                            <span className="truncate max-w-[220px]">{option}</span>
                            {delay && <span className="ml-1.5">{delay}</span>}
                          </Button>
                        );
                      }
                      return (
                        <div
                          key={option}
                          className={cn(
                            "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border text-xs",
                            active
                              ? "border-primary bg-primary/10 text-foreground"
                              : "text-muted-foreground",
                          )}
                          title={option}
                        >
                          <span className="truncate max-w-[220px]">{option}</span>
                          {delay}
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
