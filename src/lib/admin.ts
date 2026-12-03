import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { resolveAuthenticatedSession } from "@/lib/auth-session";

export async function fetchIsAdmin(): Promise<boolean> {
  const auth = await resolveAuthenticatedSession();
  if (!auth.user) return false;
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: auth.user.id,
    _role: "admin",
  });
  if (error) return false;
  return data === true;
}

export function useIsAdmin() {
  return useQuery({ queryKey: ["isAdmin"], queryFn: fetchIsAdmin, staleTime: 60_000 });
}

export interface AdminUser {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
}

export function useAdminUsers() {
  return useQuery({
    queryKey: ["admin", "users"],
    queryFn: async (): Promise<AdminUser[]> => {
      const { data, error } = await supabase.rpc("admin_list_users");
      if (error) throw error;
      return (data ?? []) as AdminUser[];
    },
  });
}

export function useAdminProfiles() {
  return useQuery({
    queryKey: ["admin", "profiles"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useAdminControls() {
  return useQuery({
    queryKey: ["admin", "controls"],
    queryFn: async () => {
      const { data, error } = await supabase.from("workspace_controls").select("*");
      if (error) throw error;
      return data ?? [];
    },
  });
}

export async function logAdminAction(
  action: string,
  targetType: string,
  targetId: string,
  details = "",
): Promise<void> {
  const auth = await resolveAuthenticatedSession();
  if (!auth.user) return;
  await supabase.from("admin_audit_log").insert({
    admin_id: auth.user.id,
    action,
    target_type: targetType,
    target_id: targetId,
    details,
  });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
