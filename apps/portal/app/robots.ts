import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const base =
    process.env.NEXT_PUBLIC_SITE_URL || "https://aurumbit.com";
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/checkout/", "/dashboard/", "/verificar-email"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  };
}
