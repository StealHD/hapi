import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createWorktree } from './worktree'

it('checks the Git root and sibling worktree destination before creating anything outside a project grant', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'hapi-project-worktree-'))
  try {
    const base = await realpath(temp)
    const repo = join(base, 'repo')
    const nested = join(repo, 'official')
    await mkdir(nested, { recursive: true })
    execFileSync('git', ['init', '-q', repo])
    await expect(createWorktree({
      basePath: nested, validateDirectory: async path => path === nested,
    })).resolves.toMatchObject({ ok: false, code: 'outside_workspace_roots' })
    await expect(createWorktree({
      basePath: repo, validateDirectory: async path => path === repo,
    })).resolves.toMatchObject({ ok: false, code: 'outside_workspace_roots' })
    await expect(stat(join(base, 'repo-worktrees'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(temp, { force: true, recursive: true })
  }
})
