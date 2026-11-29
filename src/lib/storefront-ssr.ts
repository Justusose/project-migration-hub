import { createServerFn } from "@tanstack/react-start";
import { SLUG_REGEX, type PublicStorefrontPayload } from "./storefront-types";

export const fetchPublicStorefrontServerFn = createServerFn({ method: "GET" })
  .validator((data: { slug: string }) => ({
    slug: typeof data?.slug === "string" ? data.slug.toLowerCase().trim() : "",
  }))
  .handler(async ({ data }): Promise<PublicStorefrontPayload | null> => {
    if (!SLUG_REGEX.test(data.slug)) return null;
    const { loadPublicStorefrontPayload } = await import("../server/storefront-public.server");
    return loadPublicStorefrontPayload(data.slug);
  });
