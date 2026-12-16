"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { RefreshCw, XCircle } from "lucide-react";
import {
  api,
  type MihomoConnection,
  type MihomoConnectionsResponse,
} from "@/lib/api";
import { useAuthState } from "@/lib/auth-queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn, formatBytes } from "@/lib/utils";
import type { BackendStatus } from "@/lib/types/dashboard";

interface ConnectionsControlProps {
  activeBackendId?: number;
  backendStatus: BackendStatus;
  autoRefresh: boolean;
}

function formatConnectionAge(start: string, nowMs: number): string {
  const startMs = Date.parse(start);
  if (!Number.isFinite(startMs)) return "-";
  const totalSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function connectionHost(conn: MihomoConnection): { primary: string; secondary?: string } {
  const host = conn.metadata?.host || conn.metadata?.sniffHost || "";
  const ip = conn.metadata?.destinationIP || "";
  const port = conn.metadata?.destinationPort || "";
  const primaryHost = host || ip || "-";
  const primary = port ? `${primaryHost}:${port}` : primaryHost;
  const secondary = host && ip ? ip : undefined;
  return { primary, secondary };
}

export function ConnectionsControl({
  activeBackendId,
  backendStatus,
  autoRefresh,
}: ConnectionsControlProps) {
  const t = useTranslations("connections");
  const { data: authState } = useAuthState();
  const isShowcase = authState?.showcaseMode ?? false;

  const [data, setData] = useState<MihomoConnectionsResponse>({
    downloadTotal: 0,
    uploadTotal: 0,
    connections: [],
  });
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(
    async (silent = false) => {
      if (!activeBackendId) return;
      if (!silent) {
        setLoading(true);
        setData({ downloadTotal: 0, uploadTotal: 0, connections: [] });
      }
      try {
        const res = await api.getGatewayControlConnections(activeBackendId);
        setData({
          downloadTotal: res?.downloadTotal ?? 0,
          uploadTotal: res?.uploadTotal ?? 0,
          connections: Array.isArray(res?.connections) ? res.connections : [],
        });
        setNowMs(Date.now());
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
      void load();
    }, 0);
    const timer = autoRefresh
      ? setInterval(() => {
          void load(true);
        }, 2000)
      : null;
    return () => {
      clearTimeout(initial);
      if (timer) clearInterval(timer);
    };
  }, [activeBackendId, autoRefresh, load]);

  const handleRefresh = () => {
    if (!activeBackendId) return;
    setRefreshing(true);
    void load(true);
  };

  const handleCloseOne = async (id: string) => {
    if (!activeBackendId || isShowcase || closing) return;
    setClosing(id);
    try {
      await api.closeGatewayConnections(activeBackendId, [id]);
      setData((prev) => ({
        ...prev,
        connections: prev.connections.filter((item) => item.id !== id),
      }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setClosing(null);
    }
  };

  const handleCloseAll = async () => {
    if (!activeBackendId || isShowcase || closing) return;
    if (!window.confirm(t("closeAllConfirm"))) return;
    setClosing("all");
    try {
      await api.closeGatewayConnections(activeBackendId);
      setData((prev) => ({ ...prev, connections: [] }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setClosing(null);
    }
  };

  if (!activeBackendId) {
    return (
      <div className="p-12 text-center text-muted-foreground border rounded-xl">
        {t("noBackend")}
      </div>
    );
  }

  const connections = data.connections;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <XCircle className="w-4 h-4" />
                {t("title")}
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-1">
                {t("active", { count: connections.length })}
                {" · "}
                {t("totalUp")} {formatBytes(data.uploadTotal)}
                {" · "}
                {t("totalDown")} {formatBytes(data.downloadTotal)}
                {backendStatus !== "healthy" ? ` · ${backendStatus}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={handleRefresh}
                disabled={loading || refreshing}
              >
                <RefreshCw className={cn("w-4 h-4 mr-1.5", refreshing && "animate-spin")} />
                {t("refresh")}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void handleCloseAll()}
                disabled={isShowcase || !!closing || connections.length === 0}
              >
                {t("closeAll")}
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

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {loading && connections.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">{t("loading")}</div>
          ) : connections.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">{t("empty")}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2.5 font-medium">{t("host")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("network")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("chains")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("rule")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("source")}</th>
                    <th className="px-3 py-2.5 font-medium text-right">{t("traffic")}</th>
                    <th className="px-3 py-2.5 font-medium text-right">{t("duration")}</th>
                    <th className="px-4 py-2.5 font-medium text-right">{t("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {connections.map((conn) => {
                    const host = connectionHost(conn);
                    const source = conn.metadata?.sourceIP
                      ? `${conn.metadata.sourceIP}${conn.metadata.sourcePort ? `:${conn.metadata.sourcePort}` : ""}`
                      : "-";
                    const ruleText = conn.rulePayload
                      ? `${conn.rule}(${conn.rulePayload})`
                      : conn.rule;
                    return (
                      <tr key={conn.id} className="border-b last:border-b-0 hover:bg-muted/30">
                        <td className="px-4 py-2.5 max-w-[260px]">
                          <div className="font-medium truncate" title={host.primary}>
                            {host.primary}
                          </div>
                          {host.secondary && (
                            <div className="text-xs text-muted-foreground truncate">
                              {host.secondary}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="text-[10px] font-normal uppercase">
                            {conn.metadata?.network || conn.metadata?.type || "-"}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 max-w-[220px]">
                          <span className="text-xs truncate block" title={(conn.chains ?? []).join(" → ")}>
                            {(conn.chains ?? []).join(" → ") || "-"}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 max-w-[190px]">
                          <span className="text-xs truncate block" title={ruleText}>
                            {ruleText || "-"}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                          {source}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap font-mono text-xs">
                          <div className="text-emerald-500">↑ {formatBytes(conn.upload)}</div>
                          <div className="text-sky-500">↓ {formatBytes(conn.download)}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap font-mono text-xs text-muted-foreground">
                          {formatConnectionAge(conn.start, nowMs)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                            disabled={isShowcase || !!closing}
                            onClick={() => void handleCloseOne(conn.id)}
                          >
                            {t("close")}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
