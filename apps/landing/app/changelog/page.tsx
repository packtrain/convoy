import { ChangelogList, listMetadata } from "./entries";

export const metadata = listMetadata(1);

export default function Changelog() {
  return <ChangelogList page={1} />;
}
