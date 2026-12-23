import { useEffect, useState, type ChangeEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bell,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Globe2,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { AuthenticatedImage } from "@/components/inbox-media";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import { SubaccountConnectModal } from "@/components/payments-modals";
import { ResilientImage } from "@/components/resilient-image";
import { WhatsAppTemplatesWorkspace } from "@/components/whatsapp-templates-workspace";
import { supabase } from "@/integrations/supabase/client";
import { clearRememberedAuthSession } from "@/lib/auth-session";
import { compressProductPhoto } from "@/lib/media-compression";
import type { MfaChallengeDetail } from "@/lib/mfa-security";
import { usePlatformPlans } from "@/lib/admin";
import { normalizePlanId, UNIFIED_PLAN_SPECS, type UnifiedPlanId } from "@/lib/plans";
import {
  deleteMyAccount,
  downloadBusinessExport,
  provisionStarterMetaTemplatesClient,
  saveSettingsSection,
  startBillingCheckout,
  startMetaOAuth,
  syncWhatsAppTemplates,
  uploadCatalogMedia,
  verifyBillingPayment,
  type ProvisionStarterChannelClientResult,
} from "@/lib/storefront-sync";
import {
  autoFixTemplateBody,
  bumpTemplateVersionName,
  computeStarterPackReadiness,
  explainMetaTemplateRejection,
  findStarterTemplateByName,
  formatVersionSuffixLabel,
  lintMetaTemplateDraft,
  type MetaTemplateTriggerKey,
} from "@/lib/meta-template-assistant";
import {
  createUtilityTemplateClient,
  fetchMetaOverview,
  fetchUtilityTemplatesWorkspace,
  type MetaConnectionsOverviewResponse,
  saveUtilityRuleClient,
  setConsentRecordClient,
  syncUtilityTemplatesClient,
  triggerSelfServeMetaDeletionClient,
  unlinkFacebookIdentityClient,
} from "@/lib/meta-sync";
import { evaluateMessengerUtilityTemplateEligibility } from "@/lib/messenger-utility";
import { extractPlaceholderIndices } from "@/lib/whatsapp-templates";
import { invalidateChannelRelatedQueries, refreshChannelsFast } from "@/lib/channel-cache-sync";
import {
  formatNaira,
  type BillingInvoice,
  type BillingWorkspaceState,
  type BusinessProfileSettings,
  type NotificationPreferences,
  type PaymentsSetupConfig,
  type PrivacyGovernanceConfig,
  type RegionPreferences,
  type TenantSettingsWorkspace,
  type WhatsAppTemplateDispatchRecord,
  type WhatsAppTemplateItem,
} from "@/lib/storefront-types";

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.readAsDataURL(file);
  });
}

/* -------------------------------------------------------------------------- */
/* 1. Business Profile Sub-Page                                               */
/* -------------------------------------------------------------------------- */
export function BusinessProfileSubPage({
  initialProfile,
  initialBizName,
  initialPhone,
  onSaved,
  onToast,
}: {
  initialProfile: BusinessProfileSettings;
  initialBizName: string;
  initialPhone: string;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [bizName, setBizName] = useState(initialBizName);
  const [phone, setPhone] = useState(initialPhone);
  const [draft, setDraft] = useState<BusinessProfileSettings>(initialProfile);
  const [newZone, setNewZone] = useState("");
  const [newFee, setNewFee] = useState("2500");
  const [newEta, setNewEta] = useState("Same day / 24h");
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [identityBusy, setIdentityBusy] = useState(false);
  const { data: metaOverview } = useQuery({
    queryKey: ["metaOverview"],
    queryFn: fetchMetaOverview,
  });

  async function handleLinkFacebookIdentity() {
    setIdentityBusy(true);
    try {
      const res = await startMetaOAuth("identity");
      if (!res.configured || !res.url) {
        onToast(res.error || "Facebook identity linking requires META_APP_ID on the server.");
        return;
      }
      const popup = window.open(res.url, "selliboo_fb_identity", "width=600,height=720");
      if (!popup && window.self === window.top) {
        window.location.assign(res.url);
        return;
      }
      const watch = window.setInterval(() => {
        if (!popup || popup.closed) {
          window.clearInterval(watch);
          setIdentityBusy(false);
          void refreshChannelsFast(qc);
        }
      }, 600);
    } catch {
      setIdentityBusy(false);
      onToast("Could not start Facebook identity linking.");
    }
  }

  async function handleUnlinkFacebookIdentity() {
    const prevOverview = qc.getQueryData<MetaConnectionsOverviewResponse>(["metaOverview"]);
    qc.setQueryData<MetaConnectionsOverviewResponse | undefined>(["metaOverview"], (cur) =>
      cur ? { ...cur, linkedIdentity: null } : cur,
    );
    setIdentityBusy(true);
    try {
      const res = await unlinkFacebookIdentityClient();
      if (!res.ok) {
        if (prevOverview !== undefined) {
          qc.setQueryData(["metaOverview"], prevOverview);
        }
        onToast(res.error || "Could not unlink Facebook identity.");
        return;
      }
      invalidateChannelRelatedQueries(qc);
      onToast("Facebook account unlinked from your Selliboo profile.");
    } catch {
      if (prevOverview !== undefined) {
        qc.setQueryData(["metaOverview"], prevOverview);
      }
      onToast("Could not unlink Facebook identity.");
    } finally {
      setIdentityBusy(false);
    }
  }

  useEffect(() => {
    setBizName(initialBizName);
    setPhone(initialPhone);
  }, [initialBizName, initialPhone]);

  useEffect(() => {
    setDraft(initialProfile);
  }, [initialProfile]);

  async function handleLogoSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      onToast("Choose a PNG, JPG, or WebP logo image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      onToast("Logo must be under 5 MB.");
      return;
    }
    setUploadingLogo(true);
    try {
      let mimeType = file.type || "image/png";
      let base64Data = "";
      try {
        const compressed = await compressProductPhoto(file);
        mimeType = compressed.mimeType;
        base64Data = compressed.base64Data;
      } catch {
        base64Data = await fileToBase64(file);
      }
      const up = await uploadCatalogMedia({
        kind: "image",
        mimeType,
        base64Data,
        label: "Business logo",
      });
      if (up.error || !up.item?.url) {
        onToast(up.error || "Could not upload logo.");
        return;
      }
      const nextDraft: BusinessProfileSettings = { ...draft, logoUrl: up.item.url };
      setDraft(nextDraft);
      const saved = await saveSettingsSection({ section: "businessProfile", data: nextDraft });
      if (saved.settings) {
        onSaved(saved.settings);
        onToast("Logo uploaded and live on your storefront.");
      } else {
        onToast("Logo uploaded — click Save business profile to keep it.");
      }
    } finally {
      setUploadingLogo(false);
    }
  }

  function applyWeekdayPreset() {
    setDraft((prev) => ({
      ...prev,
      hours: prev.hours.map((h) =>
        h.day === "Sun" ? { ...h, open: false } : { ...h, open: true, from: "08:30", to: "18:30" },
      ),
    }));
  }

  function addDeliveryArea() {
    const zone = newZone.trim();
    if (!zone) {
      onToast("Enter a delivery area name.");
      return;
    }
    const feeNum = Math.max(0, Math.round(Number(newFee) || 0));
    setDraft((prev) => ({
      ...prev,
      deliveryAreas: [
        ...prev.deliveryAreas,
        {
          id: `zone_${Date.now()}`,
          zone,
          fee: feeNum,
          eta: newEta.trim() || "24h",
        },
      ],
    }));
    setNewZone("");
  }

  async function handleSave() {
    if (!bizName.trim()) {
      onToast("Enter your business name.");
      return;
    }
    setSaving(true);
    try {
      const { data: u } = await supabase.auth.getUser();
      if (u.user) {
        const { error: pErr } = await supabase
          .from("profiles")
          .update({ business_name: bizName.trim(), phone: phone.trim() })
          .eq("id", u.user.id);
        if (pErr) {
          onToast("Could not update profile: " + pErr.message);
          return;
        }
      }

      const res = await saveSettingsSection({ section: "businessProfile", data: draft });
      if (res.error || !res.settings) {
        onToast(res.error || "Could not save business profile.");
        return;
      }
      onSaved(res.settings);
      await qc.invalidateQueries({ queryKey: ["profile"] });
      await qc.invalidateQueries({ queryKey: ["tenantChannels"] });
      onToast("Business profile saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Core Identity & Logo */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <h2 className="text-lg font-bold text-[#16132B]">Business identity</h2>
        <p className="mt-1 text-sm text-[#524E6E]">
          Shown on your storefront, Paystack receipts, and customer WhatsApp replies.
        </p>

        <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[#E5E2F5] bg-[#F7F6FC]">
            {draft.logoUrl ? (
              draft.logoUrl.startsWith("/api/inbox/media/") ? (
                <AuthenticatedImage
                  url={draft.logoUrl}
                  alt={`${bizName || "Business"} logo`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <ResilientImage
                  src={draft.logoUrl}
                  alt={`${bizName || "Business"} logo`}
                  fallback={<Building2 size={28} className="text-[#524E6E]" aria-hidden="true" />}
                  className="h-full w-full object-cover"
                />
              )
            ) : (
              <Building2 size={28} className="text-[#524E6E]" aria-hidden="true" />
            )}
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]">
                <Upload size={15} aria-hidden="true" />
                <span>{uploadingLogo ? "Uploading…" : "Upload logo"}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => void handleLogoSelect(e)}
                  className="sr-only"
                />
              </label>
              {draft.logoUrl && (
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, logoUrl: "" }))}
                  className="min-h-[40px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318]"
                >
                  Remove
                </button>
              )}
            </div>
            <p className="text-xs text-[#524E6E]">Square PNG, JPG, or WebP up to 5 MB.</p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="bp-name" className="block text-sm font-semibold text-[#16132B]">
              Business name
            </label>
            <input
              id="bp-name"
              type="text"
              value={bizName}
              onChange={(e) => setBizName(e.target.value)}
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="bp-phone" className="block text-sm font-semibold text-[#16132B]">
              Primary WhatsApp number
            </label>
            <input
              id="bp-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. 0803 123 4567"
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="bp-city" className="block text-sm font-semibold text-[#16132B]">
              City / State
            </label>
            <input
              id="bp-city"
              type="text"
              value={draft.city}
              onChange={(e) => setDraft((prev) => ({ ...prev, city: e.target.value }))}
              placeholder="e.g. Lagos, Abuja, Port Harcourt"
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm"
            />
          </div>
          <div>
            <label htmlFor="bp-tagline" className="block text-sm font-semibold text-[#16132B]">
              Short tagline
            </label>
            <input
              id="bp-tagline"
              type="text"
              value={draft.tagline}
              onChange={(e) => setDraft((prev) => ({ ...prev, tagline: e.target.value }))}
              placeholder="e.g. Same-day Lagos delivery on skincare & wellness"
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Business Hours */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Opening hours</h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Customers and suggested replies use these hours to set reply expectations.
            </p>
          </div>
          <button
            type="button"
            onClick={applyWeekdayPreset}
            className="min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            Set Mon–Sat 08:30–18:30
          </button>
        </div>

        <div className="mt-4 divide-y divide-[#F2EEFE]">
          {draft.hours.map((row, idx) => (
            <div key={row.day} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex items-center gap-3 min-w-[140px]">
                <input
                  id={`hr-${row.day}`}
                  type="checkbox"
                  checked={row.open}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      hours: prev.hours.map((h, i) =>
                        i === idx ? { ...h, open: e.target.checked } : h,
                      ),
                    }))
                  }
                  className="h-4 w-4 accent-[#6039F5]"
                />
                <label
                  htmlFor={`hr-${row.day}`}
                  className="text-sm font-semibold text-[#16132B] w-10"
                >
                  {row.day}
                </label>
                <span className="text-xs text-[#524E6E]">{row.open ? "Open" : "Closed"}</span>
              </div>

              {row.open && (
                <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                  <input
                    type="time"
                    value={row.from}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        hours: prev.hours.map((h, i) =>
                          i === idx ? { ...h, from: e.target.value } : h,
                        ),
                      }))
                    }
                    className="min-h-[38px] rounded-lg border border-[#C6C0DE] px-2.5 text-xs"
                  />
                  <span className="text-[#524E6E]">to</span>
                  <input
                    type="time"
                    value={row.to}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        hours: prev.hours.map((h, i) =>
                          i === idx ? { ...h, to: e.target.value } : h,
                        ),
                      }))
                    }
                    className="min-h-[38px] rounded-lg border border-[#C6C0DE] px-2.5 text-xs"
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Delivery Areas */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <h2 className="text-lg font-bold text-[#16132B]">Delivery areas & fees</h2>
        <p className="mt-1 text-sm text-[#524E6E]">
          Keep your shipping zones clear for your storefront and quick replies.
        </p>

        <div className="mt-4 divide-y divide-[#F2EEFE] border-t border-[#F2EEFE]">
          {draft.deliveryAreas.length === 0 && (
            <p className="py-4 text-sm text-[#524E6E]">No delivery areas added yet.</p>
          )}
          {draft.deliveryAreas.map((area) => (
            <div key={area.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <p className="text-sm font-semibold text-[#16132B]">{area.zone}</p>
                <p className="text-xs text-[#524E6E] tabular-nums">
                  {formatNaira(area.fee)} · {area.eta}
                </p>
              </div>
              <button
                type="button"
                aria-label={`Remove ${area.zone}`}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    deliveryAreas: prev.deliveryAreas.filter((a) => a.id !== area.id),
                  }))
                }
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#E5B8B2] px-2.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
              >
                <Trash2 size={13} />
                <span>Remove</span>
              </button>
            </div>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
          <input
            type="text"
            placeholder="Zone name (e.g. Lekki Phase 1)"
            value={newZone}
            onChange={(e) => setNewZone(e.target.value)}
            className="sm:col-span-5 min-h-[42px] rounded-lg border border-[#7A7499] px-3 text-sm"
          />
          <input
            type="number"
            min={0}
            placeholder="Fee (₦)"
            value={newFee}
            onChange={(e) => setNewFee(e.target.value)}
            className="sm:col-span-3 min-h-[42px] rounded-lg border border-[#7A7499] px-3 text-sm tabular-nums"
          />
          <input
            type="text"
            placeholder="ETA (e.g. 24h)"
            value={newEta}
            onChange={(e) => setNewEta(e.target.value)}
            className="sm:col-span-2 min-h-[42px] rounded-lg border border-[#7A7499] px-3 text-sm"
          />
          <button
            type="button"
            onClick={addDeliveryArea}
            className="sm:col-span-2 inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            <Plus size={15} />
            <span>Add</span>
          </button>
        </div>
      </div>

      {/* Linked Facebook Identity (M10) */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Linked Facebook Identity</h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Optional <code className="font-mono text-xs">public_profile</code> account association.
              Selliboo manages sign-in with your own workspace email and does not request Meta{" "}
              <code className="font-mono text-xs">email</code> permission.
            </p>
          </div>
          {metaOverview?.linkedIdentity ? (
            <button
              type="button"
              disabled={identityBusy}
              onClick={() => void handleUnlinkFacebookIdentity()}
              className="min-h-[40px] shrink-0 rounded-lg border border-[#E5B8B2] bg-white px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
            >
              {identityBusy ? "Updating…" : "Unlink Facebook"}
            </button>
          ) : (
            <button
              type="button"
              disabled={identityBusy}
              onClick={() => void handleLinkFacebookIdentity()}
              className="min-h-[40px] shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
            >
              {identityBusy ? "Connecting…" : "Link Facebook Account"}
            </button>
          )}
        </div>

        {metaOverview?.linkedIdentity && (
          <div className="mt-4 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs space-y-1">
            <p className="font-semibold text-[#16132B]">
              Connected as {metaOverview.linkedIdentity.displayName} (FB ID:{" "}
              <span className="font-mono">{metaOverview.linkedIdentity.metaUserId}</span>)
            </p>
            <p className="text-[#524E6E]">
              Linked with Facebook <code className="font-mono">public_profile</code> only. Your
              Selliboo account email stays managed independently.
            </p>
          </div>
        )}
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="min-h-[44px] rounded-lg bg-[#6039F5] px-6 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save business profile"}
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Payments Setup Sub-Page                                                 */
/* -------------------------------------------------------------------------- */
export function PaymentsSetupSubPage({
  initialPayments,
  businessName = "",
  paystackConfigured,
  onSaved,
  onRefresh,
  onToast,
}: {
  initialPayments: PaymentsSetupConfig;
  businessName?: string;
  paystackConfigured: boolean;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onRefresh?: () => void;
  onToast: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<PaymentsSetupConfig>(initialPayments);
  const [saving, setSaving] = useState(false);
  const [subaccountModalOpen, setSubaccountModalOpen] = useState(false);

  useEffect(() => {
    setDraft(initialPayments);
  }, [initialPayments]);

  async function handleSave() {
    setSaving(true);
    try {
      const res = await saveSettingsSection({ section: "payments", data: draft });
      if (res.error || !res.settings) {
        onToast(res.error || "Could not save payment settings.");
        return;
      }
      onSaved(res.settings);
      onToast("Payment & payout details saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <CreditCard size={20} aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-[#16132B]">Paystack Checkout</h2>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                {paystackConfigured ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#4C26DC]">
                    <CheckCircle2 size={14} />
                    <span>Live & active</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8A5300]">
                    <AlertTriangle size={14} />
                    <span>Server key missing</span>
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                Powers card, bank transfer, and USSD payment links sent from your storefront and
                Inbox.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[#F2EEFE] pt-5 sm:grid-cols-2">
          <div>
            <label htmlFor="pay-curr" className="block text-sm font-semibold text-[#16132B]">
              Checkout currency
            </label>
            <select
              id="pay-curr"
              value={draft.checkoutCurrency}
              disabled={draft.verificationStatus === "verified"}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  checkoutCurrency: e.target.value as PaymentsSetupConfig["checkoutCurrency"],
                }))
              }
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
            >
              <option value="NGN">NGN (Nigerian Naira)</option>
              <option value="GHS">GHS (Ghanaian Cedi)</option>
              <option value="KES">KES (Kenyan Shilling)</option>
              <option value="ZAR">ZAR (South African Rand)</option>
              <option value="USD">USD (US Dollar)</option>
            </select>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-[#16132B]">Auto-send payment receipts</p>
              <p className="text-xs text-[#524E6E]">
                Confirm immediately when Paystack matches payment.
              </p>
            </div>
            <input
              type="checkbox"
              checked={draft.autoSendReceipt}
              onChange={(e) => setDraft((prev) => ({ ...prev, autoSendReceipt: e.target.checked }))}
              className="h-5 w-5 accent-[#6039F5]"
            />
          </div>
        </div>
      </div>

      {/* Verified payout destination is managed only through the protected Payments flow. */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-bold text-[#16132B]">Settlement & payout bank account</h2>
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
              draft.verificationStatus === "verified"
                ? "bg-[#EAF7EF] text-[#267A45]"
                : "bg-[#FFF8EA] text-[#8A5300]"
            }`}
          >
            {draft.verificationStatus === "verified"
              ? "Paystack verified"
              : "Verification required"}
          </span>
        </div>
        <p className="mt-1 text-sm text-[#524E6E]">
          Online checkout stays disabled until Paystack verifies the active settlement destination.
        </p>

        <div className="mt-5 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 text-sm">
          <p className="font-semibold text-[#16132B]">
            {draft.bankName || "No verified payout bank"}
            {draft.accountNumber ? ` · ••••••${draft.accountNumber.slice(-4)}` : ""}
          </p>
          <p className="mt-1 text-[#524E6E]">{draft.accountName || "No verified account name"}</p>
          {draft.subaccountCode && (
            <p className="mt-1 font-mono text-xs text-[#524E6E]">{draft.subaccountCode}</p>
          )}
          <p className="mt-3 text-xs leading-relaxed text-[#524E6E]">
            Bank, business-name, and subaccount changes require your password and a successful live
            Paystack ownership check. A security notification is recorded after every change.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSubaccountModalOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC]"
            >
              <Shield size={14} />
              <span>
                {draft.verificationStatus === "verified"
                  ? "Update payout bank account"
                  : "Add payout bank account"}
              </span>
            </button>
            <Link
              to="/payments"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
            >
              <ExternalLink size={14} />
              <span>View settlements & history</span>
            </Link>
          </div>
        </div>

        <div className="mt-4">
          <label htmlFor="pay-sched" className="block text-sm font-semibold text-[#16132B]">
            Payout schedule
          </label>
          <select
            id="pay-sched"
            value={draft.payoutSchedule}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                payoutSchedule: e.target.value as PaymentsSetupConfig["payoutSchedule"],
              }))
            }
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm sm:max-w-sm"
          >
            <option value="daily">Daily automatic payout (T+1)</option>
            <option value="weekly">Weekly payout (Fridays)</option>
            <option value="manual">Manual settlement request</option>
          </select>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[44px] rounded-lg bg-[#6039F5] px-6 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save payment preferences"}
          </button>
        </div>
      </div>

      <SubaccountConnectModal
        open={subaccountModalOpen}
        onClose={() => setSubaccountModalOpen(false)}
        businessName={businessName || "selliboo Store"}
        currentPayments={draft}
        paystackConfigured={paystackConfigured}
        onConnected={() => {
          onRefresh?.();
        }}
        onToast={onToast}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Message Templates Sub-Page                                              */
/* -------------------------------------------------------------------------- */
export function TemplatesSubPage({
  initialTemplates,
  initialDispatches = [],
  initialAutoSubmit = true,
  onSaved,
  onToast,
}: {
  initialTemplates: WhatsAppTemplateItem[];
  initialDispatches?: WhatsAppTemplateDispatchRecord[] | undefined;
  initialAutoSubmit?: boolean | undefined;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();

  // M05 Messenger Utility Templates & Consent Ledger
  const { data: utilityData } = useQuery({
    queryKey: ["metaUtilityWorkspace"],
    queryFn: async () => {
      const res = await fetchUtilityTemplatesWorkspace();
      return res.ok ? res.data : null;
    },
  });
  const [utilName, setUtilName] = useState("");
  const [utilBody, setUtilBody] = useState("");
  const [utilSaving, setUtilSaving] = useState(false);
  const [utilSyncing, setUtilSyncing] = useState(false);
  const [utilProvisioning, setUtilProvisioning] = useState(false);
  const [utilPermissionNotice, setUtilPermissionNotice] =
    useState<ProvisionStarterChannelClientResult["permissionIssue"]>();
  const [consentContact, setConsentContact] = useState("");
  const [consentChannel, setConsentChannel] = useState<"messenger" | "whatsapp" | "instagram">(
    "messenger",
  );
  const [consentGranted, setConsentGranted] = useState(true);

  const messengerReadiness = computeStarterPackReadiness({
    channel: "messenger",
    existing: (utilityData?.templates ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status,
      rejectionReason: t.rejectionReason,
      metaTemplateId: t.metaTemplateId,
    })),
  });

  const utilIndices = extractPlaceholderIndices(utilBody);
  const utilDraftLint =
    utilName.trim() || utilBody.trim()
      ? lintMetaTemplateDraft({
          platform: "messenger",
          name: utilName,
          category: "UTILITY",
          bodyText: utilBody,
          exampleValues: utilIndices.map((idx) => `Sample ${idx}`),
        })
      : null;

  async function handleProvisionMessengerStarterPack(opts?: {
    templateKeys?: MetaTemplateTriggerKey[];
    retryRejected?: boolean;
  }) {
    setUtilProvisioning(true);
    try {
      const res = await provisionStarterMetaTemplatesClient({
        channels: ["messenger"],
        ...opts,
      });
      if (res.error) {
        onToast(res.error);
        return;
      }
      const msgResult = res.channels?.messenger;
      setUtilPermissionNotice(msgResult?.permissionIssue);
      await qc.invalidateQueries({ queryKey: ["metaUtilityWorkspace"] });
      if (msgResult?.permissionIssue) {
        onToast("Reconnect Facebook Page to grant Messenger utility template permissions.");
      } else {
        onToast(res.summary || "Messenger starter utility templates submitted for Meta review.");
      }
    } finally {
      setUtilProvisioning(false);
    }
  }

  async function handleSyncUtilityTemplates() {
    setUtilSyncing(true);
    try {
      const res = await syncUtilityTemplatesClient();
      if (!res.ok) {
        onToast(res.error || "Could not sync Messenger utility templates from Meta.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaUtilityWorkspace"] });
      onToast(
        res.data?.message ||
          `Synchronized ${res.data?.count ?? 0} Messenger template(s) from Meta.`,
      );
    } finally {
      setUtilSyncing(false);
    }
  }

  async function handleCreateUtilityTemplate(sample?: {
    name: string;
    bodyText: string;
    exampleValues: string[];
    buttonLabel?: string;
    buttonUrlPattern?: string;
  }) {
    const name = sample ? sample.name : utilName.trim();
    const bodyText = sample ? sample.bodyText : utilBody.trim();
    if (!name || !bodyText) {
      onToast("Enter a Messenger utility template name and non-promotional message body.");
      return;
    }
    setUtilSaving(true);
    try {
      const res = await createUtilityTemplateClient({
        name,
        bodyText,
        exampleValues: sample?.exampleValues ?? ["Sample Value"],
        ...(sample?.buttonLabel ? { buttonLabel: sample.buttonLabel } : {}),
        ...(sample?.buttonUrlPattern ? { buttonUrlPattern: sample.buttonUrlPattern } : {}),
        source: sample ? "library" : "custom",
      });
      if (!res.ok) {
        onToast(res.error || "Utility template rejected — keep copy strictly non-promotional.");
        return;
      }
      if (!sample) {
        setUtilName("");
        setUtilBody("");
      }
      await qc.invalidateQueries({ queryKey: ["metaUtilityWorkspace"] });
      onToast(`Messenger utility template "${res.data?.template.name}" saved.`);
    } finally {
      setUtilSaving(false);
    }
  }

  async function handleToggleUtilityRule(
    trigger: "order_confirmed" | "payment_confirmed" | "dispatch_started" | "delivered",
    enabled: boolean,
    templateName: string,
  ) {
    const res = await saveUtilityRuleClient({
      trigger,
      provider: "messenger",
      templateName,
      enabled,
    });
    if (!res.ok) {
      onToast(res.error || "Could not save lifecycle notification rule.");
      return;
    }
    await qc.invalidateQueries({ queryKey: ["metaUtilityWorkspace"] });
    onToast(`Lifecycle rule updated (${trigger.replace(/_/g, " ")}).`);
  }

  async function handleSaveConsent() {
    if (!consentContact.trim()) {
      onToast("Enter a customer phone, PSID, or @handle.");
      return;
    }
    const res = await setConsentRecordClient({
      channel: consentChannel,
      contactKey: consentContact.trim(),
      purpose: "transactional_utility",
      granted: consentGranted,
    });
    if (!res.ok) {
      onToast(res.error || "Could not record consent preference.");
      return;
    }
    setConsentContact("");
    await qc.invalidateQueries({ queryKey: ["metaUtilityWorkspace"] });
    onToast("Messaging consent ledger updated.");
  }

  return (
    <div className="space-y-6">
      <WhatsAppTemplatesWorkspace
        initialTemplates={initialTemplates}
        initialDispatches={initialDispatches}
        initialAutoSubmit={initialAutoSubmit}
        onSaved={onSaved}
        onToast={onToast}
      />

      {/* M05: Messenger Utility Templates, Lifecycle Triggers & Consent Ledger */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">
              Messenger Utility Templates &amp; Order Triggers
            </h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Only remotely verified, Meta-approved, non-promotional Utility templates can send
              outside the 24-hour Messenger window. Requires{" "}
              <span className="font-mono text-xs text-[#16132B]">page_utility_messaging</span>.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              type="button"
              disabled={utilSyncing}
              onClick={() => void handleSyncUtilityTemplates()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:border-[#6039F5] disabled:opacity-60"
            >
              <RefreshCw size={13} className={utilSyncing ? "animate-spin" : ""} aria-hidden="true" />
              <span>{utilSyncing ? "Syncing…" : "Sync from Meta"}</span>
            </button>
            <button
              type="button"
              disabled={utilProvisioning}
              onClick={() => void handleProvisionMessengerStarterPack()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#4C26DC] disabled:opacity-60"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>
                {utilProvisioning
                  ? "Submitting…"
                  : messengerReadiness.missingCount > 0
                    ? `Submit ${messengerReadiness.missingCount} missing`
                    : "Check starter pack"}
              </span>
            </button>
          </div>
        </div>

        {/* Messenger Starter Pack Readiness */}
        <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#16132B]">Messenger starter pack readiness</span>
            <span className="tabular-nums text-[#524E6E]">
              <span className="font-semibold text-[#15803D]">
                {messengerReadiness.approvedCount}/{messengerReadiness.total} approved
              </span>
              <span aria-hidden="true"> · </span>
              <span className="text-[#92400E]">{messengerReadiness.pendingCount} pending</span>
              <span aria-hidden="true"> · </span>
              <span className="text-[#B42318]">{messengerReadiness.needsFixCount} needs fix</span>
              <span aria-hidden="true"> · </span>
              <span>{messengerReadiness.missingCount} missing</span>
            </span>
          </div>

          {utilPermissionNotice && (
            <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#B42318] space-y-2">
              <p className="font-semibold">{utilPermissionNotice.guidance.headline}</p>
              <p className="text-[#7F1D1D]">{utilPermissionNotice.guidance.explanation}</p>
              <Link
                to="/settings"
                search={{ tab: "channels" }}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[#B42318] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF2F2]"
              >
                Reconnect Facebook Page
              </Link>
            </div>
          )}

          <div className="divide-y divide-[#E5E2F5] rounded-lg border border-[#E5E2F5] bg-white">
            {messengerReadiness.rows.map((row) => {
              const label =
                row.state === "approved"
                  ? "Approved"
                  : row.state === "pending"
                    ? "Pending Meta review"
                    : row.state === "rejected" || row.state === "paused"
                      ? "Needs fix"
                      : "Not submitted";
              const tone =
                row.state === "approved"
                  ? "text-[#15803D]"
                  : row.state === "pending"
                    ? "text-[#92400E]"
                    : row.state === "rejected" || row.state === "paused"
                      ? "text-[#B42318]"
                      : "text-[#524E6E]";
              return (
                <div
                  key={row.definition.key}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-[#16132B]">{row.definition.label}</span>
                    <span aria-hidden="true" className="mx-1.5 text-[#948FB3]">
                      ·
                    </span>
                    <span className="font-mono text-[11px] text-[#524E6E]">
                      {row.matchedName || row.definition.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className={`font-semibold ${tone}`}>{label}</span>
                    {(row.state === "rejected" || row.state === "paused") && (
                      <button
                        type="button"
                        disabled={utilProvisioning}
                        onClick={() =>
                          void handleProvisionMessengerStarterPack({
                            templateKeys: [row.definition.key],
                            retryRejected: true,
                          })
                        }
                        className="min-h-[30px] rounded-md border border-[#C6C0DE] bg-white px-2.5 font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                      >
                        Resubmit {formatVersionSuffixLabel(row.matchedName || row.definition.name)}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Meta Library Presets */}
        {utilityData && utilityData.librarySamples.length > 0 && (
          <div className="space-y-2 border-t border-[#F2EEFE] pt-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
              Adopt Meta Utility Library Preset
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {utilityData.librarySamples.map((sample) => (
                <div
                  key={sample.name}
                  className="flex flex-col justify-between rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs space-y-2"
                >
                  <div>
                    <p className="font-bold text-[#16132B]">
                      {sample.label || sample.name.replace(/_/g, " ")}
                    </p>
                    <p className="mt-1 text-[#28234A] leading-relaxed">{sample.bodyText}</p>
                  </div>
                  <button
                    type="button"
                    disabled={utilSaving}
                    onClick={() => void handleCreateUtilityTemplate(sample)}
                    className="self-start rounded-lg border border-[#C6C0DE] bg-white px-3 py-1.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                  >
                    + Adopt template
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Custom Non-Promotional Utility Template */}
        <div className="space-y-3 border-t border-[#F2EEFE] pt-4">
          <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
            Create Custom Messenger Utility Template ({utilityData?.templates.length ?? 0} saved)
          </p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <input
              type="text"
              placeholder="template_key (e.g. dispatch_eta)"
              value={utilName}
              onChange={(e) =>
                setUtilName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))
              }
              className="min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
            />
            <input
              type="text"
              placeholder="Hi {{1}}, order #{{2}} is now out for delivery."
              value={utilBody}
              onChange={(e) => setUtilBody(e.target.value)}
              className="sm:col-span-2 min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-xs"
            />
          </div>
          {utilDraftLint && utilDraftLint.issues.length > 0 && (
            <div
              className={`rounded-lg border p-3 text-xs space-y-1.5 ${
                utilDraftLint.errorCount > 0
                  ? "border-[#FECACA] bg-[#FEF2F2] text-[#7F1D1D]"
                  : "border-[#FDE68A] bg-[#FFFBEB] text-[#78350F]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {utilDraftLint.errorCount > 0
                    ? "Fix these before submitting to Meta:"
                    : "Review suggestions:"}
                </span>
                {utilDraftLint.issues.some(
                  (i) =>
                    i.code === "leading_variable" ||
                    i.code === "trailing_variable" ||
                    i.code === "adjacent_variables",
                ) && (
                  <button
                    type="button"
                    onClick={() => setUtilBody((prev) => autoFixTemplateBody(prev))}
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[#C6C0DE] bg-white px-2.5 text-[11px] font-semibold text-[#16132B]"
                  >
                    <Wrench size={11} aria-hidden="true" />
                    <span>Fix formatting</span>
                  </button>
                )}
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                {utilDraftLint.issues.map((issue, i) => (
                  <li key={`${issue.code}-${i}`}>
                    <span className="font-semibold">{issue.message}</span> {issue.suggestion}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end">
            <button
              type="button"
              disabled={utilSaving || Boolean(utilDraftLint && !utilDraftLint.canSubmit)}
              onClick={() => void handleCreateUtilityTemplate()}
              className="min-h-[40px] rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#4C26DC] disabled:opacity-50"
            >
              {utilSaving ? "Saving…" : "Save Utility Template"}
            </button>
          </div>
        </div>

        {/* Lifecycle Triggers */}
        {utilityData && utilityData.rules.length > 0 && (
          <div className="space-y-2 border-t border-[#F2EEFE] pt-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
              Automated Transactional Triggers
            </p>
            <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
              {utilityData.rules.map((rule) => (
                <label
                  key={rule.trigger}
                  className="flex cursor-pointer items-center justify-between px-3.5 py-2.5 text-xs"
                >
                  <div>
                    <span className="font-semibold text-[#16132B] capitalize">
                      {rule.trigger.replace(/_/g, " ")}
                    </span>
                    <span className="ml-2 font-mono text-[#524E6E]">→ {rule.templateName}</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) =>
                      void handleToggleUtilityRule(
                        rule.trigger,
                        e.target.checked,
                        rule.templateName,
                      )
                    }
                    className="h-4 w-4 accent-[#6039F5]"
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Consent & Opt-Out Ledger */}
        <div className="space-y-2.5 border-t border-[#F2EEFE] pt-4">
          <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
            Customer Utility Opt-In / Opt-Out Ledger ({utilityData?.consents.length ?? 0})
          </p>
          <div className="flex flex-wrap gap-2">
            <select
              value={consentChannel}
              onChange={(e) =>
                setConsentChannel(e.target.value as "messenger" | "whatsapp" | "instagram")
              }
              className="min-h-[38px] rounded-lg border border-[#7A7499] bg-white px-2.5 text-xs"
            >
              <option value="messenger">Messenger</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="instagram">Instagram</option>
            </select>
            <input
              type="text"
              placeholder="Customer name, @handle, or phone"
              value={consentContact}
              onChange={(e) => setConsentContact(e.target.value)}
              className="flex-1 min-w-[160px] min-h-[38px] rounded-lg border border-[#7A7499] px-3 text-xs"
            />
            <select
              value={consentGranted ? "granted" : "revoked"}
              onChange={(e) => setConsentGranted(e.target.value === "granted")}
              className="min-h-[38px] rounded-lg border border-[#7A7499] bg-white px-2.5 text-xs"
            >
              <option value="granted">Opted In (Utility OK)</option>
              <option value="revoked">Opted Out (Blocked)</option>
            </select>
            <button
              type="button"
              onClick={() => void handleSaveConsent()}
              className="min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
            >
              Record
            </button>
          </div>
        </div>

        {/* Saved Messenger Utility Templates */}
        {utilityData && utilityData.templates.length > 0 && (
          <div className="space-y-2 border-t border-[#F2EEFE] pt-4">
            <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
              Saved Messenger Utility Templates ({utilityData.templates.length})
            </p>
            <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
              {utilityData.templates.map((tpl) => {
                const elig = evaluateMessengerUtilityTemplateEligibility({ template: tpl });
                const statusTone =
                  tpl.status === "APPROVED" && elig.eligible
                    ? "text-[#065F46]"
                    : tpl.status === "PENDING" || tpl.status === "IN_APPEAL"
                      ? "text-[#92400E]"
                      : "text-[#B42318]";
                return (
                  <div key={tpl.id} className="px-3.5 py-2.5 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-[#16132B]">{tpl.name}</span>
                        <span className="text-[#524E6E]">{tpl.language}</span>
                      </div>
                      <span className={`font-semibold ${statusTone}`}>
                        {tpl.status}
                        {tpl.metaTemplateId
                          ? ` · Meta ID ${tpl.metaTemplateId}`
                          : " · Unverified local"}
                      </span>
                    </div>
                    <p className="text-[#28234A]">{tpl.bodyText}</p>
                    {(tpl.rejectionReason || (!elig.eligible && tpl.status !== "APPROVED")) && (() => {
                      const guide = explainMetaTemplateRejection(
                        tpl.rejectionReason || (!elig.eligible ? elig.reason : "Template is not eligible for live send."),
                      );
                      return (
                        <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-2.5 text-[11px] text-[#7F1D1D] space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[#B42318]">{guide.headline}</span>
                            {guide.requiresReconnect ? (
                              <Link
                                to="/settings"
                                search={{ tab: "channels" }}
                                className="inline-flex min-h-[28px] items-center rounded border border-[#B42318] bg-white px-2 font-semibold text-[#B42318]"
                              >
                                Reconnect
                              </Link>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  const matched = findStarterTemplateByName(tpl.name);
                                  setUtilName(bumpTemplateVersionName(tpl.name));
                                  setUtilBody(
                                    matched ? matched.strictBodyText : autoFixTemplateBody(tpl.bodyText),
                                  );
                                  onToast("Loaded stricter Utility copy as a new version above — review and save to resubmit.");
                                }}
                                className="inline-flex min-h-[28px] items-center gap-1 rounded border border-[#C6C0DE] bg-white px-2 font-semibold text-[#16132B]"
                              >
                                <Wrench size={11} aria-hidden="true" />
                                <span>Resubmit as {formatVersionSuffixLabel(tpl.name)}</span>
                              </button>
                            )}
                          </div>
                          <p>{guide.explanation}</p>
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Messenger Utility Dispatch History & Policy Decisions */}
        {utilityData &&
          ((utilityData.dispatches && utilityData.dispatches.length > 0) ||
            (utilityData.policyDecisions && utilityData.policyDecisions.length > 0)) && (
            <div className="grid grid-cols-1 gap-4 border-t border-[#F2EEFE] pt-4 lg:grid-cols-2">
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                  Notification Delivery History ({utilityData.dispatches?.length ?? 0})
                </p>
                <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
                  {(utilityData.dispatches ?? []).slice(0, 8).map((d) => {
                    const statusLabel =
                      d.deliveryStatus === "read"
                        ? "Read (webhook)"
                        : d.deliveryStatus === "delivered"
                          ? "Delivered (webhook)"
                          : d.deliveryStatus === "accepted"
                            ? "Accepted by Meta (awaiting webhook)"
                            : d.deliveryStatus === "failed"
                              ? "Failed"
                              : "Blocked";
                    const statusCls =
                      d.deliveryStatus === "delivered" || d.deliveryStatus === "read"
                        ? "text-[#065F46]"
                        : d.deliveryStatus === "accepted"
                          ? "text-[#4C26DC]"
                          : "text-[#B42318]";
                    return (
                      <div key={d.id} className="px-3 py-2 text-xs space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#16132B]">
                            {d.customerName} · {d.templateName}
                          </span>
                          <span className={`font-semibold ${statusCls}`}>{statusLabel}</span>
                        </div>
                        <p className="font-mono text-[11px] text-[#524E6E]">
                          {d.providerMessageId
                            ? `mid: ${d.providerMessageId}`
                            : d.errorMessage || d.recipientIdMasked}
                        </p>
                      </div>
                    );
                  })}
                  {(utilityData.dispatches?.length ?? 0) === 0 && (
                    <p className="px-3 py-2.5 text-xs text-[#524E6E]">No dispatches yet.</p>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                  Policy &amp; Compliance Audit ({utilityData.policyDecisions?.length ?? 0})
                </p>
                <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
                  {(utilityData.policyDecisions ?? []).slice(0, 8).map((p) => (
                    <div key={p.id} className="px-3 py-2 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#16132B]">{p.outcome}</span>
                        <span
                          className={`font-semibold ${p.allowed ? "text-[#065F46]" : "text-[#B42318]"}`}
                        >
                          {p.allowed ? "Allowed" : "Blocked"}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#524E6E]">{p.reason}</p>
                    </div>
                  ))}
                  {(utilityData.policyDecisions?.length ?? 0) === 0 && (
                    <p className="px-3 py-2.5 text-xs text-[#524E6E]">No policy events yet.</p>
                  )}
                </div>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Notifications Sub-Page                                                  */
/* -------------------------------------------------------------------------- */
export function NotificationsSubPage({
  initialPrefs,
  onSaved,
  onToast,
}: {
  initialPrefs: NotificationPreferences;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<NotificationPreferences>(initialPrefs);
  const [perm, setPerm] = useState<string>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported",
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(initialPrefs);
  }, [initialPrefs]);

  async function requestPushPermission() {
    if (typeof Notification === "undefined") {
      onToast("Browser push alerts are not supported in this browser.");
      return;
    }
    const result = await Notification.requestPermission();
    setPerm(result);
    if (result === "granted") {
      setDraft((prev) => ({ ...prev, pushEnabled: true }));
      new Notification("selliboo notifications active", {
        body: "You will now see live alerts for new customer chats and paid orders.",
      });
      onToast("Browser push notifications enabled.");
    } else {
      onToast("Browser notifications blocked — enable them in browser site settings.");
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      const res = await saveSettingsSection({ section: "notifications", data: draft });
      if (res.error || !res.settings) {
        onToast(res.error || "Could not save notification preferences.");
        return;
      }
      onSaved(res.settings);
      onToast("Notification preferences saved.");
    } finally {
      setSaving(false);
    }
  }

  const toggleRows: Array<{
    key: keyof Omit<NotificationPreferences, "dailySummaryHour">;
    title: string;
    desc: string;
  }> = [
    {
      key: "newMessageAlert",
      title: "New WhatsApp & Instagram customer messages",
      desc: "Show live Inbox badge and highlight threads waiting for your reply.",
    },
    {
      key: "newOrderAlert",
      title: "New storefront orders",
      desc: "Alert immediately when a shopper submits an order on your public shop.",
    },
    {
      key: "paymentConfirmedAlert",
      title: "Paystack payment confirmations",
      desc: "Notify as soon as a customer completes payment.",
    },
    {
      key: "unpaidReminderDigest",
      title: "Unpaid order follow-up reminders",
      desc: "Surface orders awaiting payment for more than 24 hours.",
    },
    {
      key: "lowStockAlert",
      title: "Low stock warnings",
      desc: "Warn when a product drops below 3 remaining units.",
    },
    {
      key: "inAppSound",
      title: "Subtle sound chime in Inbox",
      desc: "Play a soft chime when a customer replies while Inbox is open.",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <Bell size={18} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#16132B]">Browser push notifications</h2>
              <p className="mt-0.5 text-sm text-[#524E6E]">
                Browser status:{" "}
                <span className="font-semibold text-[#16132B]">
                  {perm === "granted"
                    ? "Allowed"
                    : perm === "denied"
                      ? "Blocked in browser"
                      : perm === "default"
                        ? "Not enabled yet"
                        : "Unavailable"}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void requestPushPermission()}
            className="min-h-[40px] shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            {perm === "granted" ? "Send test notification" : "Enable push notifications"}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <h2 className="text-lg font-bold text-[#16132B]">In-app alert preferences</h2>
        <div className="mt-4 divide-y divide-[#F2EEFE]">
          {toggleRows.map((row) => (
            <label
              key={row.key}
              className="flex cursor-pointer items-center justify-between gap-4 py-3.5"
            >
              <div>
                <p className="text-sm font-semibold text-[#16132B]">{row.title}</p>
                <p className="text-xs text-[#524E6E]">{row.desc}</p>
              </div>
              <input
                type="checkbox"
                checked={Boolean(draft[row.key])}
                onChange={(e) => setDraft((prev) => ({ ...prev, [row.key]: e.target.checked }))}
                className="h-5 w-5 shrink-0 accent-[#6039F5]"
              />
            </label>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-4">
            <div>
              <p className="text-sm font-semibold text-[#16132B]">Daily summary time</p>
              <p className="text-xs text-[#524E6E]">
                End-of-day recap of paid orders and pending chats.
              </p>
            </div>
            <input
              type="time"
              value={draft.dailySummaryHour}
              onChange={(e) => setDraft((prev) => ({ ...prev, dailySummaryHour: e.target.value }))}
              className="min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-sm"
            />
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[44px] rounded-lg bg-[#6039F5] px-6 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save notification preferences"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Plan & Billing Sub-Page                                                 */
/* -------------------------------------------------------------------------- */
export function BillingSubPage({
  initialBilling,
  pendingVerifyRef,
  onSaved,
  onToast,
}: {
  initialBilling: BillingWorkspaceState;
  pendingVerifyRef?: string | undefined;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const { data: platformPlans } = usePlatformPlans();
  const dynamicPlans = platformPlans?.plans?.length ? platformPlans.plans : UNIFIED_PLAN_SPECS;
  const dynamicPacks = platformPlans?.topupPacks?.length
    ? platformPlans.topupPacks
    : [
        { id: "pack_500" as const, label: "500 credits", priceNgn: 3500, credits: 500 },
        { id: "pack_2000" as const, label: "2,000 credits", priceNgn: 12000, credits: 2000 },
        { id: "pack_5000" as const, label: "5,000 credits", priceNgn: 25000, credits: 5000 },
      ];

  const [billing, setBilling] = useState<BillingWorkspaceState>(initialBilling);
  const [promoCode, setPromoCode] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [activeCheckout, setActiveCheckout] = useState<{
    url: string;
    reference: string;
  } | null>(null);
  const [receiptInvoice, setReceiptInvoice] = useState<BillingInvoice | null>(null);

  useEffect(() => {
    setBilling(initialBilling);
  }, [initialBilling]);

  useEffect(() => {
    if (!pendingVerifyRef) return;
    void handleVerifyRef(pendingVerifyRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingVerifyRef]);

  async function handlePlanSelect(planId: UnifiedPlanId) {
    setBusyKey(planId);
    try {
      const cleanPromo = promoCode.trim();
      const res = await startBillingCheckout({
        kind: "plan",
        planId,
        ...(cleanPromo ? { promoCode: cleanPromo } : {}),
      });
      if (res.error) {
        onToast(res.error);
        return;
      }
      if (res.billing) setBilling(res.billing);
      if (res.requiresPayment && res.paymentUrl && res.reference) {
        setActiveCheckout({ url: res.paymentUrl, reference: res.reference });
        onToast("Paystack checkout ready — complete payment below.");
      } else {
        onToast("Workspace plan updated.");
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTopup(packId: "pack_500" | "pack_2000" | "pack_5000") {
    setBusyKey(packId);
    try {
      const cleanPromo = promoCode.trim();
      const res = await startBillingCheckout({
        kind: "topup",
        packId,
        ...(cleanPromo ? { promoCode: cleanPromo } : {}),
      });
      if (res.error) {
        onToast(res.error);
        return;
      }
      if (res.billing) setBilling(res.billing);
      if (res.requiresPayment && res.paymentUrl && res.reference) {
        setActiveCheckout({ url: res.paymentUrl, reference: res.reference });
        onToast("Paystack top-up checkout ready.");
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleVerifyRef(reference: string) {
    setBusyKey(reference);
    try {
      const res = await verifyBillingPayment(reference);
      if (res.error) {
        onToast(res.error);
        return;
      }
      if (res.billing) setBilling(res.billing);
      if (res.status === "paid") {
        setActiveCheckout(null);
        onToast("Payment verified and credits added to your account.");
      } else {
        onToast(`Payment status: ${res.status || "awaiting completion"}.`);
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleAutoTopUp(nextVal: boolean) {
    const res = await saveSettingsSection({
      section: "billingPrefs",
      data: { autoTopUp: nextVal },
    });
    if (res.error || !res.settings) {
      onToast(res.error || "Could not update auto top-up.");
      return;
    }
    setBilling(res.settings.billing);
    onSaved(res.settings);
    onToast(nextVal ? "Auto top-up reminder enabled." : "Auto top-up disabled.");
  }

  const creditPct = Math.min(
    100,
    Math.round((billing.messageCredits / Math.max(1, billing.monthlyIncludedCredits)) * 100),
  );

  return (
    <div className="space-y-6">
      {activeCheckout && (
        <div className="rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-bold text-[#16132B]">Complete Paystack payment</p>
            <p className="mt-0.5 text-xs text-[#28234A]">
              Reference <code className="font-mono">{activeCheckout.reference}</code> · Open
              checkout in a new tab, then verify here.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={activeCheckout.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC]"
            >
              <span>Pay on Paystack</span>
              <ExternalLink size={14} />
            </a>
            <button
              type="button"
              disabled={busyKey === activeCheckout.reference}
              onClick={() => void handleVerifyRef(activeCheckout.reference)}
              className="min-h-[40px] rounded-lg border border-[#6039F5] bg-white px-4 text-sm font-semibold text-[#6039F5]"
            >
              {busyKey === activeCheckout.reference ? "Verifying…" : "Verify payment"}
            </button>
          </div>
        </div>
      )}

      {/* Credits meter */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Message credits</h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Used for outbound WhatsApp templates, automated reminders, and AI reply drafts.
            </p>
          </div>
          <div className="text-right tabular-nums">
            <p className="font-mono text-2xl font-bold text-[#16132B]">
              {billing.messageCredits.toLocaleString("en-US")}
            </p>
            <p className="text-xs text-[#524E6E]">credits remaining</p>
          </div>
        </div>

        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-[#E5E2F5]">
          <div
            className="h-full rounded-full bg-[#6039F5] transition-all"
            style={{ width: `${creditPct}%` }}
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#524E6E] tabular-nums">
          <span>
            Included monthly:{" "}
            <strong className="text-[#16132B]">
              {billing.monthlyIncludedCredits.toLocaleString("en-US")}
            </strong>{" "}
            · Used this cycle:{" "}
            <strong className="text-[#16132B]">
              {billing.creditsUsedThisMonth.toLocaleString("en-US")}
            </strong>
          </span>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#16132B]">
            <input
              type="checkbox"
              checked={billing.autoTopUp}
              onChange={(e) => void toggleAutoTopUp(e.target.checked)}
              className="h-4 w-4 accent-[#6039F5]"
            />
            <span>Alert me when credits drop below 50</span>
          </label>
        </div>

        {/* Top-up packs */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-[#F2EEFE] pt-5 sm:grid-cols-3">
          {dynamicPacks.map((pack) => (
            <button
              key={pack.id}
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleTopup(pack.id)}
              className="flex flex-col items-start rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 text-left hover:border-[#6039F5] hover:bg-white disabled:opacity-60"
            >
              <span className="text-sm font-bold text-[#16132B] tabular-nums">{pack.label}</span>
              <span className="mt-1 font-mono text-base font-semibold text-[#6039F5] tabular-nums">
                {formatNaira(pack.priceNgn)}
              </span>
              <span className="mt-2 text-xs font-semibold text-[#28234A]">
                {busyKey === pack.id ? "Preparing checkout…" : "Top up now →"}
              </span>
            </button>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#F2EEFE] pt-4">
          <label htmlFor="billing-promo" className="text-xs font-semibold text-[#524E6E]">
            Have a promo or partner coupon code?
          </label>
          <input
            id="billing-promo"
            type="text"
            value={promoCode}
            onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
            placeholder="ENTER CODE (OPTIONAL)"
            className="min-h-[36px] w-full max-w-[220px] rounded-lg border border-[#C6C0DE] px-3 font-mono text-xs uppercase text-[#16132B]"
          />
        </div>
      </div>

      {/* Plans */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {dynamicPlans.map((plan) => {
          const isCurrent = normalizePlanId(billing.planId) === plan.id;
          return (
            <div
              key={plan.id}
              className={`flex flex-col justify-between rounded-xl border p-5 ${
                isCurrent ? "border-[#6039F5] bg-[#F7F6FC]" : "border-[#E5E2F5] bg-white"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-[#16132B]">{plan.name}</h3>
                  {isCurrent && (
                    <span className="text-xs font-semibold text-[#4C26DC]">Current plan</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-[#524E6E]">{plan.audience}</p>
                <p className="mt-4 font-mono text-xl font-bold text-[#16132B] tabular-nums">
                  {plan.price === 0 ? "₦0 / month" : `${formatNaira(plan.price)} / mo`}
                </p>
                <ul className="mt-4 space-y-2 border-t border-[#E5E2F5] pt-3 text-xs text-[#28234A] tabular-nums">
                  <li>{plan.monthlyCredits.toLocaleString("en-US")} message credits / mo</li>
                  <li>
                    {plan.adDays > 0
                      ? `${plan.adDays} managed ad days / mo`
                      : "Organic storefront & inbox"}
                  </li>
                  <li>{plan.seats}</li>
                  <li>{plan.channelsSummary}</li>
                </ul>
              </div>

              <button
                type="button"
                disabled={isCurrent || busyKey !== null}
                onClick={() => void handlePlanSelect(plan.id)}
                className={`mt-5 min-h-[42px] w-full rounded-lg text-sm font-semibold ${
                  isCurrent
                    ? "border border-[#C6C0DE] bg-white text-[#4C26DC] cursor-default"
                    : "bg-[#6039F5] text-white hover:bg-[#4C26DC]"
                }`}
              >
                {isCurrent
                  ? "Active plan"
                  : busyKey === plan.id
                    ? "Starting checkout…"
                    : plan.id === "free"
                      ? "Switch to Free"
                      : `Upgrade to ${plan.name}`}
              </button>
            </div>
          );
        })}
      </div>

      {/* Invoices */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <h2 className="text-lg font-bold text-[#16132B]">Invoices & payment history</h2>
        {billing.invoices.length === 0 ? (
          <p className="mt-3 text-sm text-[#524E6E]">
            No billing invoices yet. Plan upgrades and credit top-ups appear here automatically.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#E5E2F5] text-xs font-semibold text-[#524E6E]">
                  <th className="py-2.5 pr-4">Date</th>
                  <th className="py-2.5 pr-4">Description</th>
                  <th className="py-2.5 pr-4 text-right">Amount</th>
                  <th className="py-2.5 pr-4">Status</th>
                  <th className="py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2EEFE] tabular-nums">
                {billing.invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-3 pr-4 text-xs text-[#524E6E] whitespace-nowrap">
                      {new Date(inv.date).toLocaleDateString()}
                    </td>
                    <td className="py-3 pr-4 font-medium text-[#16132B]">{inv.description}</td>
                    <td className="py-3 pr-4 text-right font-mono font-semibold text-[#16132B]">
                      {formatNaira(inv.amount)}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`text-xs font-semibold ${
                          inv.status === "paid" ? "text-[#4C26DC]" : "text-[#8A5300]"
                        }`}
                      >
                        {inv.status === "paid" ? "Paid" : "Pending"}
                      </span>
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      {inv.status === "pending" && inv.reference ? (
                        <button
                          type="button"
                          onClick={() => void handleVerifyRef(inv.reference!)}
                          className="text-xs font-semibold text-[#6039F5] hover:underline"
                        >
                          Verify
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setReceiptInvoice(inv)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
                        >
                          <FileText size={13} />
                          <span>Receipt</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {receiptInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setReceiptInvoice(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Invoice receipt"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#16132B]">selliboo Payment Receipt</h3>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setReceiptInvoice(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5]"
              >
                <X size={15} />
              </button>
            </div>
            <div className="space-y-2 border-y border-[#F2EEFE] py-4 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#524E6E]">Invoice</span>
                <span className="font-mono text-xs">
                  {receiptInvoice.reference || receiptInvoice.id}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#524E6E]">Date</span>
                <span>{new Date(receiptInvoice.date).toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#524E6E]">Item</span>
                <span className="font-semibold">{receiptInvoice.description}</span>
              </div>
              <div className="flex justify-between pt-2 text-base font-bold">
                <span>Total paid</span>
                <span className="font-mono text-[#6039F5]">
                  {formatNaira(receiptInvoice.amount)}
                </span>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[40px] rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white"
              >
                Print / Save PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. Language & Region Sub-Page                                              */
/* -------------------------------------------------------------------------- */
export function RegionSubPage({
  initialRegion,
  onSaved,
  onToast,
}: {
  initialRegion: RegionPreferences;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<RegionPreferences>(initialRegion);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(initialRegion);
  }, [initialRegion]);

  async function handleSave() {
    setSaving(true);
    try {
      const res = await saveSettingsSection({ section: "region", data: draft });
      if (res.error || !res.settings) {
        onToast(res.error || "Could not save region settings.");
        return;
      }
      onSaved(res.settings);
      onToast("Language and region settings saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-5">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
          <Globe2 size={18} />
        </div>
        <div>
          <h2 className="text-lg font-bold text-[#16132B]">Language & region</h2>
          <p className="mt-0.5 text-sm text-[#524E6E]">
            Controls currency display, reply tone, timezone timestamps, and phone formatting.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="reg-lang" className="block text-sm font-semibold text-[#16132B]">
            Workspace & reply language
          </label>
          <select
            id="reg-lang"
            value={draft.language}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                language: e.target.value as RegionPreferences["language"],
              }))
            }
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
          >
            <option value="en-NG">English (Nigeria)</option>
            <option value="en">English (International)</option>
            <option value="pcm">English + Nigerian Pidgin-friendly replies</option>
          </select>
        </div>

        <div>
          <label htmlFor="reg-country" className="block text-sm font-semibold text-[#16132B]">
            Primary country
          </label>
          <select
            id="reg-country"
            value={draft.country}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                country: e.target.value as RegionPreferences["country"],
              }))
            }
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
          >
            <option value="NG">Nigeria (+234)</option>
            <option value="GH">Ghana (+233)</option>
            <option value="KE">Kenya (+254)</option>
            <option value="ZA">South Africa (+27)</option>
            <option value="GB">United Kingdom (+44)</option>
            <option value="US">United States (+1)</option>
          </select>
        </div>

        <div>
          <label htmlFor="reg-curr" className="block text-sm font-semibold text-[#16132B]">
            Default currency
          </label>
          <select
            id="reg-curr"
            value={draft.currency}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                currency: e.target.value as RegionPreferences["currency"],
              }))
            }
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
          >
            <option value="NGN">Nigerian Naira (₦)</option>
            <option value="GHS">Ghanaian Cedi (₵)</option>
            <option value="KES">Kenyan Shilling (KSh)</option>
            <option value="ZAR">South African Rand (R)</option>
            <option value="GBP">British Pound (£)</option>
            <option value="USD">US Dollar ($)</option>
          </select>
        </div>

        <div>
          <label htmlFor="reg-tz" className="block text-sm font-semibold text-[#16132B]">
            Timezone
          </label>
          <select
            id="reg-tz"
            value={draft.timezone}
            onChange={(e) => setDraft((prev) => ({ ...prev, timezone: e.target.value }))}
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
          >
            <option value="Africa/Lagos">Africa/Lagos (WAT · UTC+1)</option>
            <option value="Africa/Accra">Africa/Accra (GMT · UTC+0)</option>
            <option value="Africa/Nairobi">Africa/Nairobi (EAT · UTC+3)</option>
            <option value="Africa/Johannesburg">Africa/Johannesburg (SAST · UTC+2)</option>
            <option value="Europe/London">Europe/London (GMT/BST)</option>
            <option value="America/New_York">America/New_York (ET)</option>
          </select>
        </div>

        <div>
          <label htmlFor="reg-date" className="block text-sm font-semibold text-[#16132B]">
            Date format
          </label>
          <select
            id="reg-date"
            value={draft.dateFormat}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                dateFormat: e.target.value as RegionPreferences["dateFormat"],
              }))
            }
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
          >
            <option value="DD/MM/YYYY">DD/MM/YYYY (25/11/2026)</option>
            <option value="MM/DD/YYYY">MM/DD/YYYY (11/25/2026)</option>
            <option value="YYYY-MM-DD">YYYY-MM-DD (2026-11-25)</option>
          </select>
        </div>

        <div>
          <label htmlFor="reg-time" className="block text-sm font-semibold text-[#16132B]">
            Time format
          </label>
          <select
            id="reg-time"
            value={draft.timeFormat}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                timeFormat: e.target.value as RegionPreferences["timeFormat"],
              }))
            }
            className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
          >
            <option value="12h">12-hour (2:30 PM)</option>
            <option value="24h">24-hour (14:30)</option>
          </select>
        </div>
      </div>

      <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#F2EEFE] pt-4">
        <div>
          <p className="text-sm font-semibold text-[#16132B]">
            Auto-format local phone numbers to international WhatsApp format
          </p>
          <p className="text-xs text-[#524E6E]">
            Automatically turns 0803... into +234 803... for reliable WhatsApp delivery.
          </p>
        </div>
        <input
          type="checkbox"
          checked={draft.autoFormatPhones}
          onChange={(e) => setDraft((prev) => ({ ...prev, autoFormatPhones: e.target.checked }))}
          className="h-5 w-5 accent-[#6039F5]"
        />
      </label>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="min-h-[44px] rounded-lg bg-[#6039F5] px-6 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save language & region"}
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. Data & Privacy Sub-Page                                                 */
/* -------------------------------------------------------------------------- */
export function PrivacySubPage({
  initialPrivacy,
  onSaved,
  onToast,
}: {
  initialPrivacy: PrivacyGovernanceConfig;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<PrivacyGovernanceConfig>(initialPrivacy);
  const [newOptOut, setNewOptOut] = useState("");
  const [exporting, setExporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const [metaDelBusy, setMetaDelBusy] = useState(false);
  const [metaDelRef, setMetaDelRef] = useState<string | null>(null);

  useEffect(() => {
    setDraft(initialPrivacy);
  }, [initialPrivacy]);

  function addSuppressed() {
    const clean = newOptOut.trim();
    if (!clean) return;
    setDraft((prev) => ({
      ...prev,
      suppressedContacts: [
        {
          id: `opt_${Date.now()}`,
          contact: clean,
          reason: "Added manually by business owner",
          createdAt: new Date().toISOString(),
        },
        ...prev.suppressedContacts,
      ],
    }));
    setNewOptOut("");
  }

  async function handleSavePrivacy() {
    setSaving(true);
    try {
      const res = await saveSettingsSection({ section: "privacy", data: draft });
      if (res.error || !res.settings) {
        onToast(res.error || "Could not save privacy rules.");
        return;
      }
      onSaved(res.settings);
      onToast("Customer opt-out rules saved.");
    } finally {
      setSaving(false);
    }
  }

  async function handleExport() {
    setExporting(true);
    try {
      const res = await downloadBusinessExport();
      if (!res.ok) {
        onToast(res.error || "Could not export business data.");
        return;
      }
      onToast("Business data export downloaded.");
    } finally {
      setExporting(false);
    }
  }

  async function handleDeleteAccount() {
    if (deleteConfirm.trim() !== "DELETE MY ACCOUNT") {
      onToast('Type "DELETE MY ACCOUNT" exactly to confirm.');
      return;
    }
    setDeleting(true);
    try {
      const res = await deleteMyAccount(deleteConfirm.trim());
      if (res.mfaDetail) {
        setMfaChallenge(res.mfaDetail);
        return;
      }
      if (res.error) {
        onToast(res.error);
        return;
      }
      if (res.deletionRef) {
        onToast(`Account permanently deleted (${res.deletionRef}).`);
      }
      await qc.cancelQueries();
      qc.clear();
      clearRememberedAuthSession();
      await supabase.auth.signOut();
      void navigate({ to: "/signin", replace: true });
    } finally {
      setDeleting(false);
    }
  }

  async function handleRequestMetaDataDeletion() {
    setMetaDelBusy(true);
    try {
      const res = await triggerSelfServeMetaDeletionClient();
      if (!res.ok || !res.data) {
        onToast(res.error || "Could not record Meta data deletion request.");
        return;
      }
      setMetaDelRef(res.data.confirmationCode);
      onToast(`Meta data deletion logged (${res.data.confirmationCode}).`);
    } finally {
      setMetaDelBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Customer Opt-Out Rules */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
            <Shield size={18} />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Customer opt-out rules</h2>
            <p className="mt-0.5 text-sm text-[#524E6E]">
              Automatically respect customer unsubscribe requests and quiet hours for follow-ups.
            </p>
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#F2EEFE] pt-4">
          <div>
            <p className="text-sm font-semibold text-[#16132B]">Auto-honor opt-out keywords</p>
            <p className="text-xs text-[#524E6E]">
              Pause promotional follow-ups automatically when a customer replies with a stop word.
            </p>
          </div>
          <input
            type="checkbox"
            checked={draft.autoHonorOptOut}
            onChange={(e) => setDraft((prev) => ({ ...prev, autoHonorOptOut: e.target.checked }))}
            className="h-5 w-5 accent-[#6039F5]"
          />
        </label>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-sm font-semibold text-[#16132B]">Opt-out keywords</label>
            <input
              type="text"
              value={draft.optOutKeywords}
              onChange={(e) => setDraft((prev) => ({ ...prev, optOutKeywords: e.target.value }))}
              className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#7A7499] px-3 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#16132B]">
              Quiet hours (no automated messages)
            </label>
            <div className="mt-1.5 flex items-center gap-2 font-mono text-xs">
              <input
                type="checkbox"
                checked={draft.quietHoursEnabled}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, quietHoursEnabled: e.target.checked }))
                }
                className="h-4 w-4 accent-[#6039F5]"
              />
              <input
                type="time"
                disabled={!draft.quietHoursEnabled}
                value={draft.quietHoursStart}
                onChange={(e) => setDraft((prev) => ({ ...prev, quietHoursStart: e.target.value }))}
                className="min-h-[40px] rounded-lg border border-[#7A7499] px-2.5"
              />
              <span>to</span>
              <input
                type="time"
                disabled={!draft.quietHoursEnabled}
                value={draft.quietHoursEnd}
                onChange={(e) => setDraft((prev) => ({ ...prev, quietHoursEnd: e.target.value }))}
                className="min-h-[40px] rounded-lg border border-[#7A7499] px-2.5"
              />
            </div>
          </div>
        </div>

        <div>
          <label className="block text-sm font-semibold text-[#16132B]">
            Automatic opt-out confirmation message
          </label>
          <textarea
            rows={2}
            value={draft.optOutAutoReply}
            onChange={(e) => setDraft((prev) => ({ ...prev, optOutAutoReply: e.target.value }))}
            className="mt-1.5 w-full rounded-lg border border-[#7A7499] p-3 text-sm"
          />
        </div>

        {/* Suppression list */}
        <div className="border-t border-[#F2EEFE] pt-4">
          <p className="text-sm font-semibold text-[#16132B]">Suppressed / opted-out contacts</p>
          <div className="mt-2.5 flex gap-2">
            <input
              type="text"
              placeholder="Phone number or @handle (e.g. 0803...)"
              value={newOptOut}
              onChange={(e) => setNewOptOut(e.target.value)}
              className="flex-1 min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-sm"
            />
            <button
              type="button"
              onClick={addSuppressed}
              className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
            >
              Add
            </button>
          </div>

          {draft.suppressedContacts.length > 0 && (
            <div className="mt-3 divide-y divide-[#F2EEFE] rounded-lg border border-[#E5E2F5]">
              {draft.suppressedContacts.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between px-3.5 py-2.5 text-sm"
                >
                  <div>
                    <span className="font-mono font-semibold text-[#16132B]">{item.contact}</span>
                    <span className="ml-2 text-xs text-[#524E6E]">· {item.reason}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        suppressedContacts: prev.suppressedContacts.filter((c) => c.id !== item.id),
                      }))
                    }
                    className="text-xs font-semibold text-[#B42318] hover:underline"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSavePrivacy()}
            className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC]"
          >
            {saving ? "Saving…" : "Save opt-out rules"}
          </button>
        </div>
      </div>

      {/* Export & Deletion */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Data export</h2>
            <p className="mt-0.5 text-sm text-[#524E6E]">
              Download a full JSON archive of your products, customers, orders, messages, and
              settings. Private channel secrets are omitted automatically.
            </p>
          </div>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            <Download size={15} />
            <span>{exporting ? "Preparing export…" : "Download JSON export"}</span>
          </button>
        </div>

        <div className="flex flex-col gap-3 border-t border-[#F2EEFE] pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-bold text-[#16132B]">Meta App Data Deletion</h3>
            <p className="mt-0.5 text-sm text-[#524E6E]">
              Purge your linked Facebook identity, OAuth grants, and scoped Meta token vault entries
              with a public status confirmation code at{" "}
              <Link to="/data-deletion" className="font-semibold text-[#6039F5] hover:underline">
                /data-deletion
              </Link>
              .
            </p>
            {metaDelRef && (
              <p className="mt-1.5 font-mono text-xs font-semibold text-[#4C26DC]">
                Confirmation code: {metaDelRef} ·{" "}
                <Link to="/data-deletion" search={{ code: metaDelRef }} className="underline">
                  Check status
                </Link>
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={metaDelBusy}
            onClick={() => void handleRequestMetaDataDeletion()}
            className="min-h-[42px] shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
          >
            {metaDelBusy ? "Logging…" : "Request Meta Data Deletion"}
          </button>
        </div>

        <div className="flex flex-col gap-3 border-t border-[#F2EEFE] pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-bold text-[#B42318]">Delete account & business data</h3>
            <p className="mt-0.5 text-sm text-[#524E6E]">
              Permanently erases your storefront, orders, connected channels, Inbox notes, and
              account data. Dedicated page:{" "}
              <Link to="/delete-account" className="font-semibold text-[#6039F5] hover:underline">
                /delete-account
              </Link>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDeleteConfirm("");
              setDeleteOpen(true);
            }}
            className="min-h-[42px] shrink-0 rounded-lg border border-[#E5B8B2] bg-[#FEF3F2] px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FDE4E1]"
          >
            Delete account
          </button>
        </div>
      </div>

      {deleteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setDeleteOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm permanent account deletion"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] rounded-2xl border border-[#F3C6C2] bg-white p-6 shadow-xl space-y-4"
          >
            <div className="flex items-start gap-3 text-[#B42318]">
              <Lock size={20} className="mt-0.5 shrink-0" />
              <div>
                <h3 className="text-lg font-bold">Permanently delete your selliboo account?</h3>
                <p className="mt-1 text-sm text-[#524E6E]">
                  This cannot be undone. Export your data first if you want a backup. Type{" "}
                  <code className="font-mono font-bold text-[#16132B]">DELETE MY ACCOUNT</code>{" "}
                  below to proceed.
                </p>
              </div>
            </div>

            <input
              type="text"
              placeholder="DELETE MY ACCOUNT"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[#E5B8B2] px-3.5 font-mono text-sm"
            />

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteOpen(false)}
                className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting || deleteConfirm.trim() !== "DELETE MY ACCOUNT"}
                onClick={() => void handleDeleteAccount()}
                className="min-h-[40px] rounded-lg bg-[#B42318] px-4 text-sm font-semibold text-white disabled:opacity-50"
              >
                {deleting ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        </div>
      )}

      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => setMfaChallenge(null)}
        onVerified={() => {
          setMfaChallenge(null);
          void handleDeleteAccount();
        }}
      />
    </div>
  );
}
