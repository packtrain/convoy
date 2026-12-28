export { GitCommandError, commitAuthorEnv, gitIdentityEnv, runGit, setGitIdentityEnv, spaceGitEnv, type GitResult } from "./exec.js";
export {
  capturePreRunCheckpoint,
  captureRunBaseline,
  captureRunChanges,
  captureRunDiffSummary,
  checkpointRef,
  diffBetweenRefs,
  readFileAtRef,
  revertToCheckpoint,
  type FileAtRef,
  type FileDiff,
  type RunBaseline,
  type RunDiffFile,
  type RunDiffSummary,
} from "./checkpoint.js";
export { COMMIT_PAGE_SIZE, findBranchFork, listCommits, readCommitPatch, readHeadCommit, type CommitPage, type CommitPatch, type CommitSummary } from "./history.js";
export { clearWorkspaceFileIndexCache, searchWorkspaceFiles } from "./file-index.js";
export { diffWorkingTree, readWorkingFile, readWorkingFileBytes, revertWorkingFile, revertWorkingTree } from "./working-tree.js";
export { branchExists, describeRepositories, discoverRepositories, folderRepoPaths, getCurrentBranch, getOriginHeadBranch, listRepositoryPaths, mapLimited, readRepoBranches, repoRelativePath, getDefaultBranch, countUnpushedCommits, getGitRemoteUrl, isRealChild, isRepositoryRoot, isWorkingTreeDirty, listBranchRefs, type BranchRef, type DiscoveredRepo } from "./repo.js";
export {
  buildDefaultWorktreePath,
  createWorktree,
  listWorktrees,
  parseWorktreeList,
  removeWorktree,
  saveWorktreeChanges,
  restoreSavedChanges,
  savedChangesRef,
  worktreeMatchesSave,
  dropSavedChanges,
  type SaveWorktreeResult,
  type WorktreeSave,
  type RestoreWorktreeResult,
  type CreateWorktreeInput,
  type CreateWorktreeResult,
  type WorktreeInfo,
  isProjectCheckout,
  shareRepository,
} from "./worktrees.js";
