import { strict as assert } from 'node:assert'
import {
  DEFAULT_REFRESH_MINUTES,
  MAX_GROUP_NAME,
  STORAGE_KEY,
  addRepo,
  applyReleaseFailure,
  applyReleaseSuccess,
  batchRemoveRepos,
  batchSetGroup,
  batchSetNote,
  buildGitHubSearchUrl,
  buildGitHubUserUrl,
  buildStarredUrl,
  buildStarRepoUrl,
  buildSections,
  computeStarPushTargets,
  createGroup,
  createInitialState,
  deleteGroup,
  errorFromHttpResponse,
  filterRepos,
  filterRepos as filterReposAlias,
  findRepoDuplicate,
  groupNameIssue,
  githubAuthHeaders,
  hasRepoAddress,
  markStarOpFailure,
  mergeRecoveredStates,
  pendingUnstarKeysOf,
  queueStarOp,
  reconcileStarOps,
  recoveredStatesFromPayload,
  removeStarOp,
  syncStarredRepos,
  interpretReleaseList,
  loadState,
  mapLimit,
  markRepoRead,
  normaliseState,
  parseGitHubSearchItems,
  parseGitHubUser,
  parseStarredItems,
  parseRepoAddress,
  releaseRequestFor,
  releaseTargetOf,
  removeRepo,
  renameGroup,
  repoKeyOf,
  repoNameIssue,
  saveState,
  setGroupFilter,
  setLastRefreshedAt,
  setRefreshMinutes,
  setSortMode,
  setStarSync,
  sortRepos,
  SEARCH_PAGE_SIZE,
  searchPageSlice,
  toggleGroupCollapsed,
  toggleUngroupedCollapsed,
  updateRepo,
} from '../src/core.mjs'

let checks = 0
function check(name, fn) {
  fn()
  checks += 1
  console.log(`ok ${checks} - ${name}`)
}
async function checkAsync(name, fn) {
  await fn()
  checks += 1
  console.log(`ok ${checks} - ${name}`)
}

check('address parsing accepts owner/repo and github.com links', () => {
  const cases = [
    ['microsoft/vscode', 'microsoft', 'vscode'],
    ['  microsoft/vscode/  ', 'microsoft', 'vscode'],
    ['microsoft/vscode.git', 'microsoft', 'vscode'],
    ['github.com/microsoft/vscode', 'microsoft', 'vscode'],
    ['https://github.com/microsoft/vscode', 'microsoft', 'vscode'],
    ['http://www.github.com/microsoft/vscode/releases', 'microsoft', 'vscode'],
    ['https://github.com/microsoft/vscode.git', 'microsoft', 'vscode'],
    ['https://github.com/microsoft/vscode?tab=readme#top', 'microsoft', 'vscode'],
  ]
  for (const [input, owner, repo] of cases) {
    const parsed = parseRepoAddress(input)
    assert.ok(parsed, input)
    assert.equal(parsed.owner, owner, input)
    assert.equal(parsed.repo, repo, input)
    assert.equal(parsed.fullName, `${owner}/${repo}`)
    assert.equal(parsed.url, `https://github.com/${owner}/${repo}`)
    assert.equal(parsed.releasesUrl, `https://github.com/${owner}/${repo}/releases`)
    assert.equal(parsed.key, `${owner}/${repo}`.toLowerCase())
  }
})

check('address parsing rejects non-repository and non-GitHub input', () => {
  const bad = [
    '', 'vscode', 'microsoft', 'owner//repo', 'a/b/c', 'a b/c', 'a/b c',
    'https://gitlab.com/microsoft/vscode', 'https://github.com.evil.test/microsoft/vscode',
    'https://github.com/microsoft', 'https://github.com/', 'ftp://github.com/microsoft/vscode',
    'github.com/microsoft', 'git@github.com:microsoft/vscode.git',
  ]
  for (const input of bad) assert.equal(parseRepoAddress(input), null, JSON.stringify(input))
})

check('default refresh is 6 hours; old 60-minute defaults migrate, explicit choices survive', () => {
  const state = createInitialState()
  assert.equal(state.refreshMinutes, 360)
  assert.equal(DEFAULT_REFRESH_MINUTES, 360)
  assert.deepEqual(state.repos, [])
  assert.deepEqual(state.groups, [])
  assert.equal(normaliseState({ refreshMinutes: 180 }).refreshMinutes, 180)
  assert.equal(normaliseState({ version: 2, refreshMinutes: 60 }).refreshMinutes, 60)
  assert.equal(normaliseState({ version: 1, refreshMinutes: 60 }).refreshMinutes, 360)
  assert.equal(normaliseState({ refreshMinutes: 60 }).refreshMinutes, 360)
  assert.equal(normaliseState({ refreshMinutes: 7 }).refreshMinutes, 7)
  assert.equal(normaliseState({ refreshMinutes: 1440 }).refreshMinutes, 1440)
  assert.equal(normaliseState({ refreshMinutes: 1441 }).refreshMinutes, 360)
  assert.equal(normaliseState({ refreshMinutes: 0 }).refreshMinutes, 360)
  assert.equal(normaliseState({ refreshMinutes: 1.5 }).refreshMinutes, 360)
  assert.equal(setRefreshMinutes(state, 45).refreshMinutes, 45)
  assert.equal(setRefreshMinutes(state, 1440).refreshMinutes, 1440)
  assert.equal(setRefreshMinutes(state, 1441).refreshMinutes, 360)
  assert.equal(setRefreshMinutes(state, 0).refreshMinutes, 360)
  assert.equal(setRefreshMinutes(state, 1.5).refreshMinutes, 360)
  assert.equal(normaliseState(null).refreshMinutes, 360)
})

check('groups: create, reject duplicates, rename, collapse, delete and ungroup', () => {
  let state = createInitialState()
  assert.equal(groupNameIssue(state, '  Tools  '), null)
  state = createGroup(state, { id: 'g1', name: '  Tools  ' })
  assert.equal(state.groups[0].name, 'Tools')
  assert.equal(createGroup(state, { id: 'g2', name: 'tools' }), state)
  assert.equal(groupNameIssue(state, 'TOOLS'), 'duplicate')
  assert.equal(groupNameIssue(state, ' ', 'g1'), 'empty')
  assert.equal(groupNameIssue(state, 'x'.repeat(MAX_GROUP_NAME + 1), 'g1'), 'tooLong')

  state = renameGroup(state, 'g1', ' Developer tools ')
  assert.equal(state.groups[0].name, 'Developer tools')
  state = renameGroup(state, 'g1', 'developer TOOLS')
  assert.equal(state.groups[0].name, 'developer TOOLS')

  state = toggleGroupCollapsed(state, 'g1')
  assert.equal(state.groups[0].collapsed, true)
  state = toggleGroupCollapsed(state, 'g1')
  assert.equal(state.groups[0].collapsed, false)

  state = addRepo(state, { id: 'r1', name: 'VS Code', owner: 'microsoft', repo: 'vscode', groupId: 'g1' })
  state = addRepo(state, { id: 'r2', name: 'Docs', owner: 'microsoft', repo: 'vscode-docs', groupId: 'g1' })
  state = addRepo(state, { id: 'r3', name: 'Other', owner: 'example', repo: 'other', groupId: 'g1' })
  state = setGroupFilter(state, 'g1')
  assert.equal(state.groupFilter, 'g1')
  state = deleteGroup(state, 'g1')
  assert.equal(state.groups.length, 0)
  assert.equal(state.groupFilter, 'all')
  assert.deepEqual(state.repos.map(repo => repo.groupId), [null, null, null])
  assert.equal(addRepo(state, { id: 'r4', name: 'Bad group', owner: 'a', repo: 'b', groupId: 'missing' }).repos.at(-1).groupId, null)
})

check('repositories: add, duplicate rejection, edit, address reset, remove', () => {
  let state = createInitialState()
  state = createGroup(state, { id: 'g1', name: 'Work' })
  assert.equal(repoNameIssue('  '), 'empty')
  assert.equal(repoNameIssue('x'.repeat(81)), 'tooLong')
  state = addRepo(state, { id: 'r1', name: '  VS Code  ', owner: 'microsoft', repo: 'vscode', groupId: 'g1' })
  assert.equal(state.repos[0].name, 'VS Code')
  assert.equal(state.repos[0].groupId, 'g1')
  assert.equal(state.repos[0].release, null)
  const parsed = parseRepoAddress('microsoft/vscode')
  assert.equal(findRepoDuplicate(state, parsed), true)
  assert.equal(findRepoDuplicate(state, parsed, 'r1'), false)
  assert.equal(addRepo(state, { id: 'other', name: 'Dup', owner: 'microsoft', repo: 'vscode' }), state)
  assert.equal(removeRepo(state, 'missing'), state)

  state = applyReleaseSuccess(state, 'r1', {
    notModified: false,
    release: { tag: 'v1.0.0', publishedAt: '2025-01-01T00:00:00Z' },
    etag: 'W/"one"',
    checkedAt: '2025-01-02T00:00:00Z',
  })
  let renamed = updateRepo(state, 'r1', { name: 'Visual Studio Code', owner: 'microsoft', repo: 'vscode', groupId: null })
  assert.equal(renamed.repos[0].name, 'Visual Studio Code')
  assert.equal(renamed.repos[0].groupId, null)
  assert.equal(renamed.repos[0].release.tag, 'v1.0.0')
  assert.equal(renamed.repos[0].releaseCheckedAt, '2025-01-02T00:00:00.000Z')

  renamed = updateRepo(renamed, 'r1', { name: 'Other', owner: 'example', repo: 'other', groupId: null })
  assert.equal(renamed.repos[0].owner, 'example')
  assert.equal(renamed.repos[0].release, null)
  assert.equal(renamed.repos[0].releaseCheckedAt, null)
  assert.equal(renamed.repos[0].hasNewRelease, false)
  assert.equal(renamed.repos[0].releaseEtag, null)

  state = addRepo(state, { id: 'r2', name: 'Docs', owner: 'microsoft', repo: 'vscode-docs' })
  assert.equal(updateRepo(state, 'r2', { name: 'Docs 2', owner: 'microsoft', repo: 'vscode' }), state)
  assert.equal(updateRepo(state, 'r1', { name: '', owner: 'microsoft', repo: 'vscode' }).repos[0].name, '')
  assert.equal(updateRepo(state, 'missing', { name: 'x' }), state)
  state = removeRepo(state, 'r2')
  assert.deepEqual(state.repos.map(repo => repo.id), ['r1'])
})

check('repositories: name or address may be omitted, but not both', () => {
  let state = createInitialState()
  assert.equal(addRepo(state, { id: 'r0', name: '  ', owner: '', repo: '' }), state)
  state = addRepo(state, { id: 'r1', name: '', owner: 'microsoft', repo: 'vscode' })
  assert.equal(state.repos[0].name, '')
  assert.equal(state.repos[0].owner, 'microsoft')
  assert.equal(state.repos[0].repo, 'vscode')
  assert.equal(hasRepoAddress(state.repos[0]), true)

  state = addRepo(state, { id: 'r2', name: 'My notes', owner: '', repo: '' })
  assert.equal(state.repos[1].name, 'My notes')
  assert.equal(state.repos[1].owner, '')
  assert.equal(state.repos[1].repo, '')
  assert.equal(hasRepoAddress(state.repos[1]), false)
  assert.deepEqual(filterRepos(state, 'notes').map(repo => repo.id), ['r2'])

  // the same address is still a duplicate; name-only entries never collide by address
  assert.equal(addRepo(state, { id: 'r3', name: 'Dup', owner: 'microsoft', repo: 'vscode' }), state)
  assert.equal(addRepo(state, { id: 'r4', name: 'Docs', owner: '', repo: '' }).repos.length, 3)
  assert.equal(addRepo(state, { id: 'r5', name: 'Bad', owner: 'microsoft', repo: 'vscode/docs' }), state)

  // an address-only entry can be completed later; clearing the address resets monitoring data
  let edited = updateRepo(state, 'r1', { name: 'VS Code', owner: 'microsoft', repo: 'vscode' })
  assert.equal(edited.repos[0].name, 'VS Code')
  edited = applyReleaseSuccess(edited, 'r1', {
    notModified: false, release: { tag: 'v1' }, etag: 'W/"1"', checkedAt: '2025-01-01T00:00:00Z',
  })
  const cleared = updateRepo(edited, 'r1', { name: 'VS Code', owner: '', repo: '' })
  assert.equal(cleared.repos[0].owner, '')
  assert.equal(cleared.repos[0].repo, '')
  assert.equal(cleared.repos[0].release, null)
  assert.equal(cleared.repos[0].lastError, null)
  assert.equal(hasRepoAddress(cleared.repos[0]), false)

  // persisted name-only entries survive normalization
  const restored = normaliseState(JSON.parse(JSON.stringify(cleared)))
  assert.equal(restored.repos.length, 2)
  assert.equal(restored.repos[0].name, 'VS Code')
  assert.equal(restored.repos[0].owner, '')
  assert.equal(restored.repos[1].owner, '')
  // emptying both fields on update is rejected
  assert.equal(updateRepo(cleared, 'r2', { name: '', owner: '', repo: '' }), cleared)
})

check('sort modes order by updated time and added time', () => {
  let state = createInitialState()
  state = addRepo(state, { id: 'r1', name: 'Alpha', owner: 'a', repo: 'one', addedAt: '2025-01-01T00:00:00Z' })
  state = addRepo(state, { id: 'r2', name: 'Beta', owner: 'b', repo: 'two', addedAt: '2025-01-03T00:00:00Z' })
  state = addRepo(state, { id: 'r3', name: 'Gamma', owner: 'c', repo: 'three', addedAt: '2025-01-02T00:00:00Z' })
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: 'v1', publishedAt: '2025-02-01T00:00:00Z' }, etag: null, checkedAt: '2025-02-01T00:00:00Z',
  })
  state = applyReleaseSuccess(state, 'r2', {
    notModified: false, release: { tag: 'v2', publishedAt: '2025-01-15T00:00:00Z' }, etag: null, checkedAt: '2025-02-01T00:00:00Z',
  })
  assert.deepEqual(sortRepos(state.repos, 'updated').map(repo => repo.id), ['r1', 'r2', 'r3'])
  assert.deepEqual(sortRepos(state.repos, 'added').map(repo => repo.id), ['r2', 'r3', 'r1'])
  assert.equal(state.sortMode, 'updated')
  state = setSortMode(state, 'added')
  assert.equal(state.sortMode, 'added')
  assert.equal(normaliseState(JSON.parse(JSON.stringify(state))).sortMode, 'added')
  assert.deepEqual(buildSections(state)[0].items.map(repo => repo.id), ['r2', 'r3', 'r1'])
  assert.equal(setSortMode(state, 'bogus').sortMode, 'updated')
  assert.equal(normaliseState({ sortMode: 'bogus' }).sortMode, 'updated')
  assert.equal(normaliseState({ sortMode: 'added' }).sortMode, 'added')
})

check('release request sends a bearer token only when provided', () => {
  const target = { id: 'r1', owner: 'a', repo: 'b', etag: 'W/"1"' }
  assert.equal(releaseRequestFor(target, '').headers.Authorization, undefined)
  assert.equal(releaseRequestFor(target, '  ').headers.Authorization, undefined)
  assert.equal(releaseRequestFor(target, ' ghp_test ').headers.Authorization, 'Bearer ghp_test')
  assert.equal(releaseRequestFor(target).headers['If-None-Match'], 'W/"1"')
})

check('batch operations move groups, edit notes, and remove repositories', () => {
  let state = createInitialState()
  state = createGroup(state, { id: 'g1', name: 'Tools' })
  state = createGroup(state, { id: 'g2', name: 'Docs' })
  state = addRepo(state, { id: 'r1', name: 'One', owner: 'a', repo: 'one' })
  state = addRepo(state, { id: 'r2', name: 'Two', owner: 'b', repo: 'two', note: 'old' })
  state = addRepo(state, { id: 'r3', name: 'Three', owner: 'c', repo: 'three', groupId: 'g2' })

  const moved = batchSetGroup(state, ['r1', 'r2'], 'g1')
  assert.equal(moved.repos.find(repo => repo.id === 'r1').groupId, 'g1')
  assert.equal(moved.repos.find(repo => repo.id === 'r2').groupId, 'g1')
  assert.equal(moved.repos.find(repo => repo.id === 'r3').groupId, 'g2')
  assert.equal(batchSetGroup(state, [], 'g1'), state)
  assert.equal(batchSetGroup(state, ['r1'], 'missing').repos.find(repo => repo.id === 'r1').groupId, null)

  const noted = batchSetNote(moved, ['r1', 'r2'], 'tag')
  assert.equal(noted.repos.find(repo => repo.id === 'r1').note, 'tag')
  assert.equal(noted.repos.find(repo => repo.id === 'r2').note, 'tag')
  const appended = batchSetNote(moved, ['r2'], 'tag', true)
  assert.equal(appended.repos.find(repo => repo.id === 'r2').note, 'old tag')
  assert.equal(batchSetNote(moved, ['r1'], '   '), moved)

  // moving everything out of the active group resets the filter to All
  const filtered = setGroupFilter(moved, 'g1')
  const emptied = batchSetGroup(filtered, ['r1', 'r2'], 'g2')
  assert.equal(emptied.groupFilter, 'all')

  const removed = batchRemoveRepos(moved, ['r1', 'r3'])
  assert.deepEqual(removed.repos.map(repo => repo.id), ['r2'])
  assert.equal(batchRemoveRepos(moved, ['missing']), moved)
  const filters = setGroupFilter(moved, 'g2')
  assert.equal(batchRemoveRepos(filters, ['r3']).groupFilter, 'all')
})

check('new-release status is kept only on the day it was detected', () => {
  const at = (day, hour) => new Date(2025, 2, day, hour, 0, 0).toISOString()
  let state = createInitialState()
  state = addRepo(state, { id: 'r1', name: 'Repo', owner: 'a', repo: 'b' })
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: 'v1' }, etag: 'W/"1"', checkedAt: at(1, 10),
  })
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: 'v2' }, etag: 'W/"2"', checkedAt: at(2, 10),
  })
  assert.equal(state.repos[0].hasNewRelease, true)
  assert.equal(state.repos[0].newReleaseAt, at(2, 10))
  const laterSameDay = applyReleaseSuccess(state, 'r1', { notModified: true, etag: 'W/"2"', checkedAt: at(2, 23) })
  assert.equal(laterSameDay.repos[0].hasNewRelease, true)
  const nextDay = applyReleaseSuccess(state, 'r1', { notModified: true, etag: 'W/"2"', checkedAt: at(3, 1) })
  assert.equal(nextDay.repos[0].hasNewRelease, false)
  assert.equal(nextDay.repos[0].newReleaseAt, null)
  const nextDayFull = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: 'v2' }, etag: 'W/"2"', checkedAt: at(3, 1),
  })
  assert.equal(nextDayFull.repos[0].hasNewRelease, false)
  assert.equal(nextDayFull.repos[0].newReleaseAt, null)
  const cleared = markRepoRead(state, 'r1')
  assert.equal(cleared.repos[0].hasNewRelease, false)
  assert.equal(cleared.repos[0].newReleaseAt, null)
})

check('GitHub account login and starred repository sync', () => {
  assert.equal(buildGitHubUserUrl(), 'https://api.github.com/user')
  assert.ok(buildStarredUrl(2, 100).includes('page=2'))
  assert.equal(buildStarRepoUrl('a', 'b'), 'https://api.github.com/user/starred/a/b')
  assert.equal(githubAuthHeaders('').Authorization, undefined)
  assert.equal(githubAuthHeaders(' ghp_1 ').Authorization, 'Bearer ghp_1')

  const user = parseGitHubUser({ login: 'octocat', name: 'The Octocat', avatar_url: 'https://avatars.githubusercontent.com/u/1', html_url: 'https://github.com/octocat' })
  assert.equal(user.login, 'octocat')
  assert.equal(user.name, 'The Octocat')
  assert.equal(parseGitHubUser({ name: 'no login' }), null)

  const items = parseStarredItems([
    { full_name: 'microsoft/vscode', name: 'vscode', description: 'Editor', stargazers_count: 100, language: 'TypeScript', archived: false },
    { full_name: 'microsoft/vscode', name: 'dup' },
    { full_name: 'bad', name: 'bad' },
  ])
  assert.equal(items.length, 1)
  assert.equal(items[0].fullName, 'microsoft/vscode')

  let state = createInitialState()
  state = createGroup(state, { id: 'g1', name: 'Stars' })
  const first = syncStarredRepos(state, items, 'g1', '2026-01-01T00:00:00Z')
  assert.equal(first.added, 1)
  assert.equal(first.removed, 0)
  assert.equal(first.state.repos[0].groupId, 'g1')
  assert.equal(first.state.repos[0].name, 'vscode')
  assert.equal(first.state.repos[0].addedAt, '2026-01-01T00:00:00.000Z')
  const second = syncStarredRepos(first.state, items, 'g1', '2026-01-02T00:00:00Z')
  assert.equal(second.added, 0)
  assert.equal(second.removed, 0)
  assert.equal(second.state, first.state)

  // local favorites are never removed by sync; GitHub extras merge in and local group/note/release survive
  let richer = addRepo(first.state, { id: 'r2', name: 'Local', owner: 'other', repo: 'local', note: 'keep' })
  richer = applyReleaseSuccess(richer, first.state.repos[0].id, {
    notModified: false, release: { tag: 'v1.0.0' }, etag: 'W/"1"', checkedAt: '2026-01-03T00:00:00Z',
  })
  const extra = { key: 'octo/hello', owner: 'octo', repo: 'hello', name: 'hello' }
  const aligned = syncStarredRepos(richer, [extra], 'g1', '2026-01-04T00:00:00Z')
  assert.equal(aligned.added, 1)
  assert.equal(aligned.removed, 0)
  assert.equal(aligned.state.repos.length, 3)
  assert.equal(aligned.state.repos.find(repo => repo.id === 'r2').note, 'keep')
  assert.equal(aligned.state.repos.find(repo => repo.repo === 'vscode').release.tag, 'v1.0.0')

  // a pure local bookmark (no GitHub address) is preserved too
  const bookmarked = addRepo(aligned.state, { id: 'r3', name: 'Just a note', owner: '', repo: '' })
  const kept = syncStarredRepos(bookmarked, [], 'g1', '2026-01-05T00:00:00Z')
  assert.equal(kept.removed, 0)
  assert.deepEqual(kept.state.repos.map(repo => repo.id), bookmarked.repos.map(repo => repo.id))
})

check('star sync queue keeps local favorites and tracks every pending operation', () => {
  let state = createInitialState()
  state = createGroup(state, { id: 'g1', name: 'Stars' })
  state = addRepo(state, { id: 'r1', name: 'One', owner: 'a', repo: 'one' })
  state = addRepo(state, { id: 'r2', name: 'Bookmark', owner: '', repo: '' })
  assert.deepEqual(computeStarPushTargets(state, new Set()).map(target => target.key), ['a/one'])
  assert.deepEqual(computeStarPushTargets(state, new Set(['a/one'])), [])

  state = queueStarOp(state, 'a', 'one', 'star', '2026-01-01T00:00:00Z')
  assert.equal(state.pendingStarOps.length, 1)
  assert.equal(queueStarOp(state, 'a', 'one', 'star'), state, 'same pending op is not duplicated')
  state = markStarOpFailure(state, 'a/one', { code: 'network', at: '2026-01-02T00:00:00Z' }, '2026-01-02T00:00:00Z')
  assert.equal(state.pendingStarOps[0].attempts, 1)
  assert.equal(state.pendingStarOps[0].lastError.code, 'network')

  const removed = removeRepo(state, 'r1')
  assert.equal(removed.repos.length, 1, 'name-only bookmark is kept')
  assert.equal(removed.pendingStarOps.length, 1)
  assert.equal(removed.pendingStarOps[0].op, 'unstar')
  assert.equal(pendingUnstarKeysOf(removed).has('a/one'), true)
  // A repository still starred on GitHub must not be re-imported while its unstar is pending.
  const merged = syncStarredRepos(removed, [{ owner: 'a', repo: 'one', name: 'One' }], 'g1', '2026-01-03T00:00:00Z')
  assert.equal(merged.added, 0)
  assert.equal(merged.state.repos.some(repo => repo.owner === 'a' && repo.repo === 'one'), false)

  // Re-favoriting the same repository cancels the tombstone and makes it a push target again.
  const readded = addRepo(removed, { id: 'r3', name: 'One', owner: 'a', repo: 'one', groupId: 'g1' })
  assert.equal(readded.pendingStarOps.length, 0)
  assert.deepEqual(computeStarPushTargets(readded, new Set()).map(target => target.key), ['a/one'])

  // Changing the address queues an unstar for the old address and pushes the new address.
  let edited = addRepo(createInitialState(), { id: 'r4', name: 'Repo', owner: 'x', repo: 'old' })
  edited = updateRepo(edited, 'r4', { owner: 'x', repo: 'new' })
  assert.equal(edited.pendingStarOps.length, 1)
  assert.equal(edited.pendingStarOps[0].key, 'x/old')
  assert.equal(edited.pendingStarOps[0].op, 'unstar')
  assert.deepEqual(computeStarPushTargets(edited, new Set()).map(target => target.key), ['x/new'])

  // Batch delete queues one unstar per addressed repository.
  let batch = addRepo(createInitialState(), { id: 'r5', name: 'A', owner: 'a', repo: 'a' })
  batch = addRepo(batch, { id: 'r6', name: 'B', owner: 'b', repo: 'b' })
  batch = batchRemoveRepos(batch, ['r5', 'r6'])
  assert.equal(batch.pendingStarOps.length, 2)
  assert.deepEqual(batch.pendingStarOps.map(op => op.op), ['unstar', 'unstar'])

  // Normalization dedupes operations and keeps tombstones when the repository is already gone.
  const normalised = normaliseState({
    repos: [],
    pendingStarOps: [
      { owner: 'a', repo: 'gone', op: 'unstar', attempts: 2, lastError: { code: 'network' }, updatedAt: '2026-01-04T00:00:00Z' },
      { owner: 'a', repo: 'gone', op: 'unstar' },
      { owner: 'bad', repo: '', op: 'star' },
      { owner: 'c', repo: 'd', op: 'nope' },
    ],
    starSync: { lastSyncedAt: '2026-01-04T00:00:00Z', lastError: { code: 'rateLimit', status: 403 } },
  })
  assert.equal(normalised.pendingStarOps.length, 1)
  assert.equal(normalised.pendingStarOps[0].key, 'a/gone')
  assert.equal(normalised.pendingStarOps[0].op, 'unstar')
  assert.equal(normalised.starSync.lastSyncedAt, '2026-01-04T00:00:00.000Z')
  assert.equal(normalised.starSync.lastError.code, 'rateLimit')

  // Reconcile flips a stale star op to unstar when the local repository vanished.
  const stale = reconcileStarOps({
    ...createInitialState(),
    repos: [],
    pendingStarOps: [{ key: 'a/one', owner: 'a', repo: 'one', op: 'star', attempts: 0, lastError: null, updatedAt: null }],
  })
  assert.equal(stale.pendingStarOps[0].op, 'unstar')
  const afterRemove = removeStarOp(stale, 'a/one')
  assert.equal(afterRemove.pendingStarOps.length, 0)

  const synced = setStarSync(createInitialState(), {
    lastSyncedAt: '2026-01-05T00:00:00Z', lastAttemptAt: '2026-01-05T00:00:00Z', lastError: null,
  })
  assert.equal(synced.starSync.lastSyncedAt, '2026-01-05T00:00:00.000Z')
  assert.equal(synced.starSync.lastError, null)
})

check('release check: baseline, same tag, new tag, mark read, error, 304', () => {
  let state = createInitialState()
  state = addRepo(state, { id: 'r1', name: 'VS Code', owner: 'microsoft', repo: 'vscode' })
  const t1 = '2025-01-01T00:00:00.000Z'
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: '1.0.0', name: 'First', publishedAt: '2024-12-31T00:00:00Z', htmlUrl: 'https://github.com/microsoft/vscode/releases/tag/1.0.0' },
    etag: 'W/"one"', checkedAt: t1,
  })
  assert.equal(state.repos[0].release.tag, '1.0.0')
  assert.equal(state.repos[0].release.publishedAt, '2024-12-31T00:00:00.000Z')
  assert.equal(state.repos[0].release.htmlUrl, 'https://github.com/microsoft/vscode/releases/tag/1.0.0')
  assert.equal(state.repos[0].hasNewRelease, false, 'first observation is a baseline, not a new release')

  const t2 = '2025-01-02T00:00:00.000Z'
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: '1.0.0', publishedAt: '2024-12-31T00:00:00Z' }, etag: 'W/"one"', checkedAt: t2,
  })
  assert.equal(state.repos[0].hasNewRelease, false)
  assert.equal(state.repos[0].releaseCheckedAt, t2)

  const t3 = '2025-01-03T00:00:00.000Z'
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: '2.0.0', publishedAt: '2025-01-03T00:00:00Z' }, etag: 'W/"two"', checkedAt: t3,
  })
  assert.equal(state.repos[0].release.tag, '2.0.0')
  assert.equal(state.repos[0].hasNewRelease, true)
  assert.equal(state.repos[0].releaseEtag, 'W/"two"')

  state = markRepoRead(state, 'r1')
  assert.equal(state.repos[0].hasNewRelease, false)

  const t4 = '2025-01-04T00:00:00.000Z'
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: '2.0.0', publishedAt: '2025-01-03T00:00:00Z' }, etag: 'W/"two"', checkedAt: t4,
  })
  assert.equal(state.repos[0].hasNewRelease, false)

  state = applyReleaseFailure(state, 'r1', { code: 'network', at: '2025-01-05T00:00:00Z' })
  assert.equal(state.repos[0].release.tag, '2.0.0')
  assert.equal(state.repos[0].releaseCheckedAt, t4)
  assert.equal(state.repos[0].lastError.code, 'network')
  assert.equal(state.repos[0].lastAttemptAt, '2025-01-05T00:00:00.000Z')

  const t6 = '2025-01-06T00:00:00.000Z'
  state = applyReleaseSuccess(state, 'r1', { notModified: true, etag: 'W/"three"', checkedAt: t6 })
  assert.equal(state.repos[0].lastError, null)
  assert.equal(state.repos[0].releaseCheckedAt, t6)
  assert.equal(state.repos[0].releaseEtag, 'W/"three"')
  assert.equal(state.repos[0].release.tag, '2.0.0')
})

check('release check: first empty check then first release is marked new', () => {
  let state = createInitialState()
  state = addRepo(state, { id: 'r1', name: 'New repo', owner: 'example', repo: 'new' })
  const t1 = '2025-02-01T00:00:00Z'
  state = applyReleaseSuccess(state, 'r1', { notModified: false, release: null, etag: 'W/"empty"', checkedAt: t1 })
  assert.equal(state.repos[0].release, null)
  assert.equal(state.repos[0].hasNewRelease, false)
  assert.equal(state.repos[0].releaseCheckedAt, '2025-02-01T00:00:00.000Z')
  const t2 = '2025-02-02T00:00:00Z'
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: '0.1.0', publishedAt: '2025-02-02T00:00:00Z' }, etag: 'W/"first"', checkedAt: t2,
  })
  assert.equal(state.repos[0].hasNewRelease, true)
  assert.equal(state.repos[0].releaseCheckedAt, '2025-02-02T00:00:00.000Z')
})

check('release check: failed first check does not make the next release new', () => {
  let state = createInitialState()
  state = addRepo(state, { id: 'r1', name: 'New repo', owner: 'example', repo: 'new' })
  state = applyReleaseFailure(state, 'r1', { code: 'network', at: '2025-02-01T00:00:00Z' })
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: '0.1.0' }, etag: 'W/"first"', checkedAt: '2025-02-02T00:00:00Z',
  })
  assert.equal(state.repos[0].hasNewRelease, false)
})

check('release target and request use only the GitHub Releases list endpoint', () => {
  const repo = { id: 'r1', owner: 'microsoft', repo: 'vscode', releaseEtag: 'W/"abc"' }
  const target = releaseTargetOf(repo)
  assert.deepEqual(target, { id: 'r1', owner: 'microsoft', repo: 'vscode', etag: 'W/"abc"', key: 'microsoft/vscode' })
  const request = releaseRequestFor(target)
  assert.equal(request.url, 'https://api.github.com/repos/microsoft/vscode/releases?per_page=1')
  assert.equal(request.headers.Accept, 'application/vnd.github+json')
  assert.equal(request.headers['If-None-Match'], 'W/"abc"')
  assert.ok(!/commits|tags|branches/.test(request.url))
  assert.equal(releaseRequestFor({ ...target, etag: null }).headers['If-None-Match'], undefined)
})

check('release list interpretation handles drafts, published date fallback, and links', () => {
  assert.equal(interpretReleaseList(null), null)
  assert.equal(interpretReleaseList([]), null)
  assert.equal(interpretReleaseList([{ draft: true, tag_name: 'draft' }]), null)
  assert.deepEqual(interpretReleaseList([
    { draft: true, tag_name: 'skip' },
    { tag_name: ' v1.2.3 ', name: ' Release ', created_at: '2025-03-01T00:00:00Z', published_at: null, html_url: 'https://github.com/a/b/releases/tag/v1.2.3' },
  ]), {
    tag: 'v1.2.3', name: 'Release', publishedAt: '2025-03-01T00:00:00.000Z',
    htmlUrl: 'https://github.com/a/b/releases/tag/v1.2.3',
  })
  assert.deepEqual(interpretReleaseList([{ tag_name: 'v1', html_url: 'https://evil.test/x' }]), {
    tag: 'v1', name: '', publishedAt: null, htmlUrl: null,
  })
})

check('HTTP error mapping supports 404, rate limits, and ordinary status codes', () => {
  assert.deepEqual(errorFromHttpResponse(404, null, '2025-01-01T00:00:00Z'), {
    code: 'notFound', status: 404, at: '2025-01-01T00:00:00.000Z',
  })
  const headers = new Map([['x-ratelimit-remaining', '0'], ['x-ratelimit-reset', '1735693200']])
  const rate = errorFromHttpResponse(403, headers, '2025-01-01T00:00:00Z')
  assert.equal(rate.code, 'rateLimit')
  assert.equal(rate.status, 403)
  assert.equal(rate.resetAt, new Date(1735693200 * 1000).toISOString())
  assert.equal(errorFromHttpResponse(429, null, '2025-01-01T00:00:00Z').code, 'rateLimit')
  assert.equal(errorFromHttpResponse(403, { 'x-ratelimit-remaining': '12' }, '2025-01-01T00:00:00Z').code, 'http')
  assert.deepEqual(errorFromHttpResponse(500, null, '2025-01-01T00:00:00Z'), {
    code: 'http', status: 500, at: '2025-01-01T00:00:00.000Z',
  })
})

check('group filters, search, folding, and sections follow saved data', () => {
  let state = createInitialState()
  state = createGroup(state, { id: 'g1', name: 'Tools' })
  state = createGroup(state, { id: 'g2', name: 'Empty' })
  state = addRepo(state, { id: 'r1', name: 'VS Code', owner: 'microsoft', repo: 'vscode', groupId: 'g1' })
  state = addRepo(state, { id: 'r2', name: 'Docs', owner: 'microsoft', repo: 'vscode-docs' })
  state = addRepo(state, { id: 'r3', name: 'Other', owner: 'example', repo: 'other', groupId: 'g1' })

  assert.deepEqual(filterRepos(state).map(repo => repo.id), ['r1', 'r2', 'r3'])
  assert.deepEqual(filterRepos(state, 'vscode').map(repo => repo.id), ['r1', 'r2'])
  assert.deepEqual(filterRepos(state, 'tools').map(repo => repo.id), ['r1', 'r3'])
  assert.deepEqual(filterRepos(state, 'microsoft vscode').map(repo => repo.id), ['r1', 'r2'])
  assert.deepEqual(filterRepos(state, 'missing').map(repo => repo.id), [])
  assert.equal(filterReposAlias, filterRepos)

  let sections = buildSections(state)
  assert.deepEqual(sections.map(section => [section.key, section.items.map(repo => repo.id)]), [
    ['ungrouped', ['r2']],
    ['g1', ['r1', 'r3']],
  ])
  assert.equal(sections[0].collapsed, false)

  sections = buildSections(state, 'vscode')
  assert.deepEqual(sections.map(section => [section.key, section.items.map(repo => repo.id)]), [
    ['ungrouped', ['r2']],
    ['g1', ['r1']],
  ])

  state = setGroupFilter(state, 'ungrouped')
  assert.deepEqual(buildSections(state).map(section => [section.key, section.items.map(repo => repo.id)]), [
    ['ungrouped', ['r2']],
  ])
  state = setGroupFilter(state, 'g1')
  assert.deepEqual(buildSections(state).map(section => [section.key, section.items.map(repo => repo.id)]), [
    ['g1', ['r1', 'r3']],
  ])
  state = setGroupFilter(state, 'unknown')
  assert.equal(state.groupFilter, 'all')

  state = toggleUngroupedCollapsed(state)
  assert.equal(buildSections(state)[0].collapsed, true)
  state = toggleGroupCollapsed(state, 'g1')
  assert.equal(buildSections(state).find(section => section.key === 'g1').collapsed, true)

  // A group with zero repositories is hidden, and an active filter falls back to "all".
  let cleared = setGroupFilter(state, 'g1')
  cleared = removeRepo(removeRepo(cleared, 'r1'), 'r3')
  assert.equal(cleared.groupFilter, 'all')
  assert.deepEqual(buildSections(cleared).map(section => [section.key, section.items.map(repo => repo.id)]), [
    ['ungrouped', ['r2']],
  ])
})

check('persistence round-trips and normalizes malformed data', () => {
  let state = createInitialState()
  state = createGroup(state, { id: 'g1', name: 'Tools' })
  state = addRepo(state, { id: 'r1', name: 'VS Code', owner: 'microsoft', repo: 'vscode', groupId: 'g1' })
  state = setRefreshMinutes(state, 180)
  state = applyReleaseSuccess(state, 'r1', {
    notModified: false, release: { tag: 'v1', publishedAt: '2025-01-01T00:00:00Z' }, etag: 'W/"x"', checkedAt: '2025-01-02T00:00:00Z',
  })
  state = applyReleaseFailure(state, 'r1', { code: 'http', status: 500, at: '2025-01-03T00:00:00Z' })
  state = setLastRefreshedAt(state, '2025-01-03T01:00:00Z')
  const memory = new Map()
  const storage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => { memory.set(key, value) },
  }
  assert.equal(saveState(storage, state), true)
  assert.ok(memory.has(STORAGE_KEY))
  const loaded = loadState(storage)
  assert.deepEqual(loaded, normaliseState(JSON.parse(memory.get(STORAGE_KEY))))
  assert.equal(loaded.groups[0].name, 'Tools')
  assert.equal(loaded.repos[0].name, 'VS Code')
  assert.equal(loaded.repos[0].release.tag, 'v1')
  assert.equal(loaded.repos[0].lastError.code, 'http')
  assert.equal(loaded.refreshMinutes, 180)
  assert.equal(loaded.lastRefreshedAt, '2025-01-03T01:00:00.000Z')

  const repaired = normaliseState({
    refreshMinutes: 2000,
    groupFilter: 'missing',
    ungroupedCollapsed: true,
    groups: [
      { id: 'g1', name: 'Tools', collapsed: true },
      { id: 'g1', name: 'Duplicate id' },
      { id: 'g2', name: 'tools' },
      { id: 'g3', name: 'x'.repeat(200) },
      null,
    ],
    repos: [
      { id: 'r1', name: 'One', owner: 'a', repo: 'b', groupId: 'g1', hasNewRelease: true, release: { tag: 'v1' }, releaseCheckedAt: null },
      { id: 'r1', name: 'Dup id', owner: 'a', repo: 'c' },
      { id: 'r2', name: 'Dup key', owner: 'A', repo: 'B' },
      { id: 'r3', name: '', owner: 'c', repo: 'd', groupId: 'missing', release: { tag: '' } },
      { id: 'r4', name: 'Legacy', url: 'https://github.com/e/f', groupId: 'g1' },
    ],
  })
  assert.equal(repaired.refreshMinutes, 360)
  assert.equal(repaired.groupFilter, 'all')
  assert.equal(repaired.ungroupedCollapsed, true)
  assert.deepEqual(repaired.groups.map(group => [group.id, group.name, group.collapsed]), [['g1', 'Tools', true]])
  assert.deepEqual(repaired.repos.map(repo => repo.id), ['r1', 'r3', 'r4'])
  assert.equal(repaired.repos[0].groupName, undefined)
  assert.equal(repaired.repos[0].groupId, 'g1')
  assert.equal(repaired.repos[0].hasNewRelease, false, 'an unverified release cannot carry a new marker')
  assert.equal(repaired.repos[1].name, '')
  assert.equal(repaired.repos[1].groupId, null)
  assert.equal(repaired.repos[2].owner, 'e')
  assert.equal(repaired.repos[2].repo, 'f')
  assert.equal(repaired.repos[2].groupId, 'g1')

  assert.equal(loadState({ getItem: () => '{not json' }).repos.length, 0)
  assert.equal(loadState(null).repos.length, 0)
  assert.equal(saveState(null, state), false)
  assert.equal(saveState({ setItem: () => { throw new Error('quota') } }, state), false)
})

check('GitHub search URLs encode terms and search results are normalized', () => {
  const url = buildGitHubSearchUrl('  open source 中文  ')
  assert.ok(url.startsWith('https://api.github.com/search/repositories?q='))
  assert.ok(url.includes('&per_page=30&page=1'))
  assert.ok(buildGitHubSearchUrl('test', 1000, 3).includes('&per_page=100&page=3'))
  assert.ok(url.includes(encodeURIComponent('open source 中文')))

  const items = parseGitHubSearchItems({
    items: [
      { full_name: 'microsoft/vscode', name: 'vscode', description: ' Visual Studio Code ', stargazers_count: 123, language: 'TypeScript', archived: false },
      { full_name: 'microsoft/vscode', name: 'duplicate' },
      { full_name: 'bad', name: 'bad' },
      { html_url: 'https://github.com/example/repo', name: '', description: null, stargazers_count: 'nope', language: null, archived: true },
      { full_name: 'a/b', name: 'x'.repeat(200) },
    ],
  }, 30)
  assert.deepEqual(items.map(item => item.fullName), ['microsoft/vscode', 'example/repo', 'a/b'])
  assert.equal(items[0].name, 'vscode')
  assert.equal(items[0].description, 'Visual Studio Code')
  assert.equal(items[0].stars, 123)
  assert.equal(items[0].language, 'TypeScript')
  assert.equal(items[0].archived, false)
  assert.equal(items[0].url, 'https://github.com/microsoft/vscode')
  assert.equal(items[1].name, 'repo')
  assert.equal(items[1].stars, 0)
  assert.equal(items[1].language, '')
  assert.equal(items[1].archived, true)
  assert.equal(items[2].name, 'b')
  assert.deepEqual(parseGitHubSearchItems(null), [])
  assert.deepEqual(parseGitHubSearchItems({ items: [] }), [])
})

await checkAsync('mapLimit bounds concurrency and visits every item once', async () => {
  let active = 0
  let peak = 0
  const seen = []
  await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, item % 3))
    seen.push(item)
    active -= 1
  })
  assert.equal(peak, 3)
  assert.deepEqual(seen.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7])
  await mapLimit([], 5, async () => { throw new Error('should not run') })
})

check('recovered backups merge as a union and never delete current favorites', () => {
  let current = createInitialState()
  current = createGroup(current, { id: 'g-dev', name: 'Dev' })
  current = addRepo(current, { id: 'r1', name: 'A', owner: 'a', repo: 'b', groupId: 'g-dev', note: '' })
  current = addRepo(current, { id: 'r2', name: 'Notes', owner: '', repo: '' })

  const recovered = {
    app: 'repo-favorites-recovery',
    states: [
      {
        version: 2,
        groups: [{ id: 'old-dev', name: 'dev' }, { id: 'old-tools', name: 'Tools' }],
        repos: [
          { id: 'old-a', name: 'A', owner: 'a', repo: 'b', groupId: 'old-dev', note: 'from backup', release: { tag: 'v1.0.0', publishedAt: '2025-01-01T00:00:00Z' }, releaseCheckedAt: '2025-01-02T00:00:00Z' },
          { id: 'old-c', name: 'C', owner: 'c', repo: 'd', groupId: 'old-tools' },
          { id: 'old-note', name: 'Notes', owner: '', repo: '' },
        ],
      },
      {
        version: 2,
        groups: [{ id: 'new-tools', name: 'Tools' }],
        repos: [{ id: 'old-e', name: 'E', owner: 'e', repo: 'f', groupId: 'new-tools' }],
      },
    ],
  }
  assert.equal(recoveredStatesFromPayload(recovered).length, 2)
  assert.equal(recoveredStatesFromPayload(recovered.states).length, 2)
  assert.equal(recoveredStatesFromPayload({ repos: [], groups: [] }).length, 1)
  assert.deepEqual(recoveredStatesFromPayload(null), [])

  const merged = mergeRecoveredStates(current, recovered)
  assert.equal(merged.added, 2)
  assert.equal(merged.duplicates, 2)
  assert.equal(merged.groupsAdded, 1)
  assert.equal(merged.groups, 2)
  assert.deepEqual(merged.state.groups.map(g => g.name).sort(), ['Dev', 'Tools'])
  const a = merged.state.repos.find(r => r.owner === 'a' && r.repo === 'b')
  assert.equal(a.note, 'from backup')
  assert.equal(a.groupId, 'g-dev')
  assert.equal(a.release.tag, 'v1.0.0')
  const c = merged.state.repos.find(r => r.owner === 'c' && r.repo === 'd')
  assert.equal(merged.state.groups.find(g => g.id === c.groupId).name, 'Tools')
  const e = merged.state.repos.find(r => r.owner === 'e' && r.repo === 'f')
  assert.equal(c.groupId, e.groupId)
  assert.equal(merged.state.repos.filter(r => r.name === 'Notes').length, 1)
  assert.equal(merged.total, 4)
  assert.equal(merged.state.repos.length, 4)
})

check('search results default to six compact items per page', () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ key: `a/b${i}` }))
  assert.equal(SEARCH_PAGE_SIZE, 6)
  const first = searchPageSlice(items)
  assert.equal(first.page, 1)
  assert.equal(first.totalPages, 3)
  assert.equal(first.items.length, 6)
  assert.equal(first.hasPrev, false)
  assert.equal(first.hasNext, true)
  assert.deepEqual(first.items.map(item => item.key), items.slice(0, 6).map(item => item.key))
  const last = searchPageSlice(items, SEARCH_PAGE_SIZE, 3)
  assert.equal(last.items.length, 2)
  assert.equal(last.hasPrev, true)
  assert.equal(last.hasNext, false)
  assert.equal(searchPageSlice(items, SEARCH_PAGE_SIZE, 99).page, 3)
  assert.equal(searchPageSlice([], SEARCH_PAGE_SIZE, 5).page, 1)
  assert.equal(searchPageSlice(items, 0, -1).items.length, 6)
})

console.log(`\n${checks} core checks passed.`)
