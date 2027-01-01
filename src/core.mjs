/**
 * Pure data rules for Repo favorites.
 *
 * This module is intentionally free of imports and browser globals: the build
 * copies it into the browser entry, and the Node tests exercise it directly.
 */

export const STORAGE_KEY = 'dsh.repo-favorites.state.v1'
export const STATE_VERSION = 2
export const DEFAULT_REFRESH_MINUTES = 360
export const REFRESH_MINUTE_OPTIONS = Object.freeze([15, 30, 60, 120, 180, 360, 720])
export const MIN_REFRESH_MINUTES = 1
export const MAX_REFRESH_MINUTES = 1440
export const MAX_REPO_NAME = 80
export const MAX_GROUP_NAME = 40
export const MAX_NOTE_LENGTH = 500
export const SEARCH_RESULT_LIMIT = 30
export const SEARCH_RESULT_MAX = 1000
export const SEARCH_PAGE_SIZE = 6
export const SORT_MODES = Object.freeze(['updated', 'added'])

const REPO_PART = /^[A-Za-z0-9_.-]+$/
const ERROR_CODES = new Set(['network', 'notFound', 'rateLimit', 'http', 'parse', 'unknown'])

/** Trim and collapse whitespace in a user-facing name. */
export function cleanName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

/** Trim, collapse whitespace and cap a repository note. */
export function cleanNote(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_NOTE_LENGTH)
}

/** Normalize one GitHub owner/repository pair. */
function partsFromSegments(ownerValue, repoValue) {
  const owner = String(ownerValue ?? '').trim()
  const repo = String(repoValue ?? '').trim().replace(/\.git$/i, '')
  if (!owner || !repo) return null
  if (!REPO_PART.test(owner) || !REPO_PART.test(repo)) return null
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null
  const key = `${owner.toLowerCase()}/${repo.toLowerCase()}`
  return {
    owner,
    repo,
    key,
    fullName: `${owner}/${repo}`,
    url: `https://github.com/${owner}/${repo}`,
    releasesUrl: `https://github.com/${owner}/${repo}/releases`,
  }
}

/** Parse owner/repo, github.com/owner/repo, or an http(s) GitHub link. */
export function parseRepoAddress(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return null

  let url = null
  if (/^https?:\/\//i.test(raw)) {
    try {
      url = new URL(raw)
    } catch {
      return null
    }
  } else if (/^(?:www\.)?github\.com(?:\/|$)/i.test(raw)) {
    try {
      url = new URL(`https://${raw}`)
    } catch {
      return null
    }
  }

  if (url !== null) {
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    if (host !== 'github.com') return null
    let segments = url.pathname.split('/')
    if (segments[0] === '') segments = segments.slice(1)
    if (segments.length > 0 && segments[segments.length - 1] === '') segments.pop()
    if (segments.length < 2 || segments.some(segment => segment === '')) return null
    return partsFromSegments(segments[0], segments[1])
  }

  const segments = raw.replace(/\/+$/, '').split(/[/?#]/)
  if (segments.length !== 2 || segments.some(segment => segment === '')) return null
  return partsFromSegments(segments[0], segments[1])
}

/** Stable comparison key for one repository. */
export function repoKeyOf(owner, repo) {
  return `${String(owner ?? '').trim().toLowerCase()}/${String(repo ?? '').trim().toLowerCase()}`
}

/** Validation result for a repository display name. */
export function repoNameIssue(raw) {
  const name = cleanName(raw)
  if (!name) return 'empty'
  if (name.length > MAX_REPO_NAME) return 'tooLong'
  return null
}

/** Whether a saved repository has a GitHub owner/repo address. */
export function hasRepoAddress(repo) {
  return !!(repo && typeof repo.owner === 'string' && repo.owner.trim()
    && typeof repo.repo === 'string' && repo.repo.trim())
}

/**
 * Resolve one repository draft. A name, an address, or both may be supplied:
 * - address only: the display name defaults to owner/repo
 * - name only: saved as a bookmark without GitHub monitoring
 */
export function resolveRepoDraft(state, input, excludeId = null) {
  const rawName = cleanName(input?.name)
  const owner = String(input?.owner ?? '').trim()
  const repo = String(input?.repo ?? '').trim()
  const hasAddressInput = owner !== '' || repo !== ''
  let parts = null
  if (hasAddressInput) {
    parts = partsFromSegments(owner, repo)
    if (parts === null) return { error: 'addressInvalid', name: rawName, parts: null }
  }
  if (rawName.length > MAX_REPO_NAME) return { error: 'tooLong', name: rawName, parts }
  // The display name may stay empty when an address is present; the page then
  // shows the GitHub repository name (not the full owner/repo) as the title.
  if (!rawName && parts === null) return { error: 'nameOrAddress', name: '', parts: null }
  if (parts !== null && findRepoDuplicate(state, parts, excludeId)) {
    return { error: 'duplicate', name: rawName, parts }
  }
  return { error: null, name: rawName, parts }
}

/** Validation result for a group name. */
export function groupNameIssue(state, raw, excludeId = null) {
  const name = cleanName(raw)
  if (!name) return 'empty'
  if (name.length > MAX_GROUP_NAME) return 'tooLong'
  const key = name.toLowerCase()
  if (state.groups.some(group => group.id !== excludeId && group.name.toLowerCase() === key)) return 'duplicate'
  return null
}

/** Whether another saved repository already uses this repository key. */
export function findRepoDuplicate(state, parts, excludeId = null) {
  return state.repos.some(repo => repo.id !== excludeId && repoKeyOf(repo.owner, repo.repo) === parts.key)
}

/** Add or replace the durable star/unstar operation for one repository key. */
export function queueStarOp(state, owner, repo, op, now = new Date().toISOString()) {
  const parts = partsFromSegments(owner, repo)
  if (parts === null || (op !== 'star' && op !== 'unstar')) return state
  const ops = Array.isArray(state.pendingStarOps) ? state.pendingStarOps : []
  const existing = ops.find(item => item.key === parts.key)
  if (existing && existing.op === op) return state
  const nextOp = {
    key: parts.key,
    owner: parts.owner,
    repo: parts.repo,
    op,
    attempts: 0,
    lastError: null,
    updatedAt: validIso(now) ?? new Date().toISOString(),
  }
  return { ...state, pendingStarOps: [...ops.filter(item => item.key !== parts.key), nextOp] }
}

export function removeStarOp(state, key) {
  const ops = Array.isArray(state.pendingStarOps) ? state.pendingStarOps : []
  if (!ops.some(item => item.key === key)) return state
  return { ...state, pendingStarOps: ops.filter(item => item.key !== key) }
}

export function markStarOpFailure(state, key, rawError, now = new Date().toISOString()) {
  const ops = Array.isArray(state.pendingStarOps) ? state.pendingStarOps : []
  if (!ops.some(item => item.key === key)) return state
  const error = normaliseError(rawError) ?? { code: 'unknown' }
  return {
    ...state,
    pendingStarOps: ops.map(item => item.key === key ? {
      ...item,
      attempts: Math.min(999, (item.attempts || 0) + 1),
      lastError: error,
      updatedAt: validIso(now) ?? new Date().toISOString(),
    } : item),
  }
}

export function setStarSync(state, patch = {}) {
  const current = normaliseStarSync(state.starSync)
  const next = { ...current }
  if (Object.prototype.hasOwnProperty.call(patch, 'lastSyncedAt')) next.lastSyncedAt = validIso(patch.lastSyncedAt)
  if (Object.prototype.hasOwnProperty.call(patch, 'lastAttemptAt')) next.lastAttemptAt = validIso(patch.lastAttemptAt)
  if (Object.prototype.hasOwnProperty.call(patch, 'lastError')) next.lastError = normaliseError(patch.lastError)
  return { ...state, starSync: next }
}

/** Keys that were explicitly removed locally and still await a GitHub unstar. */
export function pendingUnstarKeysOf(state) {
  return new Set((Array.isArray(state.pendingStarOps) ? state.pendingStarOps : [])
    .filter(item => item.op === 'unstar')
    .map(item => item.key))
}

/** Every local favorite that has a GitHub address and can be starred. */
export function starTargetsOf(state) {
  return state.repos.filter(hasRepoAddress).map(repo => ({
    id: repo.id,
    key: repoKeyOf(repo.owner, repo.repo),
    owner: repo.owner,
    repo: repo.repo,
  }))
}

/** Local repositories that still need a GitHub star (not present in remoteKeys). */
export function computeStarPushTargets(state, remoteKeys) {
  const remote = remoteKeys instanceof Set ? remoteKeys : new Set(Array.isArray(remoteKeys) ? remoteKeys : [])
  return starTargetsOf(state).filter(target => !remote.has(target.key))
}

/** Re-align queued operations with the current local membership. */
export function reconcileStarOps(state) {
  const ops = Array.isArray(state.pendingStarOps) ? state.pendingStarOps : []
  if (ops.length === 0) return state
  const localKeys = new Set(state.repos.filter(hasRepoAddress).map(repo => repoKeyOf(repo.owner, repo.repo)))
  let changed = false
  const nextOps = ops.map(op => {
    const exists = localKeys.has(op.key)
    if (op.op === 'star' && !exists) {
      changed = true
      return { ...op, op: 'unstar', attempts: 0, lastError: null }
    }
    if (op.op === 'unstar' && exists) {
      changed = true
      return { ...op, op: 'star', attempts: 0, lastError: null }
    }
    return op
  })
  return changed ? { ...state, pendingStarOps: nextOps } : state
}

/** Fresh state with the default 60-minute release refresh interval. */
export function createInitialState() {
  return {
    version: STATE_VERSION,
    repos: [],
    groups: [],
    ungroupedCollapsed: false,
    groupFilter: 'all',
    sortMode: 'updated',
    refreshMinutes: DEFAULT_REFRESH_MINUTES,
    lastRefreshedAt: null,
    pendingStarOps: [],
    starSync: { lastSyncedAt: null, lastAttemptAt: null, lastError: null },
  }
}

function validIso(value) {
  if (typeof value !== 'string') return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

/** Whether two ISO timestamps fall on the same local calendar day. */
function sameLocalDay(isoA, isoB) {
  const a = validIso(isoA)
  const b = validIso(isoB)
  if (a === null || b === null) return false
  const da = new Date(a)
  const db = new Date(b)
  return da.getFullYear() === db.getFullYear()
    && da.getMonth() === db.getMonth()
    && da.getDate() === db.getDate()
}

function normaliseEtag(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 300) : null
}

function normaliseError(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const code = ERROR_CODES.has(raw.code) ? raw.code : 'unknown'
  const error = { code }
  if (Number.isInteger(raw.status) && raw.status >= 100 && raw.status <= 599) error.status = raw.status
  const resetAt = validIso(raw.resetAt)
  if (resetAt) error.resetAt = resetAt
  const message = typeof raw.message === 'string' ? raw.message.trim().slice(0, 300) : ''
  if (message) error.message = message
  const at = validIso(raw.at)
  if (at) error.at = at
  return error
}

function normalisePendingStarOps(raw) {
  const byKey = new Map()
  if (!Array.isArray(raw)) return []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const parts = partsFromSegments(item.owner, item.repo)
    if (parts === null) continue
    const op = item.op === 'unstar' ? 'unstar' : item.op === 'star' ? 'star' : null
    if (op === null) continue
    const attempts = Number.isInteger(item.attempts) && item.attempts >= 0 ? Math.min(item.attempts, 999) : 0
    byKey.set(parts.key, {
      key: parts.key,
      owner: parts.owner,
      repo: parts.repo,
      op,
      attempts,
      lastError: normaliseError(item.lastError),
      updatedAt: validIso(item.updatedAt),
    })
  }
  return Array.from(byKey.values())
}

function normaliseStarSync(raw) {
  const base = { lastSyncedAt: null, lastAttemptAt: null, lastError: null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  return {
    lastSyncedAt: validIso(raw.lastSyncedAt),
    lastAttemptAt: validIso(raw.lastAttemptAt),
    lastError: normaliseError(raw.lastError),
  }
}

function normaliseRelease(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const tag = typeof raw.tag === 'string' ? raw.tag.trim().slice(0, 120) : ''
  if (!tag) return null
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 160) : ''
  const publishedAt = validIso(raw.publishedAt)
  let htmlUrl = null
  if (typeof raw.htmlUrl === 'string') {
    try {
      const url = new URL(raw.htmlUrl)
      const host = url.hostname.toLowerCase().replace(/^www\./, '')
      if (url.protocol === 'https:' && host === 'github.com') htmlUrl = url.href
    } catch {
      htmlUrl = null
    }
  }
  return { tag, name, publishedAt, htmlUrl }
}

function blankRepo(input) {
  return {
    id: input.id,
    name: input.name,
    owner: input.owner,
    repo: input.repo,
    groupId: input.groupId ?? null,
    note: input.note ?? '',
    addedAt: input.addedAt ?? null,
    release: null,
    releaseCheckedAt: null,
    releaseEtag: null,
    hasNewRelease: false,
    newReleaseAt: null,
    lastAttemptAt: null,
    lastError: null,
  }
}

/** Validate and repair persisted JSON. Unknown or malformed entries are dropped, never invented. */
export function normaliseState(raw) {
  const base = createInitialState()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base

  const groups = []
  const groupIds = new Set()
  const groupNames = new Set()
  if (Array.isArray(raw.groups)) {
    for (const item of raw.groups) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      const name = cleanName(item.name)
      const nameKey = name.toLowerCase()
      if (!id || !name || name.length > MAX_GROUP_NAME || groupIds.has(id) || groupNames.has(nameKey)) continue
      groupIds.add(id)
      groupNames.add(nameKey)
      groups.push({ id, name, collapsed: item.collapsed === true })
    }
  }

  const repos = []
  const repoIds = new Set()
  const repoKeys = new Set()
  if (Array.isArray(raw.repos)) {
    for (const item of raw.repos) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      let parts = null
      let invalidAddress = false
      if (typeof item.owner === 'string' || typeof item.repo === 'string') {
        const ownerText = typeof item.owner === 'string' ? item.owner.trim() : ''
        const repoText = typeof item.repo === 'string' ? item.repo.trim() : ''
        if (ownerText || repoText) {
          parts = partsFromSegments(ownerText, repoText)
          if (parts === null) invalidAddress = true
        }
      } else if (typeof item.url === 'string' && item.url.trim()) {
        parts = parseRepoAddress(item.url)
        if (parts === null) invalidAddress = true
      }
      if (!id || invalidAddress || repoIds.has(id)) continue
      if (parts !== null && repoKeys.has(parts.key)) continue

      const rawName = cleanName(item.name)
      const name = rawName.length <= MAX_REPO_NAME ? rawName : ''
      if (!name && parts === null) continue
      const release = normaliseRelease(item.release)
      const releaseCheckedAt = validIso(item.releaseCheckedAt)
      const repo = blankRepo({
        id,
        name,
        owner: parts !== null ? parts.owner : '',
        repo: parts !== null ? parts.repo : '',
        groupId: typeof item.groupId === 'string' && groupIds.has(item.groupId) ? item.groupId : null,
        note: cleanNote(item.note),
        addedAt: validIso(item.addedAt),
      })
      repo.release = release
      repo.releaseCheckedAt = releaseCheckedAt
      repo.releaseEtag = normaliseEtag(item.releaseEtag)
      repo.newReleaseAt = validIso(item.newReleaseAt) ?? (item.hasNewRelease === true ? releaseCheckedAt : null)
      repo.hasNewRelease = release !== null && item.hasNewRelease === true && releaseCheckedAt !== null
      if (!repo.hasNewRelease) repo.newReleaseAt = null
      repo.lastAttemptAt = validIso(item.lastAttemptAt)
      repo.lastError = normaliseError(item.lastError)
      repos.push(repo)
      repoIds.add(id)
      if (parts !== null) repoKeys.add(parts.key)
    }
  }

  let refreshMinutes = DEFAULT_REFRESH_MINUTES
  const storedMinutes = Number(raw.refreshMinutes)
  if (Number.isInteger(storedMinutes) && storedMinutes >= MIN_REFRESH_MINUTES && storedMinutes <= MAX_REFRESH_MINUTES) {
    // v1 shipped with a 60-minute default; treat an untouched 60 as the new 6-hour default.
    const rawVersion = Number(raw.version)
    const oldVersion = !Number.isFinite(rawVersion) || rawVersion < STATE_VERSION
    const oldDefault = oldVersion && storedMinutes === 60
    refreshMinutes = oldDefault ? DEFAULT_REFRESH_MINUTES : storedMinutes
  }

  let groupFilter = 'all'
  if (raw.groupFilter === 'ungrouped') groupFilter = 'ungrouped'
  else if (typeof raw.groupFilter === 'string' && groupIds.has(raw.groupFilter)) groupFilter = raw.groupFilter

  const sortMode = SORT_MODES.includes(raw.sortMode) ? raw.sortMode : 'updated'

  const next = {
    version: STATE_VERSION,
    repos,
    groups,
    ungroupedCollapsed: raw.ungroupedCollapsed === true,
    groupFilter,
    sortMode,
    refreshMinutes,
    lastRefreshedAt: validIso(raw.lastRefreshedAt),
    pendingStarOps: normalisePendingStarOps(raw.pendingStarOps),
    starSync: normaliseStarSync(raw.starSync),
  }
  return reconcileStarOps(reconcileGroupFilter(next))
}

/** Extract one or more state objects from a recovery report, array, or single backup export. */
export function recoveredStatesFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return []
  if (Array.isArray(payload.states)) return payload.states
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload.repos) || Array.isArray(payload.groups)) return [payload]
  return []
}

/**
 * Merge recovered favorites into current state without deleting anything.
 * Repositories are unioned by GitHub key (or paper-bookmark name), groups are
 * matched by name and remapped, and empty fields of existing entries are filled
 * from recovered copies.
 */
export function mergeRecoveredStates(current, recovered) {
  const base = normaliseState(current)
  const states = recoveredStatesFromPayload(recovered)
  let next = { ...base, repos: base.repos.slice(), groups: base.groups.map(group => ({ ...group })) }
  let added = 0
  let duplicates = 0
  let groupsAdded = 0
  let filled = 0
  const initiallyEmpty = base.repos.length === 0 && base.groups.length === 0

  const uniqueGroupId = (preferred, attempt) => {
    let id = preferred || `group-recovered-${attempt}`
    let suffix = attempt
    while (next.groups.some(group => group.id === id)) {
      suffix += 1
      id = `${preferred || 'group-recovered'}-r${suffix}`
    }
    return id
  }
  const uniqueRepoId = (preferred, attempt) => {
    let id = preferred || `repo-recovered-${attempt}`
    let suffix = attempt
    while (next.repos.some(repo => repo.id === id)) {
      suffix += 1
      id = `${preferred || 'repo-recovered'}-r${suffix}`
    }
    return id
  }

  for (const raw of states) {
    const incoming = normaliseState(raw)
    if (initiallyEmpty && added === 0 && incoming.repos.length > 0) {
      next.sortMode = incoming.sortMode
      next.refreshMinutes = incoming.refreshMinutes
    }
    const groupMap = new Map()
    for (const group of incoming.groups) {
      const matched = next.groups.find(item => item.name.toLowerCase() === group.name.toLowerCase())
      if (matched) {
        groupMap.set(group.id, matched.id)
        continue
      }
      const id = uniqueGroupId(group.id, groupsAdded + 1)
      next.groups.push({ ...group, id })
      groupMap.set(group.id, id)
      if (!base.groups.some(item => item.name.toLowerCase() === group.name.toLowerCase())) groupsAdded += 1
    }

    for (const repo of incoming.repos) {
      const mappedGroupId = repo.groupId && groupMap.has(repo.groupId) ? groupMap.get(repo.groupId) : null
      if (hasRepoAddress(repo)) {
        const key = repoKeyOf(repo.owner, repo.repo)
        const existingIndex = next.repos.findIndex(item => hasRepoAddress(item)
          && repoKeyOf(item.owner, item.repo) === key)
        if (existingIndex >= 0) {
          duplicates += 1
          const existing = { ...next.repos[existingIndex] }
          let changed = false
          if (!cleanName(existing.name) && cleanName(repo.name)) { existing.name = cleanName(repo.name); changed = true }
          if (!existing.note && repo.note) { existing.note = repo.note; changed = true }
          if (!existing.addedAt && repo.addedAt) { existing.addedAt = repo.addedAt; changed = true }
          if (!existing.groupId && mappedGroupId) { existing.groupId = mappedGroupId; changed = true }
          if (!existing.release && repo.release) {
            existing.release = repo.release
            existing.releaseCheckedAt = repo.releaseCheckedAt
            existing.releaseEtag = repo.releaseEtag
            existing.hasNewRelease = repo.hasNewRelease
            existing.newReleaseAt = repo.newReleaseAt
            changed = true
          }
          if (changed) { next.repos[existingIndex] = existing; filled += 1 }
          continue
        }
        const id = uniqueRepoId(repo.id, added + 1)
        next.repos.push({ ...repo, id, groupId: mappedGroupId ?? repo.groupId ?? null })
        added += 1
        continue
      }

      const nameKey = cleanName(repo.name).toLowerCase()
      const bookmarkIndex = next.repos.findIndex(item => !hasRepoAddress(item)
        && cleanName(item.name).toLowerCase() === nameKey)
      if (bookmarkIndex >= 0) {
        duplicates += 1
        continue
      }
      const id = uniqueRepoId(repo.id, added + 1)
      next.repos.push({ ...repo, id, groupId: mappedGroupId ?? repo.groupId ?? null })
      added += 1
    }

    const knownOps = new Set((next.pendingStarOps || []).map(op => op.key))
    const extraOps = []
    for (const op of incoming.pendingStarOps || []) {
      if (!knownOps.has(op.key)) {
        knownOps.add(op.key)
        extraOps.push(op)
      }
    }
    if (extraOps.length > 0) {
      next.pendingStarOps = [...(next.pendingStarOps || []), ...extraOps]
    }
  }

  next = normaliseState(next)
  return {
    state: next,
    added,
    duplicates,
    groupsAdded,
    filled,
    total: next.repos.length,
    groups: next.groups.length,
  }
}

/** Read saved state from a Storage-like object. Corrupt data starts a clean page. */
export function loadState(storage) {
  if (!storage || typeof storage.getItem !== 'function') return createInitialState()
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return createInitialState()
    return normaliseState(JSON.parse(raw))
  } catch {
    return createInitialState()
  }
}

/** Persist state; returns false when storage is unavailable or full. */
export function saveState(storage, state) {
  if (!storage || typeof storage.setItem !== 'function') return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

export function setGroupFilter(state, filter) {
  const next = filter === 'ungrouped' || state.groups.some(group => group.id === filter) ? filter : 'all'
  return next === state.groupFilter ? state : { ...state, groupFilter: next }
}

export function setSortMode(state, mode) {
  const next = SORT_MODES.includes(mode) ? mode : 'updated'
  return next === state.sortMode ? state : { ...state, sortMode: next }
}

/** Reset the active group filter to "all" when that group no longer has any saved repository. */
function reconcileGroupFilter(state) {
  const filter = state.groupFilter
  if (filter === 'all') return state
  if (filter === 'ungrouped') {
    return state.repos.some(repo => repo.groupId === null) ? state : { ...state, groupFilter: 'all' }
  }
  return state.repos.some(repo => repo.groupId === filter) ? state : { ...state, groupFilter: 'all' }
}

/** Sort repositories for display: newest Release time or newest addition first. */
export function sortRepos(repos, sortMode = 'updated') {
  const list = Array.from(repos || [])
  const timeOf = value => {
    if (typeof value !== 'string' || !value) return 0
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  const updatedAt = repo => timeOf(repo?.release?.publishedAt) || timeOf(repo?.releaseCheckedAt)
  const addedAt = repo => timeOf(repo?.addedAt)
  if (sortMode === 'added') return list.sort((a, b) => addedAt(b) - addedAt(a))
  return list.sort((a, b) => updatedAt(b) - updatedAt(a))
}

export function setRefreshMinutes(state, minutes) {
  const value = Number(minutes)
  const next = Number.isInteger(value) && value >= MIN_REFRESH_MINUTES && value <= MAX_REFRESH_MINUTES
    ? value
    : DEFAULT_REFRESH_MINUTES
  return next === state.refreshMinutes ? state : { ...state, refreshMinutes: next }
}

export function toggleUngroupedCollapsed(state) {
  return { ...state, ungroupedCollapsed: !state.ungroupedCollapsed }
}

export function toggleGroupCollapsed(state, id) {
  if (!state.groups.some(group => group.id === id)) return state
  return {
    ...state,
    groups: state.groups.map(group => group.id === id ? { ...group, collapsed: !group.collapsed } : group),
  }
}

export function createGroup(state, input) {
  const id = String(input?.id ?? '').trim()
  if (!id || groupNameIssue(state, input?.name) !== null) return state
  const name = cleanName(input.name)
  return { ...state, groups: [...state.groups, { id, name, collapsed: false }] }
}

export function renameGroup(state, id, rawName) {
  if (!state.groups.some(group => group.id === id)) return state
  if (groupNameIssue(state, rawName, id) !== null) return state
  const name = cleanName(rawName)
  return { ...state, groups: state.groups.map(group => group.id === id ? { ...group, name } : group) }
}

export function deleteGroup(state, id) {
  if (!state.groups.some(group => group.id === id)) return state
  return {
    ...state,
    groups: state.groups.filter(group => group.id !== id),
    repos: state.repos.map(repo => repo.groupId === id ? { ...repo, groupId: null } : repo),
    groupFilter: state.groupFilter === id ? 'all' : state.groupFilter,
  }
}

export function addRepo(state, input) {
  const id = String(input?.id ?? '').trim()
  if (!id) return state
  const draft = resolveRepoDraft(state, input, null)
  if (draft.error !== null) return state
  const groupId = typeof input.groupId === 'string' && state.groups.some(group => group.id === input.groupId)
    ? input.groupId
    : null
  let next = {
    ...state,
    repos: [...state.repos, blankRepo({
      id,
      name: draft.name,
      owner: draft.parts !== null ? draft.parts.owner : '',
      repo: draft.parts !== null ? draft.parts.repo : '',
      groupId,
      note: cleanNote(input?.note),
      addedAt: validIso(input?.addedAt) ?? new Date().toISOString(),
    })],
  }
  if (draft.parts !== null) {
    const ops = Array.isArray(next.pendingStarOps) ? next.pendingStarOps : []
    if (ops.some(op => op.key === draft.parts.key && op.op === 'unstar')) {
      next = { ...next, pendingStarOps: ops.filter(op => op.key !== draft.parts.key) }
    }
  }
  return next
}

export function updateRepo(state, id, patch) {
  const current = state.repos.find(repo => repo.id === id)
  if (!current) return state
  const owner = patch && Object.prototype.hasOwnProperty.call(patch, 'owner') ? patch.owner : current.owner
  const repo = patch && Object.prototype.hasOwnProperty.call(patch, 'repo') ? patch.repo : current.repo
  const name = patch && Object.prototype.hasOwnProperty.call(patch, 'name') ? cleanName(patch.name) : current.name
  const draft = resolveRepoDraft(state, { name, owner, repo }, id)
  if (draft.error !== null) return state
  let groupId = current.groupId
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'groupId')) {
    groupId = typeof patch.groupId === 'string' && state.groups.some(group => group.id === patch.groupId)
      ? patch.groupId
      : null
  }
  const hadAddress = hasRepoAddress(current)
  const sameRepository = draft.parts === null
    ? !hadAddress
    : hadAddress && repoKeyOf(current.owner, current.repo) === draft.parts.key
  const updated = {
    ...current,
    name: draft.name,
    owner: draft.parts !== null ? draft.parts.owner : '',
    repo: draft.parts !== null ? draft.parts.repo : '',
    groupId,
    note: patch && Object.prototype.hasOwnProperty.call(patch, 'note') ? cleanNote(patch.note) : current.note,
  }
  if (!sameRepository) {
    updated.release = null
    updated.releaseCheckedAt = null
    updated.releaseEtag = null
    updated.hasNewRelease = false
    updated.newReleaseAt = null
    updated.lastAttemptAt = null
    updated.lastError = null
  }
  let next = { ...state, repos: state.repos.map(item => item.id === id ? updated : item) }
  if (!sameRepository) {
    if (hasRepoAddress(current)) {
      next = queueStarOp(next, current.owner, current.repo, 'unstar')
    }
    if (hasRepoAddress(updated)) {
      const newKey = repoKeyOf(updated.owner, updated.repo)
      const ops = Array.isArray(next.pendingStarOps) ? next.pendingStarOps : []
      if (ops.some(op => op.key === newKey && op.op === 'unstar')) {
        next = { ...next, pendingStarOps: ops.filter(op => op.key !== newKey) }
      }
    }
  }
  return reconcileStarOps(reconcileGroupFilter(next))
}

export function removeRepo(state, id) {
  const repo = state.repos.find(item => item.id === id)
  if (!repo) return state
  let next = reconcileGroupFilter({ ...state, repos: state.repos.filter(item => item.id !== id) })
  if (hasRepoAddress(repo)) next = queueStarOp(next, repo.owner, repo.repo, 'unstar')
  return reconcileStarOps(next)
}

/** Move several repositories to a group (or to Ungrouped with null). */
export function batchSetGroup(state, ids, groupId) {
  const idSet = new Set(Array.isArray(ids) ? ids : [])
  const nextGroup = typeof groupId === 'string' && state.groups.some(group => group.id === groupId) ? groupId : null
  let changed = false
  const repos = state.repos.map(repo => {
    if (!idSet.has(repo.id) || repo.groupId === nextGroup) return repo
    changed = true
    return { ...repo, groupId: nextGroup }
  })
  return changed ? reconcileGroupFilter({ ...state, repos }) : state
}

/** Overwrite or append the note on several repositories. */
export function batchSetNote(state, ids, note, append = false) {
  const idSet = new Set(Array.isArray(ids) ? ids : [])
  const text = cleanNote(note)
  if (!text) return state
  let changed = false
  const repos = state.repos.map(repo => {
    if (!idSet.has(repo.id)) return repo
    const nextNote = append && repo.note ? cleanNote(`${repo.note} ${text}`) : text
    if (nextNote === repo.note) return repo
    changed = true
    return { ...repo, note: nextNote }
  })
  return changed ? { ...state, repos } : state
}

/** Remove several repositories at once. */
export function batchRemoveRepos(state, ids) {
  const idSet = new Set(Array.isArray(ids) ? ids : [])
  if (!state.repos.some(repo => idSet.has(repo.id))) return state
  const removed = state.repos.filter(repo => idSet.has(repo.id))
  let next = reconcileGroupFilter({ ...state, repos: state.repos.filter(repo => !idSet.has(repo.id)) })
  for (const repo of removed) {
    if (hasRepoAddress(repo)) next = queueStarOp(next, repo.owner, repo.repo, 'unstar')
  }
  return reconcileStarOps(next)
}

export function markRepoRead(state, id) {
  let changed = false
  const repos = state.repos.map(repo => {
    if (repo.id !== id || !repo.hasNewRelease) return repo
    changed = true
    return { ...repo, hasNewRelease: false, newReleaseAt: null }
  })
  return changed ? { ...state, repos } : state
}

export function setLastRefreshedAt(state, iso) {
  const time = validIso(iso)
  return time === null ? state : { ...state, lastRefreshedAt: time }
}

export function releaseTargetOf(repo) {
  return {
    id: repo.id,
    owner: repo.owner,
    repo: repo.repo,
    etag: repo.releaseEtag ?? null,
    key: repoKeyOf(repo.owner, repo.repo),
  }
}

/** Build the one GitHub endpoint this plugin monitors: a repository's Releases list. */
export function releaseRequestFor(target, token = '') {
  const url = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/releases?per_page=1`
  const headers = { Accept: 'application/vnd.github+json' }
  if (target.etag) headers['If-None-Match'] = target.etag
  const trimmedToken = String(token ?? '').trim()
  if (trimmedToken) headers.Authorization = `Bearer ${trimmedToken}`
  return { url, headers }
}

/** Convert HTTP failure metadata into a small stored error. */
export function errorFromHttpResponse(status, headers, at = new Date().toISOString()) {
  const get = name => {
    if (!headers) return null
    if (typeof headers.get === 'function') return headers.get(name) ?? headers.get(name.toLowerCase())
    const found = Object.keys(headers).find(key => key.toLowerCase() === name)
    return found === undefined ? null : String(headers[found])
  }
  const time = validIso(at) ?? new Date().toISOString()
  if (status === 404) return { code: 'notFound', status, at: time }
  if (status === 403 || status === 429) {
    const remaining = get('x-ratelimit-remaining')
    const reset = get('x-ratelimit-reset')
    const resetNumber = reset !== null && /^\d+$/.test(String(reset).trim()) ? Number(reset) : NaN
    const resetAt = Number.isFinite(resetNumber) ? new Date(resetNumber * 1000).toISOString() : null
    const rateLimited = status === 429 || remaining === '0' || remaining === 0
    return {
      code: rateLimited ? 'rateLimit' : 'http',
      status,
      ...(resetAt === null ? {} : { resetAt }),
      at: time,
    }
  }
  return { code: 'http', status, at: time }
}

/** Pick the newest Release entry from a GitHub Releases list response. */
export function interpretReleaseList(data) {
  if (!Array.isArray(data)) return null
  const entry = data.find(item => item && typeof item === 'object' && !Array.isArray(item)
    && item.draft !== true && typeof item.tag_name === 'string' && item.tag_name.trim())
  if (!entry) return null
  const tag = entry.tag_name.trim().slice(0, 120)
  const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 160) : ''
  const publishedAt = validIso(entry.published_at) ?? validIso(entry.created_at)
  let htmlUrl = null
  if (typeof entry.html_url === 'string') {
    try {
      const url = new URL(entry.html_url)
      const host = url.hostname.toLowerCase().replace(/^www\./, '')
      if (url.protocol === 'https:' && host === 'github.com') htmlUrl = url.href
    } catch {
      htmlUrl = null
    }
  }
  return { tag, name, publishedAt, htmlUrl }
}

/** Apply one successful check, marking only a different Release seen after an earlier check. */
export function applyReleaseSuccess(state, id, payload) {
  const current = state.repos.find(repo => repo.id === id)
  if (!current) return state
  const checkedAt = validIso(payload?.checkedAt) ?? new Date().toISOString()
  if (payload?.notModified === true) {
    return {
      ...state,
      repos: state.repos.map(repo => repo.id === id ? {
        ...repo,
        ...(repo.hasNewRelease && !sameLocalDay(repo.newReleaseAt ?? repo.releaseCheckedAt, checkedAt)
          ? { hasNewRelease: false, newReleaseAt: null }
          : {}),
        releaseCheckedAt: checkedAt,
        lastAttemptAt: checkedAt,
        releaseEtag: normaliseEtag(payload.etag) ?? repo.releaseEtag,
        lastError: null,
      } : repo),
    }
  }

  const release = normaliseRelease(payload?.release)
  const oldTag = current.release ? current.release.tag : null
  const nextTag = release ? release.tag : null
  const wasChecked = current.releaseCheckedAt !== null
  const isNew = release !== null && wasChecked && oldTag !== nextTag
  let hasNewRelease = false
  let newReleaseAt = null
  if (isNew) {
    hasNewRelease = true
    newReleaseAt = checkedAt
  } else if (current.hasNewRelease && release !== null && oldTag === nextTag) {
    const previousAt = current.newReleaseAt ?? current.releaseCheckedAt
    if (sameLocalDay(previousAt, checkedAt)) {
      hasNewRelease = true
      newReleaseAt = previousAt
    }
  }

  const updated = {
    ...current,
    release,
    releaseCheckedAt: checkedAt,
    releaseEtag: normaliseEtag(payload?.etag),
    hasNewRelease,
    newReleaseAt,
    lastAttemptAt: checkedAt,
    lastError: null,
  }
  return { ...state, repos: state.repos.map(repo => repo.id === id ? updated : repo) }
}

/** Record a failed check while preserving the last successful Release record. */
export function applyReleaseFailure(state, id, rawError) {
  if (!state.repos.some(repo => repo.id === id)) return state
  const normalized = normaliseError(rawError) ?? { code: 'unknown' }
  const at = normalized.at ?? new Date().toISOString()
  const error = { ...normalized, at }
  return {
    ...state,
    repos: state.repos.map(repo => repo.id === id ? { ...repo, lastAttemptAt: at, lastError: error } : repo),
  }
}

function searchHaystack(state, repo) {
  const group = repo.groupId ? state.groups.find(item => item.id === repo.groupId) : null
  return [
    repo.name,
    repo.owner,
    repo.repo,
    `${repo.owner}/${repo.repo}`,
    repo.release?.tag ?? '',
    repo.release?.name ?? '',
    group?.name ?? '',
    repo.note ?? '',
  ].join('\n').toLowerCase()
}

/** Apply the active group filter and the search query to saved repositories. */
export function filterRepos(state, query = '') {
  const terms = cleanName(query).toLowerCase().split(' ').filter(Boolean)
  return state.repos.filter(repo => {
    if (state.groupFilter === 'ungrouped' && repo.groupId !== null) return false
    if (state.groupFilter !== 'all' && state.groupFilter !== 'ungrouped' && repo.groupId !== state.groupFilter) return false
    if (terms.length === 0) return true
    const haystack = searchHaystack(state, repo)
    return terms.every(term => haystack.includes(term))
  })
}

/** Build visible group sections in display order, respecting filter, query, and folding. */
export function buildSections(state, query = '') {
  const visible = sortRepos(filterRepos(state, query), state.sortMode)
  const sections = []
  const ungrouped = visible.filter(repo => repo.groupId === null)
  if (ungrouped.length > 0 && (state.groupFilter === 'ungrouped' || state.groupFilter === 'all')) {
    sections.push({
      key: 'ungrouped',
      id: null,
      name: null,
      collapsed: state.ungroupedCollapsed,
      items: ungrouped,
    })
  }
  for (const group of state.groups) {
    if (state.groupFilter !== 'all' && state.groupFilter !== group.id) continue
    const items = visible.filter(repo => repo.groupId === group.id)
    // Groups with no matching repository are never rendered as empty sections.
    if (items.length === 0) continue
    sections.push({ key: group.id, id: group.id, name: group.name, collapsed: group.collapsed, items })
  }
  return sections
}

/** Build the user-initiated GitHub repository search URL. */
export function buildGitHubSearchUrl(query, perPage = SEARCH_RESULT_LIMIT, page = 1) {
  const size = Math.max(1, Math.min(100, Number(perPage) || SEARCH_RESULT_LIMIT))
  const index = Math.max(1, Math.floor(Number(page) || 1))
  return `https://api.github.com/search/repositories?q=${encodeURIComponent(cleanName(query))}&per_page=${size}&page=${index}`
}

/** Slice loaded search results into one compact display page (6 repositories by default). */
export function searchPageSlice(items, pageSize = SEARCH_PAGE_SIZE, page = 1) {
  const size = Math.max(1, Math.floor(Number(pageSize) || SEARCH_PAGE_SIZE))
  const all = Array.isArray(items) ? items : []
  const totalPages = Math.max(1, Math.ceil(all.length / size))
  const current = Math.min(totalPages, Math.max(1, Math.floor(Number(page) || 1)))
  const start = (current - 1) * size
  return {
    page: current,
    totalPages,
    hasPrev: current > 1,
    hasNext: current < totalPages,
    items: all.slice(start, start + size),
  }
}

/** Build the authenticated user endpoint for verifying a GitHub account. */
export function buildGitHubUserUrl() {
  return 'https://api.github.com/user'
}

/** Build the authenticated user's starred repositories endpoint. */
export function buildStarredUrl(page = 1, perPage = 100) {
  return `https://api.github.com/user/starred?per_page=${Math.max(1, Math.min(100, Number(perPage) || 100))}&page=${Math.max(1, Number(page) || 1)}&sort=created&direction=desc`
}

/** Build the endpoint for starring / unstarring one repository. */
export function buildStarRepoUrl(owner, repo) {
  return `https://api.github.com/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

/** Headers shared by authenticated GitHub API requests. */
export function githubAuthHeaders(token) {
  const headers = { Accept: 'application/vnd.github+json' }
  const trimmed = String(token ?? '').trim()
  if (trimmed) headers.Authorization = `Bearer ${trimmed}`
  return headers
}

/** Normalise the GitHub /user response into a compact account record. */
export function parseGitHubUser(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const login = typeof data.login === 'string' ? data.login.trim() : ''
  if (!login) return null
  let avatarUrl = null
  if (typeof data.avatar_url === 'string') {
    try {
      const url = new URL(data.avatar_url)
      if (url.protocol === 'https:') avatarUrl = url.href
    } catch {
      avatarUrl = null
    }
  }
  return {
    login,
    name: typeof data.name === 'string' ? data.name.trim() : '',
    avatarUrl,
    htmlUrl: typeof data.html_url === 'string' && data.html_url.startsWith('https://github.com/') ? data.html_url : `https://github.com/${login}`,
  }
}

/** Convert a GitHub starred-repositories response into the same compact rows as search results. */
export function parseStarredItems(data, limit = 100) {
  if (!Array.isArray(data)) return []
  const items = []
  const seen = new Set()
  for (const raw of data) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const parts = parseRepoAddress(
      typeof raw.full_name === 'string' ? raw.full_name
        : typeof raw.html_url === 'string' ? raw.html_url : '',
    )
    if (parts === null || seen.has(parts.key)) continue
    seen.add(parts.key)
    const rawName = cleanName(raw.name) || parts.repo
    items.push({
      key: parts.key,
      owner: parts.owner,
      repo: parts.repo,
      fullName: parts.fullName,
      url: parts.url,
      name: rawName.length <= MAX_REPO_NAME ? rawName : parts.repo.slice(0, MAX_REPO_NAME),
      description: typeof raw.description === 'string' ? raw.description.trim() : '',
      stars: Number.isFinite(raw.stargazers_count) ? raw.stargazers_count : 0,
      language: typeof raw.language === 'string' ? raw.language : '',
      archived: raw.archived === true,
    })
    if (items.length >= limit) break
  }
  return items
}

/**
 * Merge GitHub starred repositories into local favorites (union only):
 * never remove local repositories, preserve groups, notes and Release history.
 * Repositories with a GitHub address are pushed to GitHub by the caller.
 */
export function syncStarredRepos(state, items, groupId = null, now = new Date().toISOString()) {
  const nextGroup = typeof groupId === 'string' && state.groups.some(group => group.id === groupId) ? groupId : null
  const starredKeys = new Set()
  const pendingUnstar = pendingUnstarKeysOf(state)
  const starredItems = []
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.owner || !item.repo) continue
    const parts = partsFromSegments(item.owner, item.repo)
    if (parts === null || starredKeys.has(parts.key) || pendingUnstar.has(parts.key)) continue
    starredKeys.add(parts.key)
    starredItems.push({ ...item, key: parts.key, owner: parts.owner, repo: parts.repo })
  }
  let next = state
  let added = 0
  for (const item of starredItems) {
    if (findRepoDuplicate(next, item)) continue
    const id = makeIdForImport(next, 'repo')
    const draft = {
      id,
      name: typeof item.name === 'string' && cleanName(item.name) && cleanName(item.name).length <= MAX_REPO_NAME
        ? cleanName(item.name)
        : '',
      owner: item.owner,
      repo: item.repo,
      groupId: nextGroup,
      addedAt: now,
    }
    const candidate = addRepo(next, draft)
    if (candidate === next) continue
    next = candidate
    added += 1
  }
  const synced = reconcileGroupFilter(next)
  return { state: added === 0 ? state : synced, added, removed: 0 }
}

function makeIdForImport(state, prefix) {
  let random = ''
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') random = globalThis.crypto.randomUUID()
  } catch {
    random = ''
  }
  if (!random) random = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${random}-${state.repos.length}`
}

/** Convert a GitHub search response into the compact rows the page renders. */
export function parseGitHubSearchItems(data, limit = SEARCH_RESULT_LIMIT) {
  if (!data || !Array.isArray(data.items)) return []
  const items = []
  const seen = new Set()
  for (const raw of data.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const parts = parseRepoAddress(
      typeof raw.full_name === 'string' ? raw.full_name
        : typeof raw.html_url === 'string' ? raw.html_url : '',
    )
    if (parts === null || seen.has(parts.key)) continue
    seen.add(parts.key)
    const rawName = cleanName(raw.name) || parts.repo
    const name = rawName.length <= MAX_REPO_NAME ? rawName : parts.repo.slice(0, MAX_REPO_NAME)
    items.push({
      key: parts.key,
      owner: parts.owner,
      repo: parts.repo,
      fullName: parts.fullName,
      url: parts.url,
      name,
      description: typeof raw.description === 'string' ? raw.description.trim() : '',
      stars: Number.isFinite(raw.stargazers_count) ? raw.stargazers_count : 0,
      language: typeof raw.language === 'string' ? raw.language : '',
      archived: raw.archived === true,
    })
    if (items.length >= limit) break
  }
  return items
}

/** Run async workers over items with bounded concurrency. */
export async function mapLimit(items, limit, worker) {
  const list = Array.from(items)
  if (list.length === 0) return
  const width = Math.max(1, Math.min(Math.floor(Number(limit) || 1), list.length))
  let next = 0
  const run = async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= list.length) return
      await worker(list[index], index)
    }
  }
  await Promise.all(Array.from({ length: width }, run))
}
