import type { Metadata } from "next";
import { TaskPage } from "@/components/blocks/tasks/task-page";

export async function generateMetadata(props: { params: Promise<{ taskRef: string }> }): Promise<Metadata> {
  const { taskRef } = await props.params;
  return { title: `${taskRef.toUpperCase()} · Convoy` };
}

export default function Page() {
  return <TaskPage />;
}
