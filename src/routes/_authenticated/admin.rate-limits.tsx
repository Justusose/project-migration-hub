import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { adminGetRateLimits, adminResetRateLimit, type AdminRateLimitOverview } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/rate-limits")({
  head: () => ({
    meta: [
      { title: "Rate limits & abuse · Selliboo admin" },
      { name: "description", content: "Shared request limits, blocked callers and provider budgets." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: RateLimitsPage,
});

function RateLimitsPage() {
  const [data, setData] = useState<AdminRateLimitOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      setData(await adminGetRateLimits());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load rate limits.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function unblock(target: string) {
    if (reason.trim().length < 5) {
      toast.error("Add a short reason before unblocking.");
      return;
    }
    setBusy(true);
    try {
      const r = await adminResetRateLimit(target, reason.trim());
      toast.success(`Unblocked ${target} (${r.cleared} counters cleared).`);
      setSubject("");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not unblock.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminShell title="Rate limits & abuse" intro="Every server shares these counters. Blocks from the last 24 hours.">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader><CardTitle className="text-sm">Blocked requests (24h)</CardTitle></CardHeader>
          <CardContent className="text-2xl font-semibold">{data?.blocks.length ?? "—"}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-sm">Live counters</CardTitle></CardHeader>
          <CardContent className="text-2xl font-semibold">{data?.activeCounters ?? "—"}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-sm">By area</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {data && Object.keys(data.byPolicy).length === 0 ? <span className="text-sm text-muted-foreground">No blocks</span> : null}
            {Object.entries(data?.byPolicy ?? {}).map(([k, v]) => (
              <Badge key={k} variant="secondary">{k}: {v}</Badge>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader><CardTitle className="text-sm">Social provider budgets (this hour)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {(data?.providers ?? []).map((p) => (
            <div key={p.provider}>
              <div className="flex justify-between text-sm"><span className="capitalize">{p.provider}</span><span>{p.used} / {p.limit}</span></div>
              <Progress value={Math.min(100, (p.used / p.limit) * 100)} />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle className="text-sm">Unblock a caller</CardTitle></CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <Input placeholder="IP, user ID or shop link name" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <Input placeholder="Reason (recorded in activity log)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button disabled={busy || subject.trim().length < 3} onClick={() => void unblock(subject.trim())}>Unblock</Button>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle className="text-sm">Most-blocked callers</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted-foreground"><th className="py-1">Caller</th><th>Type</th><th>Area</th><th>Blocks</th><th /></tr></thead>
            <tbody>
              {(data?.topSubjects ?? []).map((t) => (
                <tr key={`${t.policy}-${t.scope}-${t.subject}`} className="border-t">
                  <td className="max-w-[240px] truncate py-1 font-mono text-xs">{t.subject}</td>
                  <td>{t.scope}</td><td>{t.policy}</td><td>{t.count}</td>
                  <td className="text-right"><Button size="sm" variant="outline" disabled={busy} onClick={() => void unblock(t.subject)}>Unblock</Button></td>
                </tr>
              ))}
              {data && data.topSubjects.length === 0 ? <tr><td colSpan={5} className="py-3 text-muted-foreground">Nobody has hit a limit in the last 24 hours.</td></tr> : null}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle className="text-sm">Recent blocks</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted-foreground"><th className="py-1">When</th><th>Area</th><th>Caller</th><th>Path</th><th>IP</th></tr></thead>
            <tbody>
              {(data?.blocks ?? []).map((b, i) => (
                <tr key={i} className="border-t">
                  <td className="py-1 whitespace-nowrap">{new Date(b.created_at).toLocaleString()}</td>
                  <td>{b.policy}</td>
                  <td className="max-w-[180px] truncate font-mono text-xs">{b.subject}</td>
                  <td className="max-w-[200px] truncate font-mono text-xs">{b.path}</td>
                  <td className="font-mono text-xs">{b.ip_address}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </AdminShell>
  );
}
