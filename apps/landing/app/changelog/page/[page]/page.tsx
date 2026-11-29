import { changelog, pageCount } from "@/lib/changelog";
import { ChangelogList, listMetadata } from "../../entries";

// Page 1 is /changelog; /changelog/page/1 redirects there (next.config.ts). Other pages 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return Array.from({ length: pageCount(changelog) - 1 }, (_, i) => ({ page: String(i + 2) }));
}

export async function generateMetadata({ params }: PageProps<"/changelog/page/[page]">) {
  return listMetadata(Number((await params).page));
}

export default async function ChangelogPage({ params }: PageProps<"/changelog/page/[page]">) {
  return <ChangelogList page={Number((await params).page)} />;
}
