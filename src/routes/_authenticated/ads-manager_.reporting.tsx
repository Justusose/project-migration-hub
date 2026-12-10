import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, History } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { AdsReportingPanel } from "@/components/ads-reporting-panel";
import type { MetaAdAccountRecord } from "@/lib/meta-capabilities";
import { fetchMetaAdsWorkspace } from "@/lib/meta-sync";

export const Route = createFileRoute("/_authenticated/ads-manager_/reporting")({
  head: () => ({
    meta: [
      { title: "Ads Performance Reporting · selliboo" },
      {
        name: "description",
        content:
          "Evaluate verified Meta advertising spend, reach, clicks, CTR, CPC, CPM, leads, attributed purchases, and ROAS alongside Selliboo verified Paystack payments.",
      },
    ],
  }),
  component: AdsManagerReportingPage,
});

function AdsManagerReportingPage() {
  const [adAccounts, setAdAccounts] = useState<MetaAdAccountRecord[]>([]);

  useEffect(() => {
    void (async () => {
      const res = await fetchMetaAdsWorkspace();
      if (res.ok && res.data) {
        setAdAccounts(res.data.adAccounts);
      }
    })();
  }, []);

  const defaultAccount = adAccounts.find((a) => a.selected) ?? adAccounts[0];

  return (
    <AppShell
      title="Ads Performance Reporting"
      intro="Verified Meta Marketing API reporting across campaigns, ad sets, and ads, aligned to your Ad Account currency, timezone, attribution settings, and Selliboo verified Paystack settlements."
      inlineHeaderAction
      headerAction={
        <div className="flex items-center gap-2">
          <Link
            to="/ads-manager"
            aria-label="Back to Ads Manager"
            title="Back to Ads Manager"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] whitespace-nowrap shrink-0"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span className="hidden sm:inline">Ads Manager</span>
          </Link>
          <Link
            to="/ads-manager/audit"
            aria-label="Ad Spend Audit Log"
            title="Ad Spend Audit Log"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE]"
          >
            <History size={17} aria-hidden="true" />
          </Link>
        </div>
      }
    >
      <AdsReportingPanel adAccounts={adAccounts} initialAdAccountId={defaultAccount?.adAccountId} />
    </AppShell>
  );
}
