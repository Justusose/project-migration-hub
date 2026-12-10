import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { adminCreateMerchant } from "@/lib/admin";

const EMPTY = { email: "", password: "", full_name: "", business_name: "", business_type: "", phone: "", plan: "free" as const, reason: "" };

export function AdminCreateMerchantButton() {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<{ [K in keyof typeof EMPTY]: string }>(EMPTY);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: () => adminCreateMerchant({ ...f, plan: f.plan as "free" }),
    onSuccess: (res) => {
      toast.success("Merchant account created");
      setOpen(false);
      setF(EMPTY);
      void qc.invalidateQueries({ queryKey: ["admin"] });
      void navigate({ to: "/admin/merchants/$userId", params: { userId: res.userId } });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const input = (key: keyof typeof EMPTY, label: string, type = "text", required = false) => (
    <label className="block text-sm">
      <span className="mb-1 block text-xs font-medium text-[#524E6E]">
        {label}
        {required ? " *" : ""}
      </span>
      <input className="field" type={type} required={required} value={f[key]} onChange={(e) => setF((s) => ({ ...s, [key]: e.target.value }))} />
    </label>
  );
  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" /> New merchant
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Create merchant">
          <form
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <h2 className="mb-1 text-lg font-semibold text-[#16132B]">Create merchant account</h2>
            <p className="mb-4 text-xs text-[#524E6E]">The seller can sign in right away with this email and password. Share the password privately.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {input("business_name", "Business name", "text", true)}
              {input("full_name", "Owner name")}
              {input("email", "Email", "email", true)}
              {input("password", "Temporary password (10+ characters)", "password", true)}
              {input("phone", "Phone")}
              {input("business_type", "Business type")}
              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium text-[#524E6E]">Plan</span>
                <select className="field" value={f.plan} onChange={(e) => setF((s) => ({ ...s, plan: e.target.value }))}>
                  <option value="free">Free</option>
                  <option value="starter">Starter</option>
                  <option value="growth">Growth</option>
                  <option value="pro">Pro</option>
                </select>
              </label>
              <div className="sm:col-span-2">{input("reason", "Reason (for the audit log)", "text", true)}</div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={create.isPending}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={create.isPending}>
                {create.isPending ? "Creating…" : "Create merchant"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
