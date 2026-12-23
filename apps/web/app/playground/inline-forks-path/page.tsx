"use client";

import dynamic from "next/dynamic";

// Message footers use the browser's local time.
const ThreadDemo = dynamic(() => import("./thread-demo"), { ssr: false });

export default function ForkPlayground() {
  return <ThreadDemo />;
}
