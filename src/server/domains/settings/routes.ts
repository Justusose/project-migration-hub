import { route, type RouteDef } from "../../http/router";
import {
  handleBillingCheckout,
  handleBillingVerify,
  handleCreateWhatsAppTemplate,
  handleDeleteAccount,
  handleDeleteWhatsAppTemplate,
  handleExportAccountData,
  handleGetSettingsWorkspace,
  handleListWhatsAppConsents,
  handleProvisionStarterTemplates,
  handleSaveWhatsAppConsent,
  handleSyncTemplates,
  handleUpdateSettingsSection,
  handleUpdateTemplatePreferences,
} from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const settingsRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/settings/workspace", guard: "user", handler: ({ request, params }) => handleGetSettingsWorkspace(request) }),
    route({ method: "PUT", path: "/api/settings/section", guard: "user", handler: ({ request, params }) => handleUpdateSettingsSection(request) }),
    route({ method: "POST", path: "/api/settings/templates/sync", guard: "user", handler: ({ request, params }) => handleSyncTemplates(request) }),
    route({ method: "POST", path: "/api/settings/templates/create", guard: "user", handler: ({ request, params }) => handleCreateWhatsAppTemplate(request) }),
    route({ method: "POST", path: "/api/settings/templates/delete", guard: "user", handler: ({ request, params }) => handleDeleteWhatsAppTemplate(request) }),
    route({ method: "POST", path: "/api/settings/templates/provision", guard: "user", handler: ({ request, params }) => handleProvisionStarterTemplates(request) }),
    route({ method: "PUT", path: "/api/settings/templates/preferences", guard: "user", handler: ({ request, params }) => handleUpdateTemplatePreferences(request) }),
    route({ method: "GET", path: "/api/whatsapp/consent", guard: "user", handler: ({ request, params }) => handleListWhatsAppConsents(request) }),
    route({ method: "POST", path: "/api/whatsapp/consent", guard: "user", handler: ({ request, params }) => handleSaveWhatsAppConsent(request) }),
    route({ method: "POST", path: "/api/settings/billing/checkout", guard: "user", handler: ({ request, params }) => handleBillingCheckout(request) }),
    route({ method: "POST", path: "/api/settings/billing/verify", guard: "user", handler: ({ request, params }) => handleBillingVerify(request) }),
    route({ method: "GET", path: "/api/settings/export", guard: "user", handler: ({ request, params }) => handleExportAccountData(request) }),
    route({ method: "POST", path: "/api/settings/account/delete", guard: "user", handler: ({ request, params }) => handleDeleteAccount(request) }),
  ],
];
