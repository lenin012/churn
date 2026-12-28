export function workspaceRepo(space, repos) {
  if (!space?.folder || space.machine) return null;
  const folder = space.folder.replace(/\/+$/, "");
  let match = null;
  for (const repo of repos) {
    if ((folder === repo.repo || folder.startsWith(`${repo.repo}/`)) && (!match || repo.repo.length > match.repo.length)) {
      match = repo;
    }
  }
  return match;
}
