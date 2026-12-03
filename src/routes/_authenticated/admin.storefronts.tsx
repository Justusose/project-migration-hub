import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe, ShieldCheck, Snowflake } from "lucide-react";
import { toast } from "sonner";
import {
  AdminCsvButton,
  AdminEmptyState,
  AdminPaginationBar,
  AdminShell,
  AdminStatusBadge,
  LoadState,
} from "@/components/admin-shell";
import {
  adminUpdateStorefront,
  formatDate,
  useAdminSession,
  useAdminStorefrontsPage,
  type AdminStorefrontRow,
} from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/storefronts")({
  head: () => ({
    meta: [
      { title: "Storefronts & domains · selliboo admin" },
      {
        name: "description",
        content: "Moderate public storefronts, custom domains, and trust badges.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: StorefrontsAdmin,
});

function StorefrontsAdmin() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";

  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");

  const [freezeTarget, setFreezeTarget] = useState<AdminStorefrontRow | null>(null);
  const [freezeReason, setFreezeReason] = useState("");

  const [domainTarget, setDomainTarget] = useState<AdminStorefrontRow | null>(null);
  const [customDomain, setCustomDomain] = useState("");
  const [customDomainStatus, setCustomDomainStatus] =
    useState<AdminStorefrontRow["customDomainStatus"]>("unconfigured");
  const [customDomainNote, setCustomDomainNote] = useState("");
  const [newSlug, setNewSlug] = useState("");

  const sfQuery = useAdminStorefrontsPage({ page, pageSize: 25, q, filter });
  const rows = sfQuery.data?.storefronts ?? [];
  const pagination = sfQuery.data?.pagination;

  const patchSf = useMutation({
    mutationFn: ({
      slug,
      payload,
    }: {
      slug: string;
      payload: Parameters<typeof adminUpdateStorefront>[1];
    }) => adminUpdateStorefront(slug, payload),
    onSuccess: () => {
      toast.success("Storefront updated");
      setFreezeTarget(null);
      setDomainTarget(null);
      void qc.invalidateQueries({ queryKey: ["admin", "storefronts"] });
      void qc.invalidateQueries({ queryKey: ["admin", "overview"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update storefront"),
  });

  function openDomainModal(row: AdminStorefrontRow) {
    setDomainTarget(row);
    setCustomDomain(row.customDomain);
    setCustomDomainStatus(row.customDomainStatus);
    setCustomDomainNote(row.customDomainNote);
    setNewSlug(row.slug);
  }

  return (
    <AdminShell
      title="Storefronts & domains"
      intro="Approve verified business trust badges, verify custom domains, rename shop slugs, or freeze storefronts violating policy."
      action={<AdminCsvButton resource="storefronts" />}
    >
      <div className="mb-4 flex flex-wrap gap-3">
        <input
          className="field max-w-sm"
          placeholder="Search shop name, slug, email or custom domain"
          aria-label="Search storefronts"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="field w-56"
          aria-label="Filter storefronts"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All storefronts</option>
          <option value="published">Published</option>
          <option value="draft">Drafts</option>
          <option value="frozen">Frozen</option>
          <option value="custom_domain">With custom domain</option>
          <option value="trust_requested">Trust requested</option>
          <option value="verified_trust">Verified trust</option>
        </select>
      </div>

      <LoadState loading={sfQuery.isLoading} error={sfQuery.error} />

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              <th>Storefront</th>
              <th>Merchant</th>
              <th>Status</th>
              <th>Custom domain</th>
              <th>Trust badge</th>
              <th>Engagement</th>
              <th>Updated</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((sf) => (
              <tr key={sf.slug}>
                <td>
                  <p className="font-semibold text-[#16132B]">{sf.businessName}</p>
                  <p className="font-mono text-xs text-[#6039F5]">/shop/{sf.slug}</p>
                </td>
                <td>
                  <Link
                    to="/admin/merchants/$userId"
                    params={{ userId: sf.userId }}
                    className="text-sm font-medium text-[#16132B] hover:text-[#6039F5]"
                  >
                    {sf.merchantEmail || sf.userId}
                  </Link>
                  <p className="text-xs text-[#524E6E]">
                    {sf.plan.toUpperCase()} {sf.workspaceSuspended ? "· Workspace paused" : ""}
                  </p>
                </td>
                <td>
                  {sf.frozen ? (
                    <AdminStatusBadge status="bad" label="Frozen" />
                  ) : sf.published ? (
                    <AdminStatusBadge status="ok" label="Published" />
                  ) : (
                    <AdminStatusBadge status="neutral" label="Draft" />
                  )}
                </td>
                <td>
                  {sf.customDomain ? (
                    <div>
                      <p className="font-mono text-xs font-semibold text-[#16132B]">
                        {sf.customDomain}
                      </p>
                      <AdminStatusBadge
                        status={
                          sf.customDomainStatus === "verified"
                            ? "ok"
                            : sf.customDomainStatus === "rejected"
                              ? "bad"
                              : "warn"
                        }
                        label={sf.customDomainStatus}
                      />
                    </div>
                  ) : (
                    <span className="text-xs text-[#524E6E]">Not configured</span>
                  )}
                </td>
                <td>
                  <button
                    type="button"
                    onClick={() =>
                      patchSf.mutate({
                        slug: sf.slug,
                        payload: { trustApproved: !sf.trustApproved },
                      })
                    }
                    className="btn btn-ghost btn-sm gap-1"
                  >
                    <ShieldCheck size={13} aria-hidden="true" />
                    <span>
                      {sf.trustApproved
                        ? "Verified · Revoke"
                        : sf.trustRequested
                          ? "Requested · Approve"
                          : "Approve"}
                    </span>
                  </button>
                </td>
                <td className="text-xs text-[#524E6E] tabular-nums">
                  {sf.productCount} products · {sf.storeViews} views · {sf.abandonedBagsCount} bags
                </td>
                <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                  {formatDate(sf.updatedAt)}
                </td>
                <td className="whitespace-nowrap text-right">
                  <button
                    type="button"
                    onClick={() =>
                      patchSf.mutate({
                        slug: sf.slug,
                        payload: { published: !sf.published },
                      })
                    }
                    className="btn btn-ghost btn-sm mr-2"
                  >
                    {sf.published ? "Unpublish" : "Publish"}
                  </button>
                  <button
                    type="button"
                    onClick={() => openDomainModal(sf)}
                    className="btn btn-ghost btn-sm mr-2 gap-1"
                  >
                    <Globe size={13} aria-hidden="true" />
                    <span>Domain</span>
                  </button>
                  {sf.frozen ? (
                    <button
                      type="button"
                      onClick={() =>
                        patchSf.mutate({
                          slug: sf.slug,
                          payload: { frozen: false, freezeReason: "" },
                        })
                      }
                      className="btn btn-primary btn-sm"
                    >
                      Unfreeze
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setFreezeReason(sf.freezeReason || "");
                        setFreezeTarget(sf);
                      }}
                      className="btn btn-ghost btn-sm gap-1 text-[#991B1B]"
                    >
                      <Snowflake size={13} aria-hidden="true" />
                      <span>Freeze</span>
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!sfQuery.isLoading && rows.length === 0 && (
              <tr>
                <td colSpan={8}>
                  <AdminEmptyState
                    message="No storefronts match these filters."
                    onReset={() => {
                      setQ("");
                      setFilter("all");
                      setPage(1);
                    }}
                  />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <AdminPaginationBar pagination={pagination} onPageChange={setPage} />

      {/* Freeze modal */}
      {freezeTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setFreezeTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Freeze storefront"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-bold text-[#991B1B]">Freeze /shop/{freezeTarget.slug}?</h2>
            <p className="text-xs text-[#524E6E]">
              Immediately hides the public shop page and blocks public checkout APIs for this slug
              until unfrozen.
            </p>
            <textarea
              rows={3}
              placeholder="Freeze reason (logged in audit trail)"
              value={freezeReason}
              onChange={(e) => setFreezeReason(e.target.value)}
              className="field"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFreezeTarget(null)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={patchSf.isPending}
                onClick={() =>
                  patchSf.mutate({
                    slug: freezeTarget.slug,
                    payload: { frozen: true, freezeReason: freezeReason.trim() },
                  })
                }
                className="min-h-[38px] rounded-lg bg-[#991B1B] px-4 text-xs font-semibold text-white"
              >
                Freeze storefront
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom domain & slug modal */}
      {domainTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setDomainTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Domain and slug governance"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-bold text-[#16132B]">
              Domain & slug · {domainTarget.businessName}
            </h2>
            <label className="block text-sm font-semibold">
              Custom domain
              <input
                className="field mt-1 font-mono text-sm"
                placeholder="shop.mybrand.com"
                value={customDomain}
                onChange={(e) => setCustomDomain(e.target.value)}
              />
            </label>
            <label className="block text-sm font-semibold">
              DNS verification status
              <select
                className="field mt-1"
                value={customDomainStatus}
                onChange={(e) =>
                  setCustomDomainStatus(e.target.value as AdminStorefrontRow["customDomainStatus"])
                }
              >
                <option value="unconfigured">Unconfigured</option>
                <option value="pending_dns">Pending DNS</option>
                <option value="verified">Verified</option>
                <option value="rejected">Rejected</option>
              </select>
            </label>
            <label className="block text-sm font-semibold">
              Domain verification note
              <input
                className="field mt-1 text-sm"
                placeholder="CNAME verified against edge router"
                value={customDomainNote}
                onChange={(e) => setCustomDomainNote(e.target.value)}
              />
            </label>
            {isSuperAdmin && (
              <label className="block text-sm font-semibold">
                Storefront slug (Super Admin rename)
                <input
                  className="field mt-1 font-mono text-sm"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value.toLowerCase())}
                />
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDomainTarget(null)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={patchSf.isPending}
                onClick={() =>
                  patchSf.mutate({
                    slug: domainTarget.slug,
                    payload: {
                      customDomain: customDomain.trim(),
                      customDomainStatus,
                      customDomainNote: customDomainNote.trim(),
                      ...(isSuperAdmin && newSlug.trim() && newSlug.trim() !== domainTarget.slug
                        ? { newSlug: newSlug.trim() }
                        : {}),
                    },
                  })
                }
                className="btn btn-primary btn-sm"
              >
                {patchSf.isPending ? "Saving…" : "Save settings"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
