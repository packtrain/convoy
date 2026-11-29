import { notFound } from "next/navigation";
import { changelog } from "@/lib/changelog";
import { ChangelogEntryPage, entryMetadata } from "../entries";

export const dynamicParams = false;

export function generateStaticParams() {
  return changelog.map((entry) => ({ date: entry.date }));
}

const find = async (params: PageProps<"/changelog/[date]">["params"]) => {
  const { date } = await params;
  return changelog.find((entry) => entry.date === date) ?? notFound();
};

export async function generateMetadata({ params }: PageProps<"/changelog/[date]">) {
  return entryMetadata(await find(params));
}

export default async function ChangelogDay({ params }: PageProps<"/changelog/[date]">) {
  return <ChangelogEntryPage entry={await find(params)} />;
}
