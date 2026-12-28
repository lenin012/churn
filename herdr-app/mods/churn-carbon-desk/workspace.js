export function workspaceRepo(space, repos, firstTerminalCwd) {
  if (!space || space.machine) return null;
  if (space.named && space.name) {
    const named = repos.filter((repo) => repo.name === space.name);
    if (named.length === 1) return named[0];
  }
  for (const path of [firstTerminalCwd, space.folder]) {
    if (!path) continue;
    const folder = path.replace(/\/+$/, "");
    let match = null;
    for (const repo of repos) {
      if ((folder === repo.repo || folder.startsWith(`${repo.repo}/`)) && (!match || repo.repo.length > match.repo.length)) {
        match = repo;
      }
    }
    if (match) return match;
  }
  return null;
}
