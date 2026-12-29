/** Default branch -> Notion Status values used when a repository has no override. */
export const DEFAULT_BRANCH_STATUS_MAP: Readonly<Record<string, string>> = {
  dev: 'Develop',
  develop: 'Develop',
  staging: 'Staging',
  master: 'Production',
  main: 'Production',
};

export function statusForBranch(branch: string): string | undefined {
  return DEFAULT_BRANCH_STATUS_MAP[branch.trim().toLowerCase()];
}
