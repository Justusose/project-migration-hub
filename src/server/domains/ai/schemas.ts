// Extracted from api.server.ts — behaviour unchanged.
import { z } from "zod";

export const GenerateSectionBodySchema = z.object({
  prompt: z.string().trim().min(3, "Describe the section you want to add").max(600),
  shopName: z.string().trim().max(160).default("Oja Shop"),
  businessType: z.string().trim().max(80).default("General retail"),
});
