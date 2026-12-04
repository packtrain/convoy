import type { MetadataRoute } from "next";
import { changelog } from "@/lib/changelog";
import { site } from "@/lib/copy";
import { featurePages, featurePagesEnabled } from "@/lib/features";

// No lastModified: a build date is not evidence the content changed.
// Changelog page lists stay out: their entries shift as new days arrive.
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${site.url}/` },
    { url: `${site.url}/changelog` },
    ...changelog.map((entry) => ({ url: `${site.url}/changelog/${entry.date}` })),
    ...(featurePagesEnabled ? featurePages.map((page) => ({ url: `${site.url}/features/${page.slug}` })) : []),
  ];
}
