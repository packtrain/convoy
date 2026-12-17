# Project Files

A project file is a blob stored for a project, with a stable public link.
Today the only kind is an image in a Markdown artifact
([Task artifacts → Images](task-artifacts.md#images)). No screen lists or
manages project files yet; that is OS-2260.

## Data model

`projectFiles`, one row per file:

| Field | Notes |
|---|---|
| `projectId` | The project the file belongs to. Not a task or an artifact: moving an artifact leaves its images where they are. |
| `storageId` | The blob, indexed `by_storageId`. |
| `fileName` | The uploaded name, checked with `isSafeFileName`. |
| `contentType` | From the stored blob, not the caller: PNG, JPEG, GIF, WebP, AVIF or SVG (`IMAGE_EXTENSIONS_BY_CONTENT_TYPE` in `convex/lib/constants.ts`). |
| `size` | Bytes, from the stored blob, so storage usage can be counted later. |
| `createdBy`, `createdAt` | The uploader and when. |

`projectFiles` is a reference table in `convex/lib/storageRepo.ts`, so
`isStorageReferenced` and `isStorageClaimed` see its blobs and nothing else
deletes them or claims them a second time.

## Upload

Two calls in `convex/projects/files.ts`, both scoped by exactly one of
`taskId` or `projectId`: the caller needs `TASK_UPDATE` on that project, the
permission that edits its artifacts. The row stores only the project.

1. `generateUploadUrl({ taskId } | { projectId })` returns a storage upload URL.
2. After the upload, `createProjectFile({ taskId | projectId, storageId, fileName })`
   records the row and returns `{ ok: true, fileId, url }`, with `url` the
   `/files/<fileId>` link.
   - A missing blob, or one any table already claims, throws
     "Upload the file before registering it, and register each upload once".
   - An unsafe file name, a blob over 50 MB, or one whose stored content type
     isn't a supported image type is deleted and returned as
     `{ ok: false, error }`. A throw would roll the delete back.

Callers:

- The live artifact editor, for paste, the image button and drag-and-drop. It
  passes the artifact's `projectId`, so project artifacts take images too.
- `convoy tasks artifacts upload-image <taskId> <file>`. It checks the size,
  the file name and that the extension is an image type before any request,
  then prints the Markdown line that shows the image, `![<name>](/files/<id>)`,
  or JSON (`fileId`, `url`, `markdown`) with `--json`.

There is no MCP tool. MCP can't read a local file, and an agent with a shell
has the CLI.

## Links

The Markdown stores `/files/<fileId>`, a path on the app. The Next.js route
`app/files/[fileId]/route.ts` calls the public query `getProjectFileUrl` and
redirects (302) to the blob's storage URL, cached privately for an hour. An
unknown or malformed ID answers 404.

A Convoy path instead of the storage URL:

- Links keep working if the storage host changes.
- A cleanup job can find a project's unused files by searching its artifacts
  for the file ID.

It does not make a later access check cheap. The storage URL the route
redirects to is public and doesn't expire, so whoever opened an image once
can keep it. A real check means the route streams the bytes instead of
redirecting, and files opened before then stay reachable until deleted.

Build the path with `appRoute.projectFile(fileId)`.

## Access

Links are public: anyone with the link can open the file, without signing in.
`/files/:fileId` is a public route in `proxy.ts`, and `getProjectFileUrl` has
no access check. The file ID is the only secret.

## Lifecycle

Nothing deletes a project file. Removing an image from an artifact, deleting
the artifact, or deleting its task leaves the row and the blob, so a link
never breaks.

**Known limitation:** unused files are never cleaned up, and they keep counting
toward the project's storage. OS-2259 will find and delete files no artifact
references.
