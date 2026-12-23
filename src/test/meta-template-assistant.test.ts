import { describe, expect, it } from "vitest";
import {
  autoFixTemplateBody,
  bumpTemplateVersionName,
  computeStarterPackReadiness,
  explainMetaTemplateRejection,
  findStarterTemplateByName,
  formatVersionSuffixLabel,
  lintMetaTemplateDraft,
  META_STARTER_TEMPLATE_PACK,
  recommendBestWhatsAppTemplate,
} from "../lib/meta-template-assistant";
import {
  CreateWhatsAppTemplateInputSchema,
  validateWhatsAppTemplateCreateInput,
} from "../lib/whatsapp-templates";
import { DeleteWhatsAppTemplateSchema, TemplateProvisionSchema } from "../server/domains/settings/schemas";

describe("META_STARTER_TEMPLATE_PACK", () => {
  it("passes pre-submit compliance lint with 0 errors and 0 warnings on its supported channels", () => {
    expect(META_STARTER_TEMPLATE_PACK.length).toBe(6);
    for (const def of META_STARTER_TEMPLATE_PACK) {
      for (const platform of def.channels) {
        const res = lintMetaTemplateDraft({
          platform,
          name: def.name,
          category: def.category,
          bodyText: def.bodyText,
          exampleValues: def.exampleValues,
          footerText: platform === "whatsapp" ? def.footerText : undefined,
        });
        expect(
          res.issues,
          `${platform} starter template "${def.name}" should have zero lint issues`,
        ).toEqual([]);
        expect(res.canSubmit).toBe(true);
        expect(res.errorCount).toBe(0);
        expect(res.warningCount).toBe(0);

        const strictRes = lintMetaTemplateDraft({
          platform,
          name: bumpTemplateVersionName(def.name),
          category: def.category,
          bodyText: def.strictBodyText,
          exampleValues: def.strictExampleValues,
        });
        expect(
          strictRes.issues,
          `${platform} strict retry template "${def.name}" should have zero lint issues`,
        ).toEqual([]);
        expect(strictRes.canSubmit).toBe(true);
      }

      if (def.channels.includes("whatsapp")) {
        const waPayload = {
          name: def.name,
          category: def.category,
          language: def.whatsappLanguage,
          headerFormat: "NONE" as const,
          bodyText: def.bodyText,
          bodyExamples: [...def.exampleValues],
          ...(def.footerText ? { footerText: def.footerText } : {}),
          buttons: [],
        };
        const schemaRes = CreateWhatsAppTemplateInputSchema.safeParse(waPayload);
        expect(schemaRes.success, `Schema check for ${def.name}`).toBe(true);
        if (schemaRes.success) {
          const valRes = validateWhatsAppTemplateCreateInput(schemaRes.data);
          expect(valRes.ok, `Component build for ${def.name}`).toBe(true);
        }
        const provRes = TemplateProvisionSchema.safeParse({
          channels: ["whatsapp"],
          templateKeys: [def.key],
        });
        expect(provRes.success, `Provision schema for ${def.key}`).toBe(true);
      }
    }
  });

  it("validates delete template payloads strictly", () => {
    expect(DeleteWhatsAppTemplateSchema.safeParse({ id: "123456789" }).success).toBe(true);
    expect(DeleteWhatsAppTemplateSchema.safeParse({ id: "   " }).success).toBe(false);
    expect(DeleteWhatsAppTemplateSchema.safeParse({}).success).toBe(false);
  });
});

describe("lintMetaTemplateDraft", () => {
  it("catches invalid name, leading/trailing/adjacent/non-sequential variables, and missing samples", () => {
    const res = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: "Bad Name!",
      category: "UTILITY",
      bodyText: "{{1}}{{3}}",
      exampleValues: ["", "sample"],
    });
    const codes = res.issues.map((i) => i.code);
    expect(res.canSubmit).toBe(false);
    expect(codes).toContain("invalid_name");
    expect(codes).toContain("non_sequential_vars");
    expect(codes).toContain("leading_variable");
    expect(codes).toContain("trailing_variable");
    expect(codes).toContain("adjacent_variables");
    expect(codes).toContain("missing_example");
  });

  it("rejects out-of-order placeholders such as {{2}} before {{1}}", () => {
    const res = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: "order_pickup_v3",
      category: "UTILITY",
      bodyText: "Order #{{2}} update for {{1}}: ready at {{3}}. Thank you.",
      exampleValues: ["Tola", "1064", "Ikeja Storefront"],
    });
    expect(res.canSubmit).toBe(false);
    expect(res.issues.some((i) => i.code === "out_of_order_vars" && i.severity === "error")).toBe(true);
  });

  it("flags promotional copy as error on Messenger Utility and warning on WhatsApp Utility", () => {
    const msgRes = lintMetaTemplateDraft({
      platform: "messenger",
      name: "order_sale_v1",
      category: "UTILITY",
      bodyText: "Hello {{1}}, your order is confirmed! Grab 20% off discount coupon today.",
      exampleValues: ["Adaeze"],
    });
    const waRes = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: "order_sale_v1",
      category: "UTILITY",
      bodyText: "Hello {{1}}, your order is confirmed! Grab 20% off discount coupon today.",
      exampleValues: ["Adaeze"],
    });
    expect(msgRes.issues.some((i) => i.code === "promotional_in_utility" && i.severity === "error")).toBe(true);
    expect(msgRes.canSubmit).toBe(false);
    expect(waRes.issues.some((i) => i.code === "promotional_in_utility" && i.severity === "warning")).toBe(true);
    expect(waRes.canSubmit).toBe(true);
  });

  it("flags harsh tone, URL shorteners, footer variables, header variable limit, and bad button URLs", () => {
    const res = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: "debt_alert_v1",
      category: "UTILITY",
      headerText: "Order {{1}} for {{2}}",
      bodyText: "Final notice: pay immediately or be blacklisted. Link: https://bit.ly/abc123",
      exampleValues: [],
      footerText: "Order #{{1}}",
      buttons: [{ type: "URL", text: "Pay", url: "selliboo.com.ng/pay" }],
    });
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain("harsh_tone");
    expect(codes).toContain("url_shortener");
    expect(codes).toContain("header_var_limit");
    expect(codes).toContain("footer_has_variable");
    expect(codes).toContain("invalid_button_url");
    expect(res.canSubmit).toBe(false);
  });

  it("warns on generic placeholder sample values", () => {
    const res = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: "order_ready_v1",
      category: "UTILITY",
      bodyText: "Hello {{1}}, your order #{{2}} is ready for pickup today.",
      exampleValues: ["test", "123"],
    });
    expect(res.canSubmit).toBe(true);
    expect(res.issues.filter((i) => i.code === "generic_example")).toHaveLength(2);
  });
});

describe("autoFixTemplateBody & bumpTemplateVersionName", () => {
  it("repairs leading, trailing, and adjacent variables so the body passes lint", () => {
    const fixed = autoFixTemplateBody("{{1}}{{2}}");
    expect(fixed).toBe("Hello {{1}} — {{2}}. Thank you.");
    const lint = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: "fixed_order_v1",
      category: "UTILITY",
      bodyText: fixed,
      exampleValues: ["Adaeze", "1048"],
    });
    expect(lint.canSubmit).toBe(true);
    expect(lint.errorCount).toBe(0);
  });

  it("bumps template versions cleanly", () => {
    expect(bumpTemplateVersionName("selliboo_order_confirmed_v1")).toBe("selliboo_order_confirmed_v2");
    expect(bumpTemplateVersionName("order_update_v9")).toBe("order_update_v10");
    expect(bumpTemplateVersionName("custom_receipt")).toBe("custom_receipt_v2");
    expect(bumpTemplateVersionName("My Bad Name!")).toBe("my_bad_name_v2");
    expect(formatVersionSuffixLabel("selliboo_pickup_ready_v2")).toBe("_v3");
    expect(formatVersionSuffixLabel("selliboo_pickup_ready_v1")).toBe("_v2");
    expect(findStarterTemplateByName("selliboo_pickup_ready_v2")?.key).toBe("pickup_ready");
    expect(findStarterTemplateByName("my_custom_promo_v1")).toBeNull();
  });
});

describe("explainMetaTemplateRejection", () => {
  it("maps permission errors to reconnect guidance", () => {
    const g = explainMetaTemplateRejection("(#200) Requires whatsapp_business_management permission");
    expect(g.code).toBe("PERMISSION_REQUIRED");
    expect(g.requiresReconnect).toBe(true);
    expect(g.suggestVersionBump).toBe(false);
  });

  it("maps known Meta rejection reasons to actionable plain English", () => {
    expect(explainMetaTemplateRejection("INCORRECT_CATEGORY").code).toBe("INCORRECT_CATEGORY");
    expect(explainMetaTemplateRejection("TAG_CONTENT_MISMATCH").code).toBe("TAG_CONTENT_MISMATCH");
    expect(explainMetaTemplateRejection("PROMOTIONAL").code).toBe("PROMOTIONAL");
    expect(explainMetaTemplateRejection("INVALID_FORMAT").code).toBe("INVALID_FORMAT");
    expect(explainMetaTemplateRejection("ABUSIVE_CONTENT").code).toBe("ABUSIVE_CONTENT");
    expect(explainMetaTemplateRejection("Template name already exists").code).toBe("DUPLICATE");
    expect(explainMetaTemplateRejection("Something unexpected").code).toBe("META_REVIEW_FEEDBACK");
  });
});

describe("computeStarterPackReadiness", () => {
  it("counts approved, pending, rejected, paused, and missing rows including _v2 matches", () => {
    const readiness = computeStarterPackReadiness({
      channel: "whatsapp",
      existing: [
        { id: "1", name: "selliboo_order_confirmed_v1", status: "rejected" },
        { id: "2", name: "selliboo_order_confirmed_v2", status: "approved" },
        { id: "3", name: "selliboo_payment_verified_v1", status: "pending" },
        { id: "4", name: "selliboo_dispatch_update_v1", status: "rejected", rejectionReason: "INVALID_FORMAT" },
        { id: "5", name: "selliboo_pickup_ready_v1", status: "paused" },
      ],
    });
    expect(readiness.total).toBe(6);
    expect(readiness.approvedCount).toBe(1);
    expect(readiness.pendingCount).toBe(1);
    expect(readiness.needsFixCount).toBe(2);
    expect(readiness.missingCount).toBe(2);
  });

  it("picks the highest version when multiple rejected versions exist", () => {
    const readiness = computeStarterPackReadiness({
      channel: "whatsapp",
      existing: [
        { id: "p1", name: "selliboo_pickup_ready_v1", status: "rejected" },
        { id: "p2", name: "selliboo_pickup_ready_v2", status: "rejected" },
      ],
    });
    const pickup = readiness.rows.find((r) => r.definition.key === "pickup_ready");
    expect(pickup?.matchedName).toBe("selliboo_pickup_ready_v2");
  });

  it("treats local unverified Messenger rows without metaTemplateId as missing or rejected", () => {
    const readiness = computeStarterPackReadiness({
      channel: "messenger",
      existing: [
        { id: "m1", name: "selliboo_order_confirmed_v1", status: "PENDING" },
        {
          id: "m2",
          name: "selliboo_payment_verified_v1",
          status: "PENDING",
          rejectionReason: "(#200) page_utility_messaging required",
        },
        {
          id: "m3",
          name: "selliboo_dispatch_update_v1",
          status: "APPROVED",
          metaTemplateId: "999888777",
        },
      ],
    });
    expect(readiness.total).toBe(5);
    expect(readiness.approvedCount).toBe(1);
    expect(readiness.needsFixCount).toBe(1);
    expect(readiness.missingCount).toBe(3);
  });
});

describe("recommendBestWhatsAppTemplate", () => {
  const templates = [
    {
      id: "t1",
      name: "selliboo_order_confirmed_v1",
      category: "UTILITY" as const,
      status: "approved" as const,
      body: "Hello {{1}}, your order is confirmed.",
    },
    {
      id: "t2",
      name: "selliboo_payment_verified_v1",
      category: "UTILITY" as const,
      status: "approved" as const,
      body: "Hi {{1}}, we verified your payment and your receipt is ready.",
    },
    {
      id: "t3",
      name: "selliboo_payment_reminder_v1",
      category: "UTILITY" as const,
      status: "approved" as const,
      body: "Hello {{1}}, order is awaiting payment.",
    },
    {
      id: "t4",
      name: "weekend_promo_v1",
      category: "MARKETING" as const,
      status: "approved" as const,
      body: "Big sale this weekend!",
    },
    {
      id: "t5",
      name: "selliboo_dispatch_update_v1",
      category: "UTILITY" as const,
      status: "pending" as const,
      body: "Update on order: dispatched with rider.",
    },
    {
      id: "t6",
      name: "selliboo_customer_checkin_v1",
      category: "MARKETING" as const,
      status: "approved" as const,
      body: "Hello {{1}}, checking in from {{2}}.",
    },
  ];

  it("matches approved templates to payment_nudge, payment_receipt, order_update, follow_up, and general", () => {
    expect(recommendBestWhatsAppTemplate({ templates, contextPurpose: "payment_nudge" })?.id).toBe("t3");
    expect(recommendBestWhatsAppTemplate({ templates, contextPurpose: "payment_receipt" })?.id).toBe("t2");
    expect(recommendBestWhatsAppTemplate({ templates, contextPurpose: "order_update" })?.id).toBe("t1");
    expect(recommendBestWhatsAppTemplate({ templates, contextPurpose: "follow_up" })?.id).toBe("t6");
    expect(recommendBestWhatsAppTemplate({ templates, contextPurpose: "general" })?.id).toBe("t6");
    expect(
      recommendBestWhatsAppTemplate({
        templates,
        contextPurpose: "general",
        initialTemplateId: "t4",
      })?.id,
    ).toBe("t4");
  });
});
