import type { MetadataRoute } from "next"
import { SITE } from "@/lib/site"

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: SITE.urlWithSlash,
      lastModified: "2026-12-25",
      changeFrequency: "weekly",
      priority: 1,
    },
  ]
}
