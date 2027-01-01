"use client";

import {Check, ChevronRight, ShieldQuestion, TriangleAlert, X} from "lucide-react";
import {useState} from "react";
import {ChangeDiff} from "@/components/blocks/thread/message-parts/apply-changes-tool-part";
import {Button} from "@/components/ui/button";
import {countApplyChangesLines, type ApplyChangesFileChange} from "@/lib/ai-tools/apply-changes-tool";

const small = {path:"src/search.ts",diff:`@@ -1,3 +1,5 @@
 export function search(query: string) {
-  return lookup(query);
+  const term = query.trim();
+  if (!term) return [];
+  return lookup(term);
 }`};
const words = ["apple","banana","cherry","date","fig","grape","kiwi","lemon","lime","mango","melon","orange","peach","pear","plum","quince"];
const long = {path:"src/search.test.ts",diff:["@@ -1,1 +1,49 @@",' import { search } from "./search";',...words.flatMap(word=>[`+test("trim around ${word}", () => {`,`+  expect(search(" ${word} ")).toEqual(search("${word}"));`,"+});"])].join("\n")};
const added={path:"src/normalize.ts",kind:"add",diff:'export function normalize(value: string) {\n  return value.trim();\n}'};
const cases:Record<string,ApplyChangesFileChange[]>={
"Small edit":[small],"Long edit":[long],"Several files":[small,long,{path:"docs/search.md",diff:"@@ -1 +1,2 @@\n # Search\n+Blank queries return no results."}],
"New & deleted":[added,{path:"src/trim.ts",kind:"delete",diff:"export const trim = (s: string) => s.trim();"}],
"Partial":[{...long,diff:long.diff.split("\n").slice(0,8).join("\n").replace("+1,49","+1,7")}]
};

export default function EditApprovals(){
const [example,setExample]=useState("Small edit");
const [layout,setLayout]=useState("One open");
const [decision,setDecision]=useState("");
const files=cases[example];
const partial=example==="Partial";
const codex=files.length>1;
const today=layout==="Today";
const raw=JSON.stringify({changes:files},null,2);
return <main className="h-dvh overflow-auto bg-background text-foreground">
<div className="mx-auto max-w-3xl space-y-5 px-3 py-6 sm:px-8 sm:py-12">
<h1 className="text-lg font-semibold">Edit approvals</h1>
{[Object.keys(cases),["One open","All open","Today"]].map((options,i)=><div key={options[0]} className="flex flex-wrap items-center gap-1">
<span className="w-14 text-xs text-muted-foreground">{i?"Layout":"Case"}</span>
{options.map(option=><Button key={option} size="sm" variant={(i?layout:example)===option?"secondary":"ghost"} aria-pressed={(i?layout:example)===option} onClick={()=>{(i?setLayout:setExample)(option);setDecision("")}}>{option}</Button>)}
</div>)}
<div className="border-t pt-5 text-xs text-muted-foreground">{codex?"Codex":"Claude"} · Ask to approve</div>
<section className="rounded-lg border border-border bg-card p-3">
<h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><ShieldQuestion className="size-4"/>Allow {codex?`changes to ${files.length} files`:"this edit"}?</h2>
{partial&&!today&&<p className="mb-2 flex gap-2 text-xs text-amber-700 dark:text-amber-400"><TriangleAlert className="size-4 shrink-0"/>Only 6 of 48 additions are shown. Allow applies all 48.</p>}
{today?<pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">{codex?raw.slice(0,600)+(raw.length>600?"…":""):files[0].path}</pre>:
<div key={example+layout} className="max-h-[min(44dvh,22rem)] divide-y overflow-auto rounded-md border">
{files.map((file,index)=>{
const {additions,deletions}=countApplyChangesLines([file]);
return <details key={file.path} name={layout==="One open"?"edit":undefined} open={index===0||layout==="All open"} className="group">
<summary className="sticky top-0 z-10 flex cursor-pointer items-center gap-2 bg-muted px-2 py-2 text-xs">
<ChevronRight className="size-3.5 shrink-0 group-open:rotate-90"/><span className="mr-auto break-all font-mono">{file.path}</span>
{file.kind==="add"?"New":file.kind==="delete"?"Deleted":null}
<span className="font-mono text-green-700 dark:text-green-400">+{partial?48:additions}</span><span className="font-mono text-red-600 dark:text-red-400">−{deletions}</span>
</summary>
<div className="*:rounded-none *:border-0"><ChangeDiff change={file} showPath={false}/></div>
</details>})}</div>}
<div className="mt-3 flex items-center gap-2">
{decision?<><span role="status" className="text-sm">{decision}</span><Button size="sm" variant="outline" onClick={()=>setDecision("")}>Reset</Button></>:<>
<Button size="sm" onClick={()=>setDecision("Allowed")}><Check className="size-3.5"/>Allow</Button>
<Button size="sm" variant="outline" onClick={()=>setDecision("Denied")}><X className="size-3.5"/>Deny</Button></>}
</div></section>
<p className="text-xs text-muted-foreground">Recommended for several files · One open keeps each file name in reach while you review the request.</p>
</div></main>}
