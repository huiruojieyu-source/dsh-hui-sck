window.__ModuleLoader__.load({
  id: 'dsh-hui-sck',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    /**
 * Pure data rules for Repo favorites.
 *
 * This module is intentionally free of imports and browser globals: the build
 * copies it into the browser entry, and the Node tests exercise it directly.
 */

const STORAGE_KEY = 'dsh.repo-favorites.state.v1'
const STATE_VERSION = 2
const DEFAULT_REFRESH_MINUTES = 360
const REFRESH_MINUTE_OPTIONS = Object.freeze([15, 30, 60, 120, 180, 360, 720])
const MIN_REFRESH_MINUTES = 1
const MAX_REFRESH_MINUTES = 1440
const MAX_REPO_NAME = 80
const MAX_GROUP_NAME = 40
const MAX_NOTE_LENGTH = 500
const SEARCH_RESULT_LIMIT = 30
const SEARCH_RESULT_MAX = 1000
const SEARCH_PAGE_SIZE = 6
const SORT_MODES = Object.freeze(['updated', 'added'])

const REPO_PART = /^[A-Za-z0-9_.-]+$/
const ERROR_CODES = new Set(['network', 'notFound', 'rateLimit', 'http', 'parse', 'unknown'])

/** Trim and collapse whitespace in a user-facing name. */
function cleanName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

/** Trim, collapse whitespace and cap a repository note. */
function cleanNote(value) {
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
function parseRepoAddress(input) {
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
function repoKeyOf(owner, repo) {
  return `${String(owner ?? '').trim().toLowerCase()}/${String(repo ?? '').trim().toLowerCase()}`
}

/** Validation result for a repository display name. */
function repoNameIssue(raw) {
  const name = cleanName(raw)
  if (!name) return 'empty'
  if (name.length > MAX_REPO_NAME) return 'tooLong'
  return null
}

/** Whether a saved repository has a GitHub owner/repo address. */
function hasRepoAddress(repo) {
  return !!(repo && typeof repo.owner === 'string' && repo.owner.trim()
    && typeof repo.repo === 'string' && repo.repo.trim())
}

/**
 * Resolve one repository draft. A name, an address, or both may be supplied:
 * - address only: the display name defaults to owner/repo
 * - name only: saved as a bookmark without GitHub monitoring
 */
function resolveRepoDraft(state, input, excludeId = null) {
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
function groupNameIssue(state, raw, excludeId = null) {
  const name = cleanName(raw)
  if (!name) return 'empty'
  if (name.length > MAX_GROUP_NAME) return 'tooLong'
  const key = name.toLowerCase()
  if (state.groups.some(group => group.id !== excludeId && group.name.toLowerCase() === key)) return 'duplicate'
  return null
}

/** Whether another saved repository already uses this repository key. */
function findRepoDuplicate(state, parts, excludeId = null) {
  return state.repos.some(repo => repo.id !== excludeId && repoKeyOf(repo.owner, repo.repo) === parts.key)
}

/** Add or replace the durable star/unstar operation for one repository key. */
function queueStarOp(state, owner, repo, op, now = new Date().toISOString()) {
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

function removeStarOp(state, key) {
  const ops = Array.isArray(state.pendingStarOps) ? state.pendingStarOps : []
  if (!ops.some(item => item.key === key)) return state
  return { ...state, pendingStarOps: ops.filter(item => item.key !== key) }
}

function markStarOpFailure(state, key, rawError, now = new Date().toISOString()) {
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

function setStarSync(state, patch = {}) {
  const current = normaliseStarSync(state.starSync)
  const next = { ...current }
  if (Object.prototype.hasOwnProperty.call(patch, 'lastSyncedAt')) next.lastSyncedAt = validIso(patch.lastSyncedAt)
  if (Object.prototype.hasOwnProperty.call(patch, 'lastAttemptAt')) next.lastAttemptAt = validIso(patch.lastAttemptAt)
  if (Object.prototype.hasOwnProperty.call(patch, 'lastError')) next.lastError = normaliseError(patch.lastError)
  return { ...state, starSync: next }
}

/** Keys that were explicitly removed locally and still await a GitHub unstar. */
function pendingUnstarKeysOf(state) {
  return new Set((Array.isArray(state.pendingStarOps) ? state.pendingStarOps : [])
    .filter(item => item.op === 'unstar')
    .map(item => item.key))
}

/** Every local favorite that has a GitHub address and can be starred. */
function starTargetsOf(state) {
  return state.repos.filter(hasRepoAddress).map(repo => ({
    id: repo.id,
    key: repoKeyOf(repo.owner, repo.repo),
    owner: repo.owner,
    repo: repo.repo,
  }))
}

/** Local repositories that still need a GitHub star (not present in remoteKeys). */
function computeStarPushTargets(state, remoteKeys) {
  const remote = remoteKeys instanceof Set ? remoteKeys : new Set(Array.isArray(remoteKeys) ? remoteKeys : [])
  return starTargetsOf(state).filter(target => !remote.has(target.key))
}

/** Re-align queued operations with the current local membership. */
function reconcileStarOps(state) {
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
function createInitialState() {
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
function normaliseState(raw) {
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
function recoveredStatesFromPayload(payload) {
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
function mergeRecoveredStates(current, recovered) {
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
function loadState(storage) {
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
function saveState(storage, state) {
  if (!storage || typeof storage.setItem !== 'function') return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

function setGroupFilter(state, filter) {
  const next = filter === 'ungrouped' || state.groups.some(group => group.id === filter) ? filter : 'all'
  return next === state.groupFilter ? state : { ...state, groupFilter: next }
}

function setSortMode(state, mode) {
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
function sortRepos(repos, sortMode = 'updated') {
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

function setRefreshMinutes(state, minutes) {
  const value = Number(minutes)
  const next = Number.isInteger(value) && value >= MIN_REFRESH_MINUTES && value <= MAX_REFRESH_MINUTES
    ? value
    : DEFAULT_REFRESH_MINUTES
  return next === state.refreshMinutes ? state : { ...state, refreshMinutes: next }
}

function toggleUngroupedCollapsed(state) {
  return { ...state, ungroupedCollapsed: !state.ungroupedCollapsed }
}

function toggleGroupCollapsed(state, id) {
  if (!state.groups.some(group => group.id === id)) return state
  return {
    ...state,
    groups: state.groups.map(group => group.id === id ? { ...group, collapsed: !group.collapsed } : group),
  }
}

function createGroup(state, input) {
  const id = String(input?.id ?? '').trim()
  if (!id || groupNameIssue(state, input?.name) !== null) return state
  const name = cleanName(input.name)
  return { ...state, groups: [...state.groups, { id, name, collapsed: false }] }
}

function renameGroup(state, id, rawName) {
  if (!state.groups.some(group => group.id === id)) return state
  if (groupNameIssue(state, rawName, id) !== null) return state
  const name = cleanName(rawName)
  return { ...state, groups: state.groups.map(group => group.id === id ? { ...group, name } : group) }
}

function deleteGroup(state, id) {
  if (!state.groups.some(group => group.id === id)) return state
  return {
    ...state,
    groups: state.groups.filter(group => group.id !== id),
    repos: state.repos.map(repo => repo.groupId === id ? { ...repo, groupId: null } : repo),
    groupFilter: state.groupFilter === id ? 'all' : state.groupFilter,
  }
}

function addRepo(state, input) {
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

function updateRepo(state, id, patch) {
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

function removeRepo(state, id) {
  const repo = state.repos.find(item => item.id === id)
  if (!repo) return state
  let next = reconcileGroupFilter({ ...state, repos: state.repos.filter(item => item.id !== id) })
  if (hasRepoAddress(repo)) next = queueStarOp(next, repo.owner, repo.repo, 'unstar')
  return reconcileStarOps(next)
}

/** Move several repositories to a group (or to Ungrouped with null). */
function batchSetGroup(state, ids, groupId) {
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
function batchSetNote(state, ids, note, append = false) {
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
function batchRemoveRepos(state, ids) {
  const idSet = new Set(Array.isArray(ids) ? ids : [])
  if (!state.repos.some(repo => idSet.has(repo.id))) return state
  const removed = state.repos.filter(repo => idSet.has(repo.id))
  let next = reconcileGroupFilter({ ...state, repos: state.repos.filter(repo => !idSet.has(repo.id)) })
  for (const repo of removed) {
    if (hasRepoAddress(repo)) next = queueStarOp(next, repo.owner, repo.repo, 'unstar')
  }
  return reconcileStarOps(next)
}

function markRepoRead(state, id) {
  let changed = false
  const repos = state.repos.map(repo => {
    if (repo.id !== id || !repo.hasNewRelease) return repo
    changed = true
    return { ...repo, hasNewRelease: false, newReleaseAt: null }
  })
  return changed ? { ...state, repos } : state
}

function setLastRefreshedAt(state, iso) {
  const time = validIso(iso)
  return time === null ? state : { ...state, lastRefreshedAt: time }
}

function releaseTargetOf(repo) {
  return {
    id: repo.id,
    owner: repo.owner,
    repo: repo.repo,
    etag: repo.releaseEtag ?? null,
    key: repoKeyOf(repo.owner, repo.repo),
  }
}

/** Build the one GitHub endpoint this plugin monitors: a repository's Releases list. */
function releaseRequestFor(target, token = '') {
  const url = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/releases?per_page=1`
  const headers = { Accept: 'application/vnd.github+json' }
  if (target.etag) headers['If-None-Match'] = target.etag
  const trimmedToken = String(token ?? '').trim()
  if (trimmedToken) headers.Authorization = `Bearer ${trimmedToken}`
  return { url, headers }
}

/** Convert HTTP failure metadata into a small stored error. */
function errorFromHttpResponse(status, headers, at = new Date().toISOString()) {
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
function interpretReleaseList(data) {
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
function applyReleaseSuccess(state, id, payload) {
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
function applyReleaseFailure(state, id, rawError) {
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
function filterRepos(state, query = '') {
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
function buildSections(state, query = '') {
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
function buildGitHubSearchUrl(query, perPage = SEARCH_RESULT_LIMIT, page = 1) {
  const size = Math.max(1, Math.min(100, Number(perPage) || SEARCH_RESULT_LIMIT))
  const index = Math.max(1, Math.floor(Number(page) || 1))
  return `https://api.github.com/search/repositories?q=${encodeURIComponent(cleanName(query))}&per_page=${size}&page=${index}`
}

/** Slice loaded search results into one compact display page (6 repositories by default). */
function searchPageSlice(items, pageSize = SEARCH_PAGE_SIZE, page = 1) {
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
function buildGitHubUserUrl() {
  return 'https://api.github.com/user'
}

/** Build the authenticated user's starred repositories endpoint. */
function buildStarredUrl(page = 1, perPage = 100) {
  return `https://api.github.com/user/starred?per_page=${Math.max(1, Math.min(100, Number(perPage) || 100))}&page=${Math.max(1, Number(page) || 1)}&sort=created&direction=desc`
}

/** Build the endpoint for starring / unstarring one repository. */
function buildStarRepoUrl(owner, repo) {
  return `https://api.github.com/user/starred/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

/** Headers shared by authenticated GitHub API requests. */
function githubAuthHeaders(token) {
  const headers = { Accept: 'application/vnd.github+json' }
  const trimmed = String(token ?? '').trim()
  if (trimmed) headers.Authorization = `Bearer ${trimmed}`
  return headers
}

/** Normalise the GitHub /user response into a compact account record. */
function parseGitHubUser(data) {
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
function parseStarredItems(data, limit = 100) {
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
function syncStarredRepos(state, items, groupId = null, now = new Date().toISOString()) {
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
function parseGitHubSearchItems(data, limit = SEARCH_RESULT_LIMIT) {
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
async function mapLimit(items, limit, worker) {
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

    const PACKAGE_NAME = 'dsh-hui-sck'
    const NS = 'repoFavorites'
    const PANEL_ID = 'repo-favorites-629c3ac2'
    const FALLBACK_LOCALE = Object.freeze({ active: 'en', locales: [], revision: 0 })

    const MESSAGES = {
      en: {
        navTitle: 'Repo favorites',
        pageTitle: 'Repo favorites',
        pageSubtitle: 'Save GitHub repositories, organize them into groups, and keep an eye on their latest Release.',
        backToChat: 'Back to conversation',
        repoCount: '{count} saved',
        autoRefresh: 'Auto refresh',
        refreshCustom: 'Custom…',
        refreshCustomLabel: 'Custom interval (minutes)',
        refreshCustomHint: 'Any whole number from 1 to 1440 minutes.',
        refreshCustomInvalid: 'Enter a whole number of minutes between 1 and 1440.',
        batchEdit: 'Batch edit',
        batchExit: 'Exit batch',
        batchTitle: 'Batch edit',
        batchSelectAll: 'Select all',
        batchSelected: '{count} selected',
        batchEmpty: 'No saved repositories.',
        batchGroupLabel: 'Move to group',
        batchMove: 'Move',
        batchNoteLabel: 'Note',
        batchNotePlaceholder: 'Optional — e.g. a shared tag…',
        batchAppendNote: 'Append to existing note',
        batchSaveNote: 'Save note',
        batchDelete: 'Delete selected',
        batchDeleteConfirm: 'Confirm delete ({count})',
        everyMinutes: 'Every {count} minutes',
        everyHours: 'Every {count} hours',
        interval60: 'Every 60 minutes',
        refresh: 'Refresh releases',
        refreshing: 'Refreshing…',
        refreshTitle: 'Check the latest Release for every saved repository',
        lastRefreshed: 'Last refreshed {time}',
        neverRefreshed: 'Not refreshed yet',
        refreshProgress: 'Checking {done}/{total}…',
        storageError: 'Could not save to local storage. Changes last only until this page closes.',
        manageGroups: 'Manage groups',
        addRepo: 'Add repository',
        searchLabel: 'Search',
        searchPlaceholder: 'Search all of GitHub; press Enter to search',
        searchGithub: 'Search GitHub',
        searching: 'Searching…',
        clearSearch: 'Clear search',
        githubResultsTitle: 'GitHub results for “{query}”',
        githubNoResults: 'GitHub returned no matching repositories.',
        githubSearchError: 'GitHub search failed: {message}',
        githubRetry: 'Retry',
        githubResultsCount: 'Showing {shown} of {total}',
        githubPagePrev: 'Previous',
        githubPageNext: 'Next',
        githubPageInfo: 'Page {page} / {total}',
        githubPageLoading: 'Loading more…',
        githubSearchCap: 'GitHub limits search results to 1,000 per query.',
        githubResultMeta: '{stars} stars',
        githubLanguage: '{language}',
        githubArchived: 'Archived',
        githubOpen: 'Open',
        githubFavorite: 'Save',
        githubSaved: 'Saved',
        filterLabel: 'Filter by group',
        sortLabel: 'Sort',
        sortUpdated: 'Updated',
        sortAdded: 'Added',
        exportAction: 'Export',
        settingsButton: 'Settings',
        settingsTitle: 'Settings',
        tokenLabel: 'GitHub Token',
        tokenPlaceholder: 'ghp_… or github_pat_…',
        tokenHint: 'Optional. Stored only in this browser and sent only to api.github.com. Raises the API limit from 60 to 5,000 requests/hour; a read-only token is enough for public repositories.',
        accountTitle: 'GitHub account',
        accountLogin: 'Sign in with token',
        accountLogout: 'Sign out',
        accountSignedIn: 'Signed in as @{login}',
        accountNoGroups: 'No groups yet — sync will create “GitHub stars” automatically.',
        accountImportStars: 'Sync favorites to GitHub',
        accountImportGroup: 'New stars into group',
        accountImporting: 'Syncing…',
        accountImported: 'Synced: {added} pulled from GitHub, {pushed} pushed to GitHub. Local favorites are kept.',
        accountNoStars: 'Local favorites and GitHub stars are in sync.',
        accountPushFailed: 'Some local favorites could not be starred on GitHub ({count}). Check that the token has permission to star repositories.',
        accountSyncQueued: 'A sync is already running; it will finish shortly.',
        accountPending: '{count} sync operation(s) pending.',
        accountLastSync: 'Last synced: {time}',
        accountSyncError: 'Last sync failed: {message}',
        accountLoginRequired: 'Enter a GitHub Token first, then sign in.',
        accountAuthFailed: 'GitHub sign-in failed. Check the token and try again.',
        accountStarAlso: 'Also star on GitHub',
        accountUnstarAlso: 'Also remove GitHub star',
        restoreBackup: 'Restore backup',
        restoreHint: 'Choose a recovery or export JSON. It is merged with current favorites; nothing is deleted.',
        restoreSuccess: 'Restored: {added} repositories added, {groups} groups added, {duplicates} duplicates skipped.',
        restoreError: 'Restore failed: {message}',
        restoreEmpty: 'No favorites were found in this file.',
        accountDefaultGroupName: 'GitHub stars',
        refreshNow: 'Refresh now',
        rateLimitBanner: 'Some Release checks failed: GitHub rate limit reached. Add a GitHub Token to raise the limit.',
        errorBanner: 'Some Release checks failed ({count}).',
        updatedLabel: 'Updated',
        filterAll: 'All',
        ungrouped: 'Ungrouped',
        ungroupedEmpty: 'No ungrouped repositories.',
        groupEmpty: 'No repositories in this group yet.',
        collapseGroup: 'Collapse {name}',
        expandGroup: 'Expand {name}',
        newRelease: 'New release',
        newReleaseHint: 'A different Release was published since the previous check.',
        markRead: 'Mark as read',
        releaseLabel: 'Latest Release {tag}',
        releasedAt: 'Released {time}',
        releaseDateUnknown: 'Release date unknown',
        noRelease: 'No published Release',
        notChecked: 'Release not checked yet',
        checkFailed: 'Release check failed: {message}',
        openRepo: 'Open {name} on GitHub',
        openRepoTitle: 'Open repository in the default browser',
        openReleases: 'Releases',
        openReleasesTitle: 'Open the Releases page in the default browser',
        openReleasesAria: 'Open Releases for {name}',
        editRepo: 'Edit repository',
        deleteRepo: 'Delete repository',
        emptyTitle: 'No favorite repositories yet',
        emptyDesc: 'Search GitHub for a repository, then pick a group to save it.',
        emptySearchTitle: 'No saved repositories match “{query}”',
        emptySearchDesc: 'You can search GitHub for this term and save a matching repository.',
        emptySearchGithub: 'Search GitHub for “{query}”',
        repoModalAddTitle: 'Add repository',
        repoModalEditTitle: 'Edit repository',
        nameLabel: 'Display name',
        namePlaceholder: 'e.g. VS Code',
        addressLabel: 'GitHub address',
        addressPlaceholder: 'owner/repo or https://github.com/owner/repo',
        addressHint: 'Accepts owner/repo or a github.com repository link. Leave empty to save a name-only bookmark (no Release monitoring).',
        nameHint: 'Leave empty to show the GitHub repository name.',
        editAddressHint: 'Changing the address resets its saved Release history.',
        groupLabel: 'Group',
        noGroup: 'Ungrouped',
        save: 'Save',
        cancel: 'Cancel',
        close: 'Close',
        fieldEmptyName: 'Enter a display name.',
        fieldNameTooLong: 'The display name must be at most {max} characters.',
        fieldNeedNameOrAddress: 'Enter a repository name or a GitHub address (at least one).',
        fieldAddressInvalid: 'Enter owner/repo or a GitHub repository link.',
        fieldAddressDuplicate: 'This repository is already saved.',
        groupModalTitle: 'Manage groups',
        newGroupPlaceholder: 'New group name',
        createGroup: 'Create group',
        noGroups: 'No groups yet. Create one to organize your repositories.',
        renameGroup: 'Rename',
        deleteGroup: 'Delete group',
        saveRename: 'Save name',
        deleteGroupPrompt: 'Delete “{name}”? Repositories moving to Ungrouped: {count}.',
        confirmDeleteGroup: 'Delete group',
        confirmDeleteRepoTitle: 'Delete repository',
        confirmDeleteRepoBody: 'Delete “{name}” from your favorites? This also removes its saved Release record from this browser.',
        delete: 'Delete',
        groupNameEmpty: 'Enter a group name.',
        groupNameTooLong: 'The group name must be at most {max} characters.',
        groupNameDuplicate: 'A group with this name already exists.',
        noDescription: 'No description.',
        noAddress: 'No GitHub address — Release not monitored',
        nameOnly: 'Name only',
        noteLabel: 'Note',
        notePlaceholder: 'Optional — e.g. why you follow it…',
        favoriteModalTitle: 'Save to favorites',
        favoriteModalBody: 'Save {name} to your favorites:',
        favoriteConfirm: 'Save',
        favoriteNoGroup: 'No groups yet. Create one in Manage groups first.',
        errorNotFound: 'Repository not found on GitHub (404).',
        errorToken: 'GitHub Token is invalid or expired. Sign in again.',
        errorRateLimit: 'GitHub rate limit reached. Add a GitHub Token or try again later.',
        errorRateLimitReset: 'GitHub rate limit reached. Try again after {time}.',
        errorNetwork: 'Network request to GitHub failed.',
        errorHttp: 'GitHub returned HTTP {status}.',
        errorParse: 'GitHub returned an unexpected response.',
        errorUnknown: 'Unknown error while checking Release.',
      },
      zh: {
        navTitle: '收藏仓库',
        pageTitle: '收藏仓库',
        pageSubtitle: '收藏 GitHub 仓库，按分组整理，并随时查看最新 Release。',
        backToChat: '返回对话',
        repoCount: '{count} 个收藏',
        autoRefresh: '自动刷新',
        refreshCustom: '自定义…',
        refreshCustomLabel: '自定义间隔（分钟）',
        refreshCustomHint: '可填 1–1440 之间的任意整数分钟。',
        refreshCustomInvalid: '请输入 1–1440 之间的整数分钟数。',
        batchEdit: '批量编辑',
        batchExit: '退出批量',
        batchTitle: '批量编辑',
        batchSelectAll: '全选',
        batchSelected: '已选 {count} 个',
        batchEmpty: '还没有收藏仓库。',
        batchGroupLabel: '移动到分组',
        batchMove: '移动',
        batchNoteLabel: '备注',
        batchNotePlaceholder: '可选，例如统一标签…',
        batchAppendNote: '追加到已有备注',
        batchSaveNote: '保存备注',
        batchDelete: '删除所选',
        batchDeleteConfirm: '确认删除（{count}）',
        everyMinutes: '每 {count} 分钟',
        everyHours: '每 {count} 小时',
        interval60: '每 60 分钟',
        refresh: '刷新 Release',
        refreshing: '正在刷新…',
        refreshTitle: '检查所有已收藏仓库的最新 Release',
        lastRefreshed: '上次刷新：{time}',
        neverRefreshed: '尚未刷新',
        refreshProgress: '正在检查 {done}/{total}…',
        storageError: '无法保存到本地存储，本次更改仅在页面关闭前有效。',
        manageGroups: '分组管理',
        addRepo: '新增仓库',
        searchLabel: '搜索',
        searchPlaceholder: '输入关键词，回车搜索全网 GitHub',
        searchGithub: '搜索 GitHub',
        searching: '搜索中…',
        clearSearch: '清除搜索',
        githubResultsTitle: 'GitHub 搜索“{query}”的结果',
        githubNoResults: 'GitHub 没有返回匹配的仓库。',
        githubSearchError: 'GitHub 搜索失败：{message}',
        githubRetry: '重试',
        githubResultsCount: '已显示 {shown} / {total}',
        githubPagePrev: '上一页',
        githubPageNext: '下一页',
        githubPageInfo: '第 {page} / {total} 页',
        githubPageLoading: '正在加载更多…',
        githubSearchCap: 'GitHub 单次搜索最多返回 1000 个结果。',
        githubResultMeta: '{stars} 星标',
        githubLanguage: '{language}',
        githubArchived: '已归档',
        githubOpen: '打开',
        githubFavorite: '收藏',
        githubSaved: '已收藏',
        filterLabel: '按分组筛选',
        sortLabel: '排序',
        sortUpdated: '更新时间',
        sortAdded: '添加时间',
        exportAction: '导出',
        settingsButton: '设置',
        settingsTitle: '设置',
        tokenLabel: 'GitHub Token',
        tokenPlaceholder: 'ghp_… 或 github_pat_…',
        tokenHint: '可选。仅保存在本机浏览器，只发送给 api.github.com，用于把 API 额度从 60 次/小时提升到 5000 次/小时；公开仓库使用只读或无权限 Token 即可。',
        accountTitle: 'GitHub 账号',
        accountLogin: '使用 Token 登录',
        accountLogout: '退出登录',
        accountSignedIn: '已登录 @{login}',
        accountNoGroups: '还没有分组，同步时会自动创建“GitHub 星标”。',
        accountImportStars: '同步到 GitHub 星标',
        accountImportGroup: '新星标导入到分组',
        accountImporting: '正在同步…',
        accountImported: '同步完成：从 GitHub 补入 {added} 个，推送到 GitHub {pushed} 个（本机收藏全部保留）。',
        accountNoStars: '本机收藏与 GitHub 星标已一致（本机收藏无丢失）。',
        accountPushFailed: '有 {count} 个本机仓库未能同步为 GitHub 星标，请检查 Token 是否有 Star 仓库的权限。',
        accountSyncQueued: '已有同步在进行，完成后会再同步。',
        accountPending: '还有 {count} 个同步操作待完成。',
        accountLastSync: '上次同步：{time}',
        accountSyncError: '上次同步失败：{message}',
        accountLoginRequired: '请先填写 GitHub Token，再登录。',
        accountAuthFailed: 'GitHub 登录失败，请检查 Token 后重试。',
        restoreBackup: '恢复备份',
        restoreHint: '选择恢复脚本或“导出”生成的 JSON，与当前收藏合并，不删除任何已有收藏。',
        restoreSuccess: '已恢复：新增 {added} 个仓库、{groups} 个分组，跳过 {duplicates} 个重复项。',
        restoreError: '恢复失败：{message}',
        restoreEmpty: '文件中没有可恢复的收藏数据。',
        accountDefaultGroupName: 'GitHub 星标',
        accountStarAlso: '同时在 GitHub 上 Star',
        accountUnstarAlso: '同时取消 GitHub Star',
        refreshNow: '立即刷新',
        rateLimitBanner: '部分仓库检查失败：已达到 GitHub 请求频率限制，设置 GitHub Token 可提升额度。',
        errorBanner: '部分仓库检查失败（{count} 个）。',
        updatedLabel: '更新时间',
        filterAll: '全部',
        ungrouped: '未分组',
        ungroupedEmpty: '未分组中没有仓库。',
        groupEmpty: '该分组暂无仓库。',
        collapseGroup: '折叠 {name}',
        expandGroup: '展开 {name}',
        newRelease: '新版本',
        newReleaseHint: '与上次检查相比，发布了不同的 Release。',
        markRead: '标为已读',
        releaseLabel: '最新 Release {tag}',
        releasedAt: '发布于 {time}',
        releaseDateUnknown: '发布时间未知',
        noRelease: '暂无 Release',
        notChecked: '尚未检查 Release',
        checkFailed: 'Release 检查失败：{message}',
        openRepo: '在 GitHub 打开 {name}',
        openRepoTitle: '用默认浏览器打开仓库',
        openReleases: 'Releases',
        openReleasesTitle: '用默认浏览器打开发布页面',
        openReleasesAria: '打开 {name} 的 Releases 页面',
        editRepo: '编辑仓库',
        deleteRepo: '删除仓库',
        emptyTitle: '还没有收藏仓库',
        emptyDesc: '搜索 GitHub 找到仓库，选择分组后收藏。',
        emptySearchTitle: '已收藏中没有匹配“{query}”的仓库',
        emptySearchDesc: '可以在 GitHub 搜索这个词，并收藏匹配的仓库。',
        emptySearchGithub: '在 GitHub 搜索“{query}”',
        repoModalAddTitle: '新增仓库',
        repoModalEditTitle: '编辑仓库',
        nameLabel: '仓库名称',
        namePlaceholder: '例如：VS Code',
        addressLabel: 'GitHub 地址',
        addressPlaceholder: 'owner/repo 或 https://github.com/owner/repo',
        addressHint: '支持 owner/repo 或 github.com 仓库链接；留空则只收藏名称，不监控 Release。',
        nameHint: '留空时标题显示 GitHub 仓库名。',
        editAddressHint: '修改地址会重置该仓库的 Release 记录。',
        groupLabel: '所属分组',
        noGroup: '未分组',
        save: '保存',
        cancel: '取消',
        close: '关闭',
        fieldEmptyName: '请输入仓库名称。',
        fieldNameTooLong: '仓库名称不能超过 {max} 个字符。',
        fieldNeedNameOrAddress: '请填写仓库名称或 GitHub 地址（至少一项）。',
        fieldAddressInvalid: '请输入 owner/repo 或 GitHub 仓库链接。',
        fieldAddressDuplicate: '该仓库已在收藏中。',
        groupModalTitle: '分组管理',
        newGroupPlaceholder: '新分组名称',
        createGroup: '新建分组',
        noGroups: '还没有分组，新建一个来整理收藏吧。',
        renameGroup: '重命名',
        deleteGroup: '删除分组',
        saveRename: '保存名称',
        deleteGroupPrompt: '删除“{name}”？其中 {count} 个仓库将回到未分组。',
        confirmDeleteGroup: '删除分组',
        confirmDeleteRepoTitle: '删除仓库',
        confirmDeleteRepoBody: '从收藏中删除“{name}”？本机保存的 Release 记录也会一并移除。',
        delete: '删除',
        groupNameEmpty: '请输入分组名称。',
        groupNameTooLong: '分组名称不能超过 {max} 个字符。',
        groupNameDuplicate: '已存在同名分组。',
        noDescription: '暂无描述。',
        noAddress: '未填写 GitHub 地址，不监控 Release',
        nameOnly: '仅名称',
        noteLabel: '备注',
        notePlaceholder: '可选，例如用途、关注原因…',
        favoriteModalTitle: '收藏到分组',
        favoriteModalBody: '将 {name} 收藏：',
        favoriteConfirm: '收藏',
        favoriteNoGroup: '还没有分组，请先在“分组管理”中创建分组。',
        errorNotFound: 'GitHub 上未找到该仓库（404）。',
        errorToken: 'GitHub Token 无效或已过期，请重新登录。',
        errorRateLimit: '已达到 GitHub 请求频率限制，请设置 GitHub Token 或稍后再试。',
        errorRateLimitReset: '已达到 GitHub 请求频率限制，请在 {time} 后重试。',
        errorNetwork: '请求 GitHub 网络失败。',
        errorHttp: 'GitHub 返回了 HTTP {status}。',
        errorParse: 'GitHub 返回了无法识别的数据。',
        errorUnknown: '检查 Release 时发生未知错误。',
      },
    }

    function useLocaleSnapshot(locale) {
      const subscribe = React.useCallback((callback) => {
        if (!locale || typeof locale.subscribe !== 'function') return () => {}
        return locale.subscribe(callback)
      }, [locale])
      const getSnapshot = React.useCallback(() => {
        if (!locale || typeof locale.getSnapshot !== 'function') return FALLBACK_LOCALE
        try {
          return locale.getSnapshot() || FALLBACK_LOCALE
        } catch {
          return FALLBACK_LOCALE
        }
      }, [locale])
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    function localeTag(active) {
      return /^zh/i.test(String(active || '')) ? 'zh-CN' : 'en-US'
    }

    function formatDateTime(iso) {
      if (!iso) return ''
      const date = new Date(iso)
      if (!Number.isFinite(date.getTime())) return ''
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}.${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function sameLocalDay(isoA, isoB) {
      const a = new Date(isoA)
      const b = new Date(isoB)
      if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return false
      return a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate()
    }

    /** The yellow dot is shown only when the latest Release was published today (local day). */
    function isNewReleaseToday(repo) {
      if (!repo || !hasRepoAddress(repo) || !repo.release || !repo.release.publishedAt) return false
      return sameLocalDay(repo.release.publishedAt, new Date().toISOString())
    }

    function formatNumber(value, active) {
      const number = Number.isFinite(value) ? value : 0
      try {
        return new Intl.NumberFormat(localeTag(active)).format(number)
      } catch {
        return String(number)
      }
    }

    function intervalLabel(minutes, t) {
      if (minutes === 60) return t('interval60')
      if (minutes % 60 === 0) return t('everyHours', { count: minutes / 60 })
      return t('everyMinutes', { count: minutes })
    }

    function groupIssueText(issue, t) {
      if (issue === 'empty') return t('groupNameEmpty')
      if (issue === 'tooLong') return t('groupNameTooLong', { max: MAX_GROUP_NAME })
      if (issue === 'duplicate') return t('groupNameDuplicate')
      return ''
    }

    function errorText(error, t, active) {
      if (!error) return ''
      switch (error.code) {
        case 'notFound': return t('errorNotFound')
        case 'rateLimit':
          return error.resetAt ? t('errorRateLimitReset', { time: formatDateTime(error.resetAt, active) }) : t('errorRateLimit')
        case 'network': return t('errorNetwork')
        case 'http': return error.status === 401 ? t('errorToken') : t('errorHttp', { status: error.status ?? '?' })
        case 'parse': return t('errorParse')
        default: return error.message ? String(error.message) : t('errorUnknown')
      }
    }

    function makeId(prefix) {
      let random = ''
      try {
        if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
          random = globalThis.crypto.randomUUID()
        }
      } catch {
        random = ''
      }
      if (!random) random = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      return `${prefix}-${random}`
    }

    function repoWebUrl(repo) {
      return `https://github.com/${repo.owner}/${repo.repo}`
    }

    function releasesWebUrl(repo) {
      return `${repoWebUrl(repo)}/releases`
    }

    const TOKEN_STORAGE_KEY = 'dsh.repo-favorites.token.v1'
    const ACCOUNT_STORAGE_KEY = 'dsh.repo-favorites.account.v1'

    async function requestGithub(url, token, options = {}) {
      const method = options.method || 'GET'
      const at = new Date().toISOString()
      let response
      try {
        const init = { method, headers: githubAuthHeaders(token), cache: 'no-store' }
        if (options.signal) init.signal = options.signal
        if (options.body !== undefined) init.body = options.body
        response = await fetch(url, init)
      } catch (error) {
        return { ok: false, status: 0, headers: null, error: { code: 'network', message: error instanceof Error ? error.message : String(error), at } }
      }
      const status = response.status
      if (status >= 200 && status < 300) {
        if (status === 204 || status === 205 || method === 'PUT' || method === 'DELETE') {
          return { ok: true, status, headers: response.headers, data: null }
        }
        try {
          const data = await response.json()
          return { ok: true, status, headers: response.headers, data }
        } catch {
          return { ok: false, status, headers: response.headers, error: { code: 'parse', at } }
        }
      }
      return { ok: false, status, headers: response.headers, error: errorFromHttpResponse(status, response.headers, at) }
    }

    async function fetchAllStarred(token) {
      const all = []
      const seen = new Set()
      const maxPages = 1000
      for (let page = 1; page <= maxPages; page += 1) {
        const outcome = await requestGithub(buildStarredUrl(page, 100), token)
        if (!outcome.ok) {
          return { ok: false, error: outcome.error || { code: 'unknown', at: new Date().toISOString() } }
        }
        const raw = Array.isArray(outcome.data) ? outcome.data : []
        if (raw.length === 0) break
        for (const item of parseStarredItems(raw, 100)) {
          if (seen.has(item.key)) continue
          seen.add(item.key)
          all.push(item)
        }
        if (raw.length < 100) break
        if (page === maxPages) {
          return { ok: false, error: { code: 'unknown', message: 'GitHub stars exceed the supported sync limit.', at: new Date().toISOString() } }
        }
      }
      return { ok: true, items: all }
    }

    const GROUP_ACCENTS = ['#2563eb', '#7c3aed', '#0891b2', '#0d9488', '#d97706', '#db2777', '#4f46e5', '#059669']

    function groupAccentColor(key) {
      const text = String(key == null ? 'ungrouped' : key)
      let hash = 0
      for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0
      return GROUP_ACCENTS[hash % GROUP_ACCENTS.length]
    }

    /** Card title: the custom name, otherwise the GitHub repository name (never owner/repo). */
    function repoDisplayName(repo) {
      if (!repo) return ''
      const custom = typeof repo.name === 'string' ? repo.name.trim() : ''
      const full = `${repo.owner || ''}/${repo.repo || ''}`.toLowerCase()
      const isAutoFullName = custom !== '' && custom.toLowerCase() === full
      if (custom && !isAutoFullName) return custom
      const part = typeof repo.repo === 'string' ? repo.repo.trim() : ''
      return part || custom
    }

    function initialRepoName(repo) {
      if (!repo) return ''
      const custom = typeof repo.name === 'string' ? repo.name.trim() : ''
      const full = `${repo.owner || ''}/${repo.repo || ''}`.toLowerCase()
      if (custom && custom.toLowerCase() === full) return ''
      return custom
    }

    function openExternal(url) {
      if (!url) return
      try {
        window.open(url, '_blank', 'noopener,noreferrer')
      } catch {
        // A blocked popup is harmless here; row links remain available.
      }
    }

    function isInteractiveTarget(target) {
      return !!(target && typeof target.closest === 'function'
        && target.closest('a,button,input,select,textarea,label,[role="button"]'))
    }

    function icon(name, size = 16) {
      const props = {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        focusable: 'false', style: { display: 'block', flex: '0 0 auto' },
      }
      switch (name) {
        case 'back': return h('svg', props, h('path', { d: 'M14.5 5.5 8 12l6.5 6.5' }))
        case 'search': return h('svg', props, h('circle', { cx: 11, cy: 11, r: 7 }), h('path', { d: 'm20.5 20.5-4.3-4.3' }))
        case 'plus': return h('svg', props, h('path', { d: 'M12 5v14M5 12h14' }))
        case 'folder': return h('svg', props, h('path', { d: 'M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z' }))
        case 'refresh': return h('svg', props, h('path', { d: 'M20 11a8 8 0 0 0-14.9-3.9L4 9' }), h('path', { d: 'M4 4v5h5' }), h('path', { d: 'M4 13a8 8 0 0 0 14.9 3.9L20 15' }), h('path', { d: 'M20 20v-5h-5' }))
        case 'close': return h('svg', props, h('path', { d: 'm6 6 12 12M18 6 6 18' }))
        case 'chevronDown': return h('svg', props, h('path', { d: 'm6 9 6 6 6-6' }))
        case 'chevronRight': return h('svg', props, h('path', { d: 'm9 6 6 6-6 6' }))
        case 'edit': return h('svg', props, h('path', { d: 'M4 20h4.2L19.4 8.8a2.1 2.1 0 0 0-3-3L5.2 17 4 20Z' }), h('path', { d: 'm14.8 7.4 3 3' }))
        case 'trash': return h('svg', props, h('path', { d: 'M4 7h16' }), h('path', { d: 'M9 7V4.5h6V7' }), h('path', { d: 'm6.5 7 .8 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7' }), h('path', { d: 'M10 11v5.5M14 11v5.5' }))
        case 'external': return h('svg', props, h('path', { d: 'M13 5h6v6' }), h('path', { d: 'M19 5 10.5 13.5' }), h('path', { d: 'M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4' }))
        case 'star': return h('svg', props, h('path', { d: 'm12 3.8 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7L6.8 19.8l1-5.8L3.6 9.9l5.8-.8L12 3.8Z' }))
        case 'warning': return h('svg', props, h('path', { d: 'M12 4.2 21 20H3L12 4.2Z' }), h('path', { d: 'M12 9.5v5' }), h('circle', { cx: 12, cy: 17.2, r: 0.7, fill: 'currentColor', stroke: 'none' }))
        case 'bookmark': return h('svg', props, h('path', { d: 'M6.5 3.5h11a1.4 1.4 0 0 1 1.4 1.4v15.6L12 16.4l-6.9 4.1V4.9a1.4 1.4 0 0 1 1.4-1.4Z' }), h('path', { d: 'm12 7.4 1.1 2.2 2.4.35-1.75 1.7.4 2.4L12 12.9l-2.15 1.15.4-2.4-1.75-1.7 2.4-.35L12 7.4Z', fill: 'currentColor', stroke: 'none' }))
        case 'check': return h('svg', props, h('path', { d: 'm5 12.5 4.3 4.3L19 7' }))
        case 'key': return h('svg', props, h('circle', { cx: 8, cy: 15, r: 4 }), h('path', { d: 'm11 12 8-8m-2.5 2.5 2.5 2.5m-5 0 2 2' }))
        case 'download': return h('svg', props, h('path', { d: 'M12 4v11' }), h('path', { d: 'm7.5 11 4.5 4.5 4.5-4.5' }), h('path', { d: 'M5 19.5h14' }))
        case 'upload': return h('svg', props, h('path', { d: 'M12 20V9' }), h('path', { d: 'm7.5 13 4.5-4.5 4.5 4.5' }), h('path', { d: 'M5 4.5h14' }))
        case 'clock': return h('svg', props, h('circle', { cx: 12, cy: 12, r: 8.5 }), h('path', { d: 'M12 7.5V12l3 2' }))
        case 'list': return h('svg', props, h('path', { d: 'M8 6h12M8 12h12M8 18h12' }), h('circle', { cx: 4, cy: 6, r: 1 }), h('circle', { cx: 4, cy: 12, r: 1 }), h('circle', { cx: 4, cy: 18, r: 1 }))
        default: return null
      }
    }

    function FavoritesIcon(props) {
      const active = !!(props && props.active)
      const size = props && Number(props.size) > 0 ? Number(props.size) : 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto', opacity: active ? 1 : 0.86 },
      },
      h('path', {
        d: 'M6.5 3.75h11a1.25 1.25 0 0 1 1.25 1.25v15.25L12 16.55l-6.75 3.7V5A1.25 1.25 0 0 1 6.5 3.75Z',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round',
      }),
      h('path', {
        d: 'm12 7.2 1.13 2.29 2.53.37-1.83 1.78.43 2.52L12 12.97l-2.26 1.19.43-2.52-1.83-1.78 2.53-.37L12 7.2Z',
        fill: 'currentColor',
      }))
    }

    /** Capture the bounding rectangle of the element that opened a popover. */
    function rectOf(event) {
      const el = event && event.currentTarget
      if (!el || typeof el.getBoundingClientRect !== 'function') return null
      const rect = el.getBoundingClientRect()
      if (!Number.isFinite(rect.top) || !Number.isFinite(rect.left)) return null
      return {
        top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left,
        width: rect.width, height: rect.height,
      }
    }

    function Popover({ anchorRect, title, closeLabel, onClose, wide, children }) {
      const ref = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose

      React.useEffect(() => {
        const onMouseDown = (event) => {
          const node = ref.current
          if (node && !node.contains(event.target)) closeRef.current()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            closeRef.current()
          }
        }
        document.addEventListener('mousedown', onMouseDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('mousedown', onMouseDown, true)
          window.removeEventListener('keydown', onKeyDown, true)
        }
      }, [])

      const rect = anchorRect || { top: 80, right: 400, bottom: 80, left: 380 }
      const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1200
      const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
      const desiredWidth = wide ? 520 : 420
      const width = Math.min(desiredWidth, Math.max(280, vw - 16))
      const maxHeight = Math.min(540, vh - 24)
      // Prefer opening to the right of the anchor; flip to the left when it does not fit.
      let left = Number.isFinite(rect.right) ? rect.right + 8 : 8
      if (left + width > vw - 8) {
        const onLeft = Number.isFinite(rect.left) ? rect.left - width - 8 : 8
        left = onLeft >= 8 ? onLeft : 8
      }
      if (left < 8) left = 8
      if (left + width > vw - 8) left = Math.max(8, vw - width - 8)
      let top = Number.isFinite(rect.top) ? rect.top : 60
      if (top + maxHeight > vh - 8) top = Math.max(8, vh - maxHeight - 8)

      return h('div', {
        className: 'rfav-popover',
        ref,
        style: { top: `${Math.round(top)}px`, left: `${Math.round(left)}px`, width: `${Math.round(width)}px`, maxHeight: `${Math.round(maxHeight)}px` },
        role: 'dialog',
        'aria-label': title,
      },
      h('div', { className: 'rfav-modal-head' },
        h('h2', { className: 'rfav-modal-title' }, title),
        h('button', {
          type: 'button', className: 'rfav-icon-btn', onClick: () => closeRef.current(),
          'aria-label': closeLabel, title: closeLabel,
        }, icon('close', 16))),
      h('div', { className: 'rfav-popover-body' }, children))
    }

    function RepoFormModal({ mode, repo, state, initialGroupId, t, onCancel, onSave, onDelete, anchorRect }) {
      const [name, setName] = React.useState(initialRepoName(repo))
      const [address, setAddress] = React.useState(repo && hasRepoAddress(repo) ? repoWebUrl(repo) : '')
      const [groupId, setGroupId] = React.useState(() => {
        if (repo) return repo.groupId
        return initialGroupId && state.groups.some(group => group.id === initialGroupId) ? initialGroupId : null
      })
      const [error, setError] = React.useState('')
      const parsedAddress = parseRepoAddress(address)
      const fullAddress = parsedAddress ? parsedAddress.url : address.trim()

      function submit(event) {
        event.preventDefault()
        const trimmedName = cleanName(name)
        const trimmedAddress = address.trim()
        if (!trimmedName && !trimmedAddress) {
          setError(t('fieldNeedNameOrAddress'))
          return
        }
        let parts = null
        if (trimmedAddress) {
          parts = parseRepoAddress(trimmedAddress)
          if (parts === null) {
            setError(t('fieldAddressInvalid'))
            return
          }
          if (findRepoDuplicate(state, parts, repo ? repo.id : null)) {
            setError(t('fieldAddressDuplicate'))
            return
          }
        }
        const nextName = trimmedName || parts.fullName.slice(0, MAX_REPO_NAME)
        if (nextName.length > MAX_REPO_NAME) {
          setError(t('fieldNameTooLong', { max: MAX_REPO_NAME }))
          return
        }
        const nextGroup = groupId && state.groups.some(group => group.id === groupId) ? groupId : null
        onSave({
          name: nextName,
          owner: parts ? parts.owner : '',
          repo: parts ? parts.repo : '',
          groupId: nextGroup,
        })
      }

      return h(Popover, {
        anchorRect,
        title: t(mode === 'edit' ? 'repoModalEditTitle' : 'repoModalAddTitle'),
        closeLabel: t('close'),
        onClose: onCancel,
      },
      h('form', { className: 'rfav-form', onSubmit: submit, noValidate: true },
        h('label', { className: 'rfav-field' },
          h('span', { className: 'rfav-label' }, t('nameLabel')),
          h('input', {
            className: 'rfav-input', type: 'text', value: name,
            placeholder: t('namePlaceholder'), maxLength: MAX_REPO_NAME, autoComplete: 'off',
            spellCheck: false,
            onChange: (event) => { setName(event.target.value); setError('') },
          }),
          h('p', { className: 'rfav-hint' }, t('nameHint'))),
        h('label', { className: 'rfav-field' },
          h('span', { className: 'rfav-label' }, t('addressLabel')),
          h('input', {
            className: 'rfav-input', type: 'text', value: address,
            placeholder: t('addressPlaceholder'), autoComplete: 'off', spellCheck: false,
            autoCapitalize: 'off', autoCorrect: 'off',
            onChange: (event) => { setAddress(event.target.value); setError('') },
          }),
          fullAddress ? h('div', {
            className: 'rfav-address-full',
            title: fullAddress,
          }, fullAddress) : null),
        h('label', { className: 'rfav-field' },
          h('span', { className: 'rfav-label' }, t('groupLabel')),
          h('select', {
            className: 'rfav-select rfav-select-full', value: groupId || '',
            onChange: (event) => { setGroupId(event.target.value || null); setError('') },
          },
          h('option', { value: '' }, t('noGroup')),
          state.groups.map(group => h('option', { key: group.id, value: group.id }, group.name)))),
        error ? h('div', { className: 'rfav-form-error', role: 'alert' }, error) : null,
        h('div', { className: 'rfav-form-actions' },
          mode === 'edit' && onDelete ? h('button', {
            type: 'button', className: 'rfav-btn rfav-btn-danger',
            onClick: (event) => onDelete(rectOf(event)),
          }, icon('trash', 14), t('deleteRepo')) : null,
          h('span', { className: 'rfav-form-actions-spacer' }),
          h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary', onClick: onCancel }, t('cancel')),
          h('button', { type: 'submit', className: 'rfav-btn rfav-btn-primary' }, t('save')))))
    }

    function GroupsModal({ anchorRect, state, t, onCancel, onCreate, onRename, onDelete }) {
      const [newName, setNewName] = React.useState('')
      const [newError, setNewError] = React.useState('')
      const [renamingId, setRenamingId] = React.useState(null)
      const [renameValue, setRenameValue] = React.useState('')
      const [renameError, setRenameError] = React.useState('')
      const [deletingId, setDeletingId] = React.useState(null)

      const counts = new Map()
      for (const repo of state.repos) {
        if (repo.groupId) counts.set(repo.groupId, (counts.get(repo.groupId) || 0) + 1)
      }

      function create(event) {
        event.preventDefault()
        const issue = groupNameIssue(state, newName, null)
        if (issue !== null) {
          setNewError(groupIssueText(issue, t))
          return
        }
        onCreate(cleanName(newName))
        setNewName('')
        setNewError('')
      }

      function startRename(group) {
        setDeletingId(null)
        setRenamingId(group.id)
        setRenameValue(group.name)
        setRenameError('')
      }

      function saveRename(event, groupId) {
        event.preventDefault()
        const issue = groupNameIssue(state, renameValue, groupId)
        if (issue !== null) {
          setRenameError(groupIssueText(issue, t))
          return
        }
        onRename(groupId, cleanName(renameValue))
        setRenamingId(null)
        setRenameValue('')
        setRenameError('')
      }

      function confirmDelete(groupId) {
        onDelete(groupId)
        setDeletingId(null)
      }

      return h(Popover, {
        anchorRect,
        title: t('groupModalTitle'), closeLabel: t('close'), onClose: onCancel,
        wide: true,
      },
      h('form', { className: 'rfav-group-create', onSubmit: create, noValidate: true },
        h('input', {
          className: 'rfav-input', type: 'text', value: newName,
          placeholder: t('newGroupPlaceholder'), maxLength: MAX_GROUP_NAME, autoComplete: 'off',
          'aria-label': t('newGroupPlaceholder'),
          onChange: (event) => { setNewName(event.target.value); setNewError('') },
        }),
        h('button', { type: 'submit', className: 'rfav-btn rfav-btn-primary' }, icon('plus', 14), t('createGroup'))),
      newError ? h('div', { className: 'rfav-form-error', role: 'alert', style: { marginBottom: 12 } }, newError) : null,
      state.groups.length === 0
        ? h('p', { className: 'rfav-hint' }, t('noGroups'))
        : h('ul', { className: 'rfav-group-list' }, state.groups.map(group => {
          const count = counts.get(group.id) || 0
          if (renamingId === group.id) {
            const renameForm = h('form', {
              className: 'rfav-group-confirm',
              onSubmit: (event) => saveRename(event, group.id),
              noValidate: true,
            },
            h('input', {
              className: 'rfav-input', type: 'text', value: renameValue, maxLength: MAX_GROUP_NAME,
              'aria-label': t('renameGroup'), autoComplete: 'off', autoFocus: true,
              onChange: (event) => { setRenameValue(event.target.value); setRenameError('') },
            }),
            h('div', { className: 'rfav-group-actions' },
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm',
                onClick: () => { setRenamingId(null); setRenameError('') },
              }, t('cancel')),
              h('button', {
                type: 'submit', className: 'rfav-btn rfav-btn-primary rfav-btn-sm',
              }, t('saveRename'))))
            return h('li', { key: group.id, className: 'rfav-group-row rfav-group-row-edit' },
              renameForm,
              renameError ? h('div', {
                className: 'rfav-form-error', role: 'alert', style: { width: '100%' },
              }, renameError) : null)
          }
          if (deletingId === group.id) {
            return h('li', { key: group.id, className: 'rfav-group-row' },
              h('div', { className: 'rfav-group-confirm' },
                h('span', { className: 'rfav-group-confirm-text' }, t('deleteGroupPrompt', { name: group.name, count })),
                h('div', { className: 'rfav-group-actions' },
                  h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm', onClick: () => setDeletingId(null) }, t('cancel')),
                  h('button', { type: 'button', className: 'rfav-btn rfav-btn-danger rfav-btn-sm', onClick: () => confirmDelete(group.id) }, t('confirmDeleteGroup')))))
          }
          return h('li', { key: group.id, className: 'rfav-group-row' },
            h('div', { className: 'rfav-group-info' },
              h('span', { className: 'rfav-group-name' }, group.name),
              h('span', { className: 'rfav-group-meta' }, t('repoCount', { count }))),
            h('div', { className: 'rfav-group-actions' },
              h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm', onClick: () => startRename(group) }, icon('edit', 13), t('renameGroup')),
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-danger rfav-btn-sm',
                onClick: () => { setRenamingId(null); setDeletingId(group.id) },
              }, icon('trash', 13), t('deleteGroup'))))
        })))
    }

    function ConfirmDeleteModal({ anchorRect, repo, t, onCancel, onConfirm }) {
      return h(Popover, {
        anchorRect,
        title: t('confirmDeleteRepoTitle'), closeLabel: t('close'), onClose: onCancel,
      },
      h('p', { className: 'rfav-confirm-text' }, t('confirmDeleteRepoBody', { name: repoDisplayName(repo) })),
      hasRepoAddress(repo) ? h('div', { className: 'rfav-address-preview' }, `${repo.owner}/${repo.repo}`) : null,
      h('div', { className: 'rfav-form-actions' },
        h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary', onClick: onCancel }, t('cancel')),
        h('button', { type: 'button', className: 'rfav-btn rfav-btn-danger', onClick: onConfirm }, icon('trash', 14), t('delete'))))
    }

    function FavoriteModal({ anchorRect, item, state, presetGroupId, t, onCancel, onConfirm }) {
      const hasGroups = state.groups.length > 0
      const [groupId, setGroupId] = React.useState(() => (
        presetGroupId && state.groups.some(group => group.id === presetGroupId)
          ? presetGroupId
          : (state.groups.length > 0 ? state.groups[0].id : null)
      ))
      const [note, setNote] = React.useState('')
      const [error, setError] = React.useState('')

      function submit(event) {
        event.preventDefault()
        const exists = state.repos.some(repo => hasRepoAddress(repo)
          && repoKeyOf(repo.owner, repo.repo) === item.key)
        if (exists) {
          setError(t('fieldAddressDuplicate'))
          return
        }
        const nextGroup = groupId && state.groups.some(group => group.id === groupId) ? groupId : null
        if (!nextGroup) {
          setError(t('favoriteNoGroup'))
          return
        }
        onConfirm({ groupId: nextGroup, note })
      }

      return h(Popover, { anchorRect, title: t('favoriteModalTitle'), closeLabel: t('close'), onClose: onCancel },
        h('form', { className: 'rfav-form', onSubmit: submit, noValidate: true },
          h('p', { className: 'rfav-confirm-text' }, t('favoriteModalBody', { name: item.fullName })),
          h('label', { className: 'rfav-field' },
            h('span', { className: 'rfav-label' }, t('groupLabel')),
            h('select', {
              className: 'rfav-select rfav-select-full', value: groupId || '', disabled: !hasGroups,
              onChange: (event) => { setGroupId(event.target.value || null); setError('') },
            },
            hasGroups ? state.groups.map(group => h('option', { key: group.id, value: group.id }, group.name)) : null)),
          !hasGroups ? h('p', { className: 'rfav-hint' }, t('favoriteNoGroup')) : null,
          h('label', { className: 'rfav-field' },
            h('span', { className: 'rfav-label' }, t('noteLabel')),
            h('textarea', {
              className: 'rfav-textarea', value: note, maxLength: MAX_NOTE_LENGTH,
              placeholder: t('notePlaceholder'),
              onChange: (event) => { setNote(event.target.value); setError('') },
            })),
          error ? h('div', { className: 'rfav-form-error', role: 'alert' }, error) : null,
          h('div', { className: 'rfav-form-actions' },
            h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary', onClick: onCancel }, t('cancel')),
            h('button', { type: 'submit', className: 'rfav-btn rfav-btn-primary', disabled: !hasGroups }, t('favoriteConfirm')))))
    }

    function GitHubSearchPanel({ result, t, active, savedKeys, onFavorite, onRetry, onPageChange }) {
      const loading = result.status === 'loading'
      const view = searchPageSlice(result.items, SEARCH_PAGE_SIZE, result.viewPage || 1)
      const maxPages = Math.max(1, Math.ceil(Math.min(result.total || SEARCH_RESULT_MAX, SEARCH_RESULT_MAX) / SEARCH_PAGE_SIZE))
      return h('section', { className: 'rfav-gh-panel', 'aria-live': 'polite' },
        h('div', { className: 'rfav-gh-head' },
          h('div', { className: 'rfav-gh-head-left' },
            h('span', null, t('githubResultsTitle', { query: result.query })),
            result.status === 'done' && result.total > 0
              ? h('span', { className: 'rfav-gh-count' }, t('githubResultsCount', {
                shown: result.items.length, total: result.total,
              })) : null),
          loading ? h('span', { className: 'rfav-gh-head-spin' }, h('span', { className: 'rfav-spinner' })) : null),
        loading
          ? h('div', { className: 'rfav-gh-state' }, h('span', { className: 'rfav-spinner' }), h('span', null, t('searching')))
          : result.status === 'error'
            ? h('div', { className: 'rfav-gh-state is-error' },
              icon('warning', 15),
              h('span', null, t('githubSearchError', { message: errorText(result.error, t, active) })),
              h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm', onClick: () => onRetry(result.query) }, t('githubRetry')))
            : result.items.length === 0
              ? h('div', { className: 'rfav-gh-state' }, t('githubNoResults'))
              : h(React.Fragment, null,
                h('div', { className: 'rfav-gh-grid' }, view.items.map(item => {
                const saved = savedKeys.has(item.key)
                return h('article', { key: item.key, className: 'rfav-gh-card' },
                  h('a', {
                    className: 'rfav-repo-link', href: item.url, target: '_blank', rel: 'noopener noreferrer',
                    title: t('openRepoTitle'),
                  }, item.fullName),
                  h('p', { className: 'rfav-desc' }, item.description || t('noDescription')),
                  h('div', { className: 'rfav-gh-meta' },
                    h('span', {
                      className: 'rfav-meta-item',
                      title: t('githubResultMeta', { stars: formatNumber(item.stars, active) }),
                      'aria-label': t('githubResultMeta', { stars: formatNumber(item.stars, active) }),
                    }, icon('star', 12), formatNumber(item.stars, active)),
                    item.language ? h('span', null, t('githubLanguage', { language: item.language })) : null,
                    item.archived ? h('span', { className: 'rfav-archived-badge' }, t('githubArchived')) : null),
                  h('div', { className: 'rfav-gh-actions' },
                    h('a', {
                      className: 'rfav-btn rfav-btn-secondary rfav-btn-sm', href: item.url,
                      target: '_blank', rel: 'noopener noreferrer', title: t('openRepoTitle'),
                    }, t('githubOpen'), icon('external', 12)),
                    h('button', {
                      type: 'button', className: 'rfav-btn rfav-btn-primary rfav-btn-sm',
                      disabled: saved, onClick: (event) => onFavorite(item, rectOf(event)),
                    }, saved ? t('githubSaved') : t('githubFavorite'))))
                })),
                view.totalPages > 1 || result.hasMore || result.total > SEARCH_RESULT_MAX || result.error
                  ? h('div', { className: 'rfav-gh-more' },
                    result.total > SEARCH_RESULT_MAX
                      ? h('span', { className: 'rfav-gh-more-hint' }, t('githubSearchCap')) : null,
                    result.error
                      ? h('button', {
                        type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm',
                        onClick: () => onRetry(result.query),
                      }, t('githubRetry')) : null,
                    maxPages > 1
                      ? h('button', {
                        type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-xs',
                        disabled: !view.hasPrev, onClick: () => onPageChange(-1),
                      }, t('githubPagePrev')) : null,
                    maxPages > 1
                      ? h('span', { className: 'rfav-gh-more-hint' },
                        result.loadingMore ? t('githubPageLoading') : t('githubPageInfo', { page: view.page, total: maxPages })) : null,
                    maxPages > 1
                      ? h('button', {
                        type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-xs',
                        disabled: !view.hasNext && !result.hasMore, onClick: () => onPageChange(1),
                      }, t('githubPageNext')) : null)
                  : null))
    }

    function RepoRow({ repo, t, active, onOpen, onEdit, onMarkRead, selectable, selected, onToggleSelect }) {
      const hasAddress = hasRepoAddress(repo)
      const displayName = repoDisplayName(repo)
      const repoUrl = hasAddress ? repoWebUrl(repo) : ''
      const release = hasAddress ? repo.release : null
      const isNew = isNewReleaseToday(repo)
      const timeText = release
        ? release.publishedAt
          ? formatDateTime(release.publishedAt, active)
          : t('releaseDateUnknown')
        : !hasAddress ? t('nameOnly') : repo.releaseCheckedAt ? t('noRelease') : t('notChecked')
      const openRepo = () => {
        if (!hasAddress) return
        if (isNew) onMarkRead(repo.id)
        onOpen(repoUrl)
      }
      return h('article', {
        className: `rfav-card${hasAddress ? '' : ' is-plain'}${isNew ? ' has-new' : ''}${selectable ? ' is-selectable' : ''}${selected ? ' is-selected' : ''}`,
        onClick: selectable ? (event) => {
          if (event.target && typeof event.target.closest === 'function'
            && event.target.closest('input,a')) return
          onToggleSelect(repo.id)
        } : undefined,
      },
      h('div', { className: 'rfav-card-head' },
        selectable ? h('input', {
          type: 'checkbox', className: 'rfav-card-check', checked: !!selected,
          'aria-label': displayName, onChange: () => onToggleSelect(repo.id),
          onClick: (event) => event.stopPropagation(),
        }) : null,
        hasAddress && !selectable
          ? h('a', {
            className: 'rfav-repo-name', href: repoUrl, target: '_blank', rel: 'noopener noreferrer',
            title: t('openRepoTitle'), 'aria-label': t('openRepo', { name: displayName }),
            onClick: (event) => { event.stopPropagation(); if (isNew) onMarkRead(repo.id) },
          }, displayName)
          : h('span', { className: 'rfav-repo-name is-plain', title: displayName }, displayName)),
      h('div', { className: 'rfav-card-row rfav-card-row-meta' },
        h('span', { className: 'rfav-card-time', title: t('updatedLabel') }, timeText),
        repo.note ? h('span', { className: 'rfav-card-note', title: repo.note }, repo.note) : null),
      h('div', { className: 'rfav-card-row rfav-card-row-actions' },
        h('span', {
          className: `rfav-version${release ? (isNew ? ' has-new' : '') : ' is-muted'}`,
          title: selectable
            ? (release ? t('releaseLabel', { tag: release.tag }) : t('editRepo'))
            : t('editRepo'),
          'aria-label': selectable
            ? (release ? t('releaseLabel', { tag: release.tag }) : t('editRepo'))
            : `${t('editRepo')}: ${displayName}`,
          onClick: selectable ? undefined : (event) => {
            event.stopPropagation()
            onEdit(repo, rectOf(event))
          },
        },
        isNew ? h('span', { className: 'rfav-new-dot', title: t('newReleaseHint') }) : null,
        h('span', null, release ? release.tag : ''))))
    }

    function SettingsModal({ anchorRect, token, refreshMinutes, githubUser, state, t,
      onCancel, onSave, onRefresh, refreshing, onLogin, onLogout, onImportStars, importing, onRestoreBackup }) {
      const isPreset = REFRESH_MINUTE_OPTIONS.includes(refreshMinutes)
      const [tokenValue, setTokenValue] = React.useState(token)
      const [mode, setMode] = React.useState(isPreset ? String(refreshMinutes) : 'custom')
      const [customMinutes, setCustomMinutes] = React.useState(String(refreshMinutes))
      const [importGroupId, setImportGroupId] = React.useState(() => {
        const filter = state.groupFilter
        if (filter !== 'all' && filter !== 'ungrouped' && state.groups.some(group => group.id === filter)) return filter
        return state.groups.length > 0 ? state.groups[0].id : ''
      })
      const [error, setError] = React.useState('')
      const [accountError, setAccountError] = React.useState('')
      const [accountMessage, setAccountMessage] = React.useState('')
      const [restoring, setRestoring] = React.useState(false)
      const restoreInputRef = React.useRef(null)
      const pendingOps = Array.isArray(state.pendingStarOps) ? state.pendingStarOps.length : 0
      const starSync = state.starSync || {}

      async function login() {
        setAccountError('')
        setAccountMessage('')
        const result = await onLogin(tokenValue.trim())
        if (result && result.error) setAccountError(result.error)
        else if (result && result.ok) setAccountMessage(t('accountSignedIn', { login: result.login }))
      }

      async function importStars() {
        setAccountError('')
        setAccountMessage('')
        const result = await onImportStars(importGroupId || null)
        if (!result) return
        if (result.queued) {
          setAccountMessage(t('accountSyncQueued'))
          return
        }
        if (result.added > 0 || (result.pushed || 0) > 0) {
          setAccountMessage(t('accountImported', { added: result.added || 0, pushed: result.pushed || 0 }))
        } else if (!result.error) {
          setAccountMessage(t('accountNoStars'))
        }
        if (result.error) setAccountError(result.error)
      }

      async function restoreBackup(event) {
        const input = event.target
        const file = input.files && input.files[0]
        input.value = ''
        if (!file) return
        setAccountError('')
        setAccountMessage('')
        setRestoring(true)
        try {
          const text = await file.text()
          const data = JSON.parse(text)
          const result = await onRestoreBackup(data)
          if (result && result.error) setAccountError(t('restoreError', { message: result.error }))
          else if (result) {
            setAccountMessage(t('restoreSuccess', {
              added: result.added || 0,
              groups: result.groupsAdded || 0,
              duplicates: result.duplicates || 0,
            }))
          }
        } catch (error) {
          setAccountError(t('restoreError', { message: error instanceof Error ? error.message : String(error) }))
        } finally {
          setRestoring(false)
        }
      }

      function submit(event) {
        event.preventDefault()
        let minutes
        if (mode === 'custom') {
          const value = Number(customMinutes)
          if (!Number.isInteger(value) || value < MIN_REFRESH_MINUTES || value > MAX_REFRESH_MINUTES) {
            setError(t('refreshCustomInvalid'))
            return
          }
          minutes = value
        } else {
          minutes = Number(mode)
        }
        onSave({ token: tokenValue.trim(), refreshMinutes: minutes })
      }

      return h(Popover, { anchorRect, title: t('settingsTitle'), closeLabel: t('close'), onClose: onCancel },
        h('form', { className: 'rfav-form', onSubmit: submit, noValidate: true },
          h('div', { className: 'rfav-account-section' },
            h('span', { className: 'rfav-label' }, t('accountTitle')),
            githubUser
              ? h('div', { className: 'rfav-account-row' },
                githubUser.avatarUrl ? h('img', {
                  className: 'rfav-account-avatar', src: githubUser.avatarUrl, alt: '',
                }) : null,
                h('span', { className: 'rfav-account-name' }, t('accountSignedIn', { login: githubUser.login })),
                h('button', {
                  type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm',
                  onClick: () => {
                    onLogout()
                    setTokenValue('')
                    setAccountError('')
                    setAccountMessage('')
                  },
                }, t('accountLogout')))
              : h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm',
                disabled: !tokenValue.trim(), onClick: login,
              }, t('accountLogin')),
            githubUser ? h('div', { className: 'rfav-batch-inline' },
              h('select', {
                className: 'rfav-select rfav-select-full', value: importGroupId,
                disabled: state.groups.length === 0,
                onChange: (event) => setImportGroupId(event.target.value),
              },
              state.groups.length === 0
                ? h('option', { value: '' }, t('accountNoGroups'))
                : state.groups.map(group => h('option', { key: group.id, value: group.id }, group.name))),
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-primary rfav-btn-sm',
                disabled: importing,
                onClick: importStars,
              }, importing ? h('span', { className: 'rfav-spinner' }) : null, t('accountImportStars'))) : null,
            githubUser && pendingOps > 0 ? h('p', { className: 'rfav-hint' }, t('accountPending', { count: pendingOps })) : null,
            githubUser && starSync.lastSyncedAt ? h('p', { className: 'rfav-hint' }, t('accountLastSync', { time: formatDateTime(starSync.lastSyncedAt) })) : null,
            githubUser && starSync.lastError && !accountError ? h('p', { className: 'rfav-hint' }, t('accountSyncError', { message: errorText(starSync.lastError, t) })) : null,
            accountError ? h('div', { className: 'rfav-form-error', role: 'alert' }, accountError) : null,
            accountMessage ? h('p', { className: 'rfav-hint' }, accountMessage) : null,
            h('div', { className: 'rfav-batch-inline' },
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm',
                disabled: restoring, onClick: () => restoreInputRef.current && restoreInputRef.current.click(),
              }, restoring ? h('span', { className: 'rfav-spinner' }) : icon('upload', 13), t('restoreBackup')),
              h('input', {
                ref: restoreInputRef, type: 'file', accept: '.json,application/json',
                style: { display: 'none' }, onChange: restoreBackup,
              })),
            h('p', { className: 'rfav-hint' }, t('restoreHint'))),
          h('label', { className: 'rfav-field' },
            h('span', { className: 'rfav-label' }, t('tokenLabel')),
            h('input', {
              className: 'rfav-input', type: 'password', value: tokenValue,
              placeholder: t('tokenPlaceholder'), autoComplete: 'off', spellCheck: false,
              onChange: (event) => { setTokenValue(event.target.value); setError('') },
            }),
            h('p', { className: 'rfav-hint' }, t('tokenHint'))),
          h('label', { className: 'rfav-field' },
            h('span', { className: 'rfav-label' }, t('autoRefresh')),
            h('select', {
              className: 'rfav-select rfav-select-full', value: mode,
              onChange: (event) => { setMode(event.target.value); setError('') },
            },
            REFRESH_MINUTE_OPTIONS.map(value => h('option', { key: value, value: String(value) }, intervalLabel(value, t))),
            h('option', { value: 'custom' }, t('refreshCustom')))),
          mode === 'custom' ? h('label', { className: 'rfav-field' },
            h('span', { className: 'rfav-label' }, t('refreshCustomLabel')),
            h('input', {
              className: 'rfav-input', type: 'number', min: MIN_REFRESH_MINUTES, max: MAX_REFRESH_MINUTES, step: 1,
              value: customMinutes, inputMode: 'numeric',
              onChange: (event) => { setCustomMinutes(event.target.value); setError('') },
            }),
            h('p', { className: 'rfav-hint' }, t('refreshCustomHint'))) : null,
          error ? h('div', { className: 'rfav-form-error', role: 'alert' }, error) : null,
          h('div', { className: 'rfav-form-actions' },
            h('button', {
              type: 'button', className: 'rfav-btn rfav-btn-secondary', disabled: refreshing, onClick: onRefresh,
            }, refreshing ? h('span', { className: 'rfav-spinner' }) : icon('refresh', 14),
            refreshing ? t('refreshing') : t('refreshNow')),
            h('button', { type: 'button', className: 'rfav-btn rfav-btn-secondary', onClick: onCancel }, t('cancel')),
            h('button', { type: 'submit', className: 'rfav-btn rfav-btn-primary' }, t('save')))))
    }

    function BatchBar({ state, t, selectedIds, allIds, onToggleAll, onApplyGroup, onApplyNote, onRemove }) {
      const [groupId, setGroupId] = React.useState('')
      const [note, setNote] = React.useState('')
      const [append, setAppend] = React.useState(false)
      const [confirmingDelete, setConfirmingDelete] = React.useState(false)
      const selectedCount = selectedIds.length
      const allSelected = allIds.length > 0 && selectedCount === allIds.length

      return h('section', { className: 'rfav-batchbar', 'aria-label': t('batchTitle') },
        h('div', { className: 'rfav-batchbar-row' },
          h('label', { className: 'rfav-batch-check' },
            h('input', { type: 'checkbox', checked: allSelected, onChange: onToggleAll }),
            h('span', null, t('batchSelectAll'))),
          h('span', { className: 'rfav-batch-count' }, t('batchSelected', { count: selectedCount })),
          h('span', { className: 'rfav-batchbar-spacer' }),
          h('span', { className: 'rfav-batch-label' }, t('batchGroupLabel')),
          h('select', {
            className: 'rfav-select rfav-select-compact', value: groupId,
            onChange: (event) => setGroupId(event.target.value),
          },
          h('option', { value: '' }, t('noGroup')),
          state.groups.map(group => h('option', { key: group.id, value: group.id }, group.name))),
          h('button', {
            type: 'button', className: 'rfav-btn rfav-btn-primary rfav-btn-sm',
            disabled: selectedCount === 0,
            onClick: () => onApplyGroup(selectedIds, groupId || null),
          }, t('batchMove'))),
        h('div', { className: 'rfav-batchbar-row' },
          h('span', { className: 'rfav-batch-label' }, t('batchNoteLabel')),
          h('input', {
            className: 'rfav-input rfav-batch-note', type: 'text', value: note,
            maxLength: MAX_NOTE_LENGTH, placeholder: t('batchNotePlaceholder'),
            onChange: (event) => { setNote(event.target.value); setConfirmingDelete(false) },
          }),
          h('label', { className: 'rfav-batch-check' },
            h('input', { type: 'checkbox', checked: append, onChange: () => setAppend(!append) }),
            h('span', null, t('batchAppendNote'))),
          h('button', {
            type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm',
            disabled: selectedCount === 0 || !note.trim(),
            onClick: () => { onApplyNote(selectedIds, note, append); setNote(''); setConfirmingDelete(false) },
          }, t('batchSaveNote')),
          h('span', { className: 'rfav-batchbar-spacer' }),
          h('button', {
            type: 'button', className: 'rfav-btn rfav-btn-danger rfav-btn-sm',
            disabled: selectedCount === 0,
            onClick: () => {
              if (!confirmingDelete) { setConfirmingDelete(true); return }
              onRemove(selectedIds)
            },
          }, icon('trash', 13), confirmingDelete ? t('batchDeleteConfirm', { count: selectedCount }) : t('batchDelete'))))
    }

    function FavoritesPage({ ctx, t, locale }) {
      const localeSnapshot = useLocaleSnapshot(locale)
      const active = localeSnapshot && localeSnapshot.active ? localeSnapshot.active : 'en'
      const storage = React.useMemo(() => {
        try {
          return typeof window !== 'undefined' ? window.localStorage : null
        } catch {
          return null
        }
      }, [])
      const [state, setState] = React.useState(() => loadState(storage))
      const stateRef = React.useRef(state)
      stateRef.current = state
      const [query, setQuery] = React.useState('')
      const [batchMode, setBatchMode] = React.useState(false)
      const [selectedSet, setSelectedSet] = React.useState(() => new Set())
      const [githubSearch, setGithubSearch] = React.useState(null)
      const [token, setToken] = React.useState(() => {
        try {
          return (storage && storage.getItem(TOKEN_STORAGE_KEY)) || ''
        } catch {
          return ''
        }
      })
      const tokenRef = React.useRef(token)
      tokenRef.current = token
      const [githubUser, setGithubUser] = React.useState(() => {
        try {
          const raw = storage && storage.getItem(ACCOUNT_STORAGE_KEY)
          if (!raw) return null
          const parsed = JSON.parse(raw)
          return parsed && typeof parsed.login === 'string' ? parsed : null
        } catch {
          return null
        }
      })
      const githubUserRef = React.useRef(githubUser)
      githubUserRef.current = githubUser
      const [importingStars, setImportingStars] = React.useState(false)
      const [modal, setModal] = React.useState(null)
      const [progress, setProgress] = React.useState(null)
      const [storageError, setStorageError] = React.useState(false)
      const searchInputRef = React.useRef(null)
      const refreshAbortRef = React.useRef(null)
      const refreshingRef = React.useRef(false)
      const pendingTargetsRef = React.useRef([])
      const searchAbortRef = React.useRef(null)
      const searchSessionRef = React.useRef(0)
      const githubSearchRef = React.useRef(null)
      const starsSyncedRef = React.useRef(false)
      const syncStarsRef = React.useRef(null)
      const starsSyncingRef = React.useRef(false)
      const starsRerunRef = React.useRef(false)
      const starsPendingGroupRef = React.useRef(null)

      const refreshing = progress !== null
      function applyState(next) {
        if (!next || next === stateRef.current) return
        stateRef.current = next
        setState(next)
      }

      React.useEffect(() => {
        try {
          if (storage) storage.setItem(TOKEN_STORAGE_KEY, token)
        } catch {}
      }, [token, storage])

      React.useEffect(() => {
        try {
          if (!storage) return
          if (githubUser) storage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(githubUser))
          else storage.removeItem(ACCOUNT_STORAGE_KEY)
        } catch {}
      }, [githubUser, storage])

      React.useEffect(() => {
        const ok = saveState(storage, state)
        setStorageError(previous => previous === !ok ? previous : !ok)
      }, [state, storage])

      React.useEffect(() => () => {
        const refreshController = refreshAbortRef.current
        if (refreshController) {
          refreshAbortRef.current = null
          refreshingRef.current = false
          refreshController.abort()
        }
        const searchController = searchAbortRef.current
        if (searchController) {
          searchAbortRef.current = null
          searchController.abort()
        }
        pendingTargetsRef.current = []
      }, [])

      const runRefreshBatch = React.useCallback((targets) => {
        if (!Array.isArray(targets) || targets.length === 0 || refreshingRef.current) return
        const controller = new AbortController()
        refreshAbortRef.current = controller
        refreshingRef.current = true
        setProgress({ done: 0, total: targets.length })
        void (async () => {
          try {
            await mapLimit(targets, 3, async (target) => {
              if (controller.signal.aborted) return
              let outcome
              try {
                outcome = await fetchLatestReleaseOutcome(target, controller.signal, tokenRef.current)
              } catch (error) {
                if (controller.signal.aborted) return
                outcome = {
                  ok: false,
                  error: {
                    code: 'network',
                    message: error instanceof Error ? error.message : String(error),
                    at: new Date().toISOString(),
                  },
                }
              }
              if (controller.signal.aborted) return
              setState(previous => {
                const current = previous.repos.find(repo => repo.id === target.id)
                if (!current || repoKeyOf(current.owner, current.repo) !== target.key) return previous
                return outcome.ok
                  ? applyReleaseSuccess(previous, target.id, outcome)
                  : applyReleaseFailure(previous, target.id, outcome.error)
              })
              setProgress(previous => previous
                ? { done: Math.min(previous.done + 1, previous.total), total: previous.total }
                : previous)
            })
            if (!controller.signal.aborted) {
              setState(previous => setLastRefreshedAt(previous, new Date().toISOString()))
              setProgress(null)
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              console.error('[repo-favorites] Refresh batch failed:', error)
              setProgress(null)
            }
          } finally {
            const wasCurrent = refreshAbortRef.current === controller
            if (wasCurrent) {
              refreshAbortRef.current = null
              refreshingRef.current = false
            }
            if (wasCurrent && !controller.signal.aborted && pendingTargetsRef.current.length > 0) {
              const pending = pendingTargetsRef.current.splice(0)
              const valid = pending.filter(target => stateRef.current.repos.some(repo => (
                repo.id === target.id && repoKeyOf(repo.owner, repo.repo) === target.key
              )))
              if (valid.length > 0) runRefreshBatch(valid)
            }
          }
        })()
      }, [])

      const refreshAll = React.useCallback(() => {
        if (githubUserRef.current && tokenRef.current.trim()) {
          void syncStarsRef.current(null, true)
        }
        if (refreshingRef.current) return
        const targets = stateRef.current.repos.filter(hasRepoAddress).map(releaseTargetOf)
        if (targets.length === 0) return
        runRefreshBatch(targets)
      }, [runRefreshBatch])

      const refreshOne = React.useCallback((repo) => {
        if (!repo || !hasRepoAddress(repo)) return
        const target = releaseTargetOf(repo)
        if (refreshingRef.current) {
          if (!pendingTargetsRef.current.some(item => item.id === target.id && item.key === target.key)) {
            pendingTargetsRef.current.push(target)
          }
          return
        }
        runRefreshBatch([target])
      }, [runRefreshBatch])

      const hasAddressRepo = state.repos.some(hasRepoAddress)
      React.useEffect(() => {
        if (starsSyncedRef.current || !githubUser || !token) return
        starsSyncedRef.current = true
        void syncStarsRef.current(null, true)
      }, [githubUser, token])
      React.useEffect(() => {
        // Opening the page never triggers a check by itself: schedule the next
        // automatic check at lastRefreshedAt + interval (default 6 hours).
        if (!hasAddressRepo) return undefined
        const interval = Math.max(1, state.refreshMinutes) * 60 * 1000
        const last = state.lastRefreshedAt ? Date.parse(state.lastRefreshedAt) : NaN
        const due = Number.isFinite(last) ? last + interval : Date.now() + interval
        const delay = Math.max(1000, Math.min(due - Date.now(), 2147483647))
        const timer = window.setTimeout(() => { refreshAll() }, delay)
        return () => window.clearTimeout(timer)
      }, [hasAddressRepo, state.refreshMinutes, state.lastRefreshedAt, refreshAll])

      const allRepoIds = state.repos.map(repo => repo.id)
      const activeSelectedIds = allRepoIds.filter(id => selectedSet.has(id))
      React.useEffect(() => {
        if (batchMode && state.repos.length === 0) setBatchMode(false)
      }, [batchMode, state.repos.length])

      // The search box always searches all of GitHub; the saved list is never filtered by its text.
      const sections = React.useMemo(() => buildSections(state, ''), [state])
      const savedKeys = React.useMemo(
        () => new Set(state.repos.filter(hasRepoAddress).map(repo => repoKeyOf(repo.owner, repo.repo))),
        [state.repos],
      )
      const groupCounts = React.useMemo(() => {
        const counts = new Map()
        for (const repo of state.repos) {
          if (repo.groupId) counts.set(repo.groupId, (counts.get(repo.groupId) || 0) + 1)
        }
        return counts
      }, [state.repos])
      const ungroupedCount = React.useMemo(
        () => state.repos.filter(repo => repo.groupId === null).length,
        [state.repos],
      )
      const searching = githubSearch !== null && githubSearch.status === 'loading'
      const failedRepos = React.useMemo(
        () => state.repos.filter(repo => hasRepoAddress(repo) && repo.lastError),
        [state.repos],
      )
      const rateLimited = failedRepos.some(repo => repo.lastError && repo.lastError.code === 'rateLimit')

      function cancelSearch() {
        searchSessionRef.current += 1
        const controller = searchAbortRef.current
        if (controller) {
          searchAbortRef.current = null
          controller.abort()
        }
        setSearchState(null)
      }

      function setSearchState(next) {
        const value = typeof next === 'function' ? next(githubSearchRef.current) : next
        githubSearchRef.current = value
        setGithubSearch(value)
      }

      function handleQueryChange(event) {
        setQuery(event.target.value)
        cancelSearch()
      }

      function clearSearch() {
        setQuery('')
        cancelSearch()
        if (searchInputRef.current) searchInputRef.current.focus()
      }

      function startGithubSearch(rawQuery) {
        const q = cleanName(rawQuery)
        if (!q) return
        cancelSearch()
        const session = searchSessionRef.current
        const controller = new AbortController()
        searchAbortRef.current = controller
        setSearchState({
          query: q, status: 'loading', items: [], error: null,
          page: 0, viewPage: 1, total: 0, hasMore: false, loadingMore: false,
        })
        void fetchGithubSearchPage(q, 1, session, false)
      }

      function changeGithubSearchPage(delta) {
        const current = githubSearchRef.current
        if (!current || current.status !== 'done') return
        const view = searchPageSlice(current.items, SEARCH_PAGE_SIZE, current.viewPage || 1)
        const maxPages = Math.max(1, Math.ceil(Math.min(current.total || SEARCH_RESULT_MAX, SEARCH_RESULT_MAX) / SEARCH_PAGE_SIZE))
        const target = Math.min(maxPages, Math.max(1, view.page + delta))
        if (target === view.page) return
        setSearchState(prev => prev && prev.query === current.query ? { ...prev, viewPage: target } : prev)
        if (delta > 0 && !view.hasNext && current.hasMore && !current.loadingMore) {
          loadMoreGithubSearch()
        }
      }

      function loadMoreGithubSearch() {
        const current = githubSearchRef.current
        if (!current || current.status !== 'done' || !current.hasMore || current.loadingMore) return
        setSearchState(prev => prev ? { ...prev, loadingMore: true, error: null } : prev)
        void fetchGithubSearchPage(current.query, current.page + 1, searchSessionRef.current, true)
      }

      async function fetchGithubSearchPage(q, page, session, append) {
        const controller = searchAbortRef.current
        if (!controller || searchSessionRef.current !== session) return
        try {
          const response = await fetch(buildGitHubSearchUrl(q, SEARCH_RESULT_LIMIT, page), {
            method: 'GET',
            headers: githubAuthHeaders(tokenRef.current),
            signal: controller.signal,
          })
          if (searchSessionRef.current !== session) return
          if (!response.ok) {
            const error = errorFromHttpResponse(response.status, response.headers, new Date().toISOString())
            setSearchState(prev => prev && prev.query === q
              ? (append && prev.items.length > 0
                ? { ...prev, loadingMore: false, error }
                : { query: q, status: 'error', items: [], error, page: 0, total: 0, hasMore: false, loadingMore: false })
              : prev)
            return
          }
          let data
          try {
            data = await response.json()
          } catch {
            const error = { code: 'parse', at: new Date().toISOString() }
            setSearchState(prev => prev && prev.query === q ? { ...prev, loadingMore: false, error } : prev)
            return
          }
          if (searchSessionRef.current !== session) return
          const fresh = parseGitHubSearchItems(data, SEARCH_RESULT_LIMIT)
          const total = data && Number.isFinite(data.total_count) ? data.total_count : 0
          let items = fresh
          if (append) {
            const seen = new Set()
            items = []
            for (const item of [...(githubSearchRef.current ? githubSearchRef.current.items : []), ...fresh]) {
              if (seen.has(item.key)) continue
              seen.add(item.key)
              items.push(item)
            }
          }
          const hasMore = fresh.length > 0
            && items.length < Math.min(total || SEARCH_RESULT_MAX, SEARCH_RESULT_MAX)
            && page * SEARCH_RESULT_LIMIT < SEARCH_RESULT_MAX
          setSearchState({
            query: q, status: 'done', items, error: null, page, total,
            viewPage: append ? (githubSearchRef.current ? githubSearchRef.current.viewPage || 1 : 1) : 1,
            loadingMore: false, hasMore,
          })
        } catch (error) {
          if (controller.signal.aborted || searchSessionRef.current !== session) return
          const err = {
            code: 'network',
            message: error instanceof Error ? error.message : String(error),
            at: new Date().toISOString(),
          }
          setSearchState(prev => prev && prev.query === q ? { ...prev, loadingMore: false, error: err } : prev)
        }
      }

      function toggleSectionCollapsed(sectionId) {
        setState(previous => sectionId === null
          ? toggleUngroupedCollapsed(previous)
          : toggleGroupCollapsed(previous, sectionId))
      }

      function setFilter(filter) {
        setState(previous => setGroupFilter(previous, filter))
      }

      function changeSort(event) {
        const mode = event.target.value === 'added' ? 'added' : 'updated'
        setState(previous => setSortMode(previous, mode))
      }

      function addGroup(name) {
        const base = stateRef.current
        const next = createGroup(base, { id: makeId('group'), name })
        if (next === base) return
        stateRef.current = next
        setState(next)
      }

      function renameGroupAction(id, name) {
        const base = stateRef.current
        const next = renameGroup(base, id, name)
        if (next === base) return
        stateRef.current = next
        setState(next)
      }

      function deleteGroupAction(id) {
        const base = stateRef.current
        const next = deleteGroup(base, id)
        if (next === base) return
        stateRef.current = next
        setState(next)
      }

      function saveRepo(input) {
        const base = stateRef.current
        if (!modal || modal.type !== 'repo' || modal.mode !== 'edit' || !modal.repoId) return
        const existing = base.repos.find(repo => repo.id === modal.repoId)
        if (!existing) {
          setModal(null)
          return
        }
        const next = updateRepo(base, existing.id, input)
        if (next === base) return
        const updated = next.repos.find(repo => repo.id === existing.id)
        const addressChanged = repoKeyOf(existing.owner, existing.repo) !== repoKeyOf(updated.owner, updated.repo)
        stateRef.current = next
        setState(next)
        setModal(null)
        if (addressChanged) {
          refreshOne(updated)
          if (githubUserRef.current && tokenRef.current.trim()) void importStars(null, true)
        }
      }

      function deleteRepoAction(id) {
        const base = stateRef.current
        const target = base.repos.find(repo => repo.id === id)
        const next = removeRepo(base, id)
        stateRef.current = next
        setState(next)
        setModal(null)
        if (target && hasRepoAddress(target) && githubUserRef.current && tokenRef.current.trim()) {
          void importStars(null, true)
        }
      }

      function batchMove(ids, groupId) {
        const base = stateRef.current
        const next = batchSetGroup(base, ids, groupId)
        if (next === base) return
        stateRef.current = next
        setState(next)
      }

      function batchNote(ids, note, append) {
        const base = stateRef.current
        const next = batchSetNote(base, ids, note, append)
        if (next === base) return
        stateRef.current = next
        setState(next)
      }

      function batchRemove(ids) {
        const base = stateRef.current
        const removedRepos = base.repos.filter(repo => ids.includes(repo.id) && hasRepoAddress(repo))
        const next = batchRemoveRepos(base, ids)
        if (next === base) return
        stateRef.current = next
        setState(next)
        setSelectedSet(new Set())
        if (removedRepos.length > 0 && githubUserRef.current && tokenRef.current.trim()) {
          void importStars(null, true)
        }
      }

      function toggleBatchMode() {
        setBatchMode(previous => !previous)
        setSelectedSet(new Set())
      }

      function toggleSelect(id) {
        setSelectedSet(previous => {
          const next = new Set(previous)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }

      function toggleSelectAll() {
        setSelectedSet(previous => {
          const everySelected = allRepoIds.length > 0 && allRepoIds.every(id => previous.has(id))
          return everySelected ? new Set() : new Set(allRepoIds)
        })
      }

      function saveSearchResult(item, groupId, note) {
        const base = stateRef.current
        if (base.repos.some(repo => hasRepoAddress(repo) && repoKeyOf(repo.owner, repo.repo) === item.key)) return
        const id = makeId('repo')
        const nextGroup = typeof groupId === 'string' && base.groups.some(group => group.id === groupId) ? groupId : null
        const name = cleanName(item.name) && cleanName(item.name).length <= MAX_REPO_NAME
          ? cleanName(item.name)
          : item.repo.slice(0, MAX_REPO_NAME)
        const next = addRepo(base, {
          id, name, owner: item.owner, repo: item.repo, groupId: nextGroup,
          note: note || '', addedAt: new Date().toISOString(),
        })
        if (next === base) return
        const added = next.repos.find(repo => repo.id === id)
        stateRef.current = next
        setState(next)
        refreshOne(added)
        if (githubUserRef.current && tokenRef.current.trim()) void importStars(null, true)
      }

      async function loginGithub(tokenValue) {
        const trimmed = String(tokenValue || '').trim()
        if (!trimmed) return { error: t('accountLoginRequired') }
        try {
          const outcome = await requestGithub(buildGitHubUserUrl(), trimmed)
          if (!outcome.ok) return { error: errorText(outcome.error, t, active) }
          const user = parseGitHubUser(outcome.data)
          if (!user) return { error: t('accountAuthFailed') }
          setToken(trimmed)
          tokenRef.current = trimmed
          setGithubUser(user)
          githubUserRef.current = user
          starsSyncedRef.current = true
          const importedGroup = stateRef.current.groups.length > 0 ? stateRef.current.groups[0].id : null
          void importStars(importedGroup, true)
          return { ok: true, login: user.login }
        } catch (error) {
          return { error: error instanceof Error ? error.message : t('accountAuthFailed') }
        }
      }

      function logoutGithub() {
        setGithubUser(null)
        setToken('')
        githubUserRef.current = null
      }

      async function restoreBackup(data) {
        const states = recoveredStatesFromPayload(data)
        if (states.length === 0) return { error: t('restoreEmpty') }
        const merged = mergeRecoveredStates(stateRef.current, data)
        applyState(merged.state)
        if (githubUserRef.current && tokenRef.current.trim()) void importStars(null, true)
        return {
          added: merged.added,
          duplicates: merged.duplicates,
          groupsAdded: merged.groupsAdded,
          total: merged.total,
        }
      }

      async function importStars(groupId, quiet = false) {
        const currentToken = tokenRef.current.trim()
        if (!currentToken || !githubUserRef.current) return { error: t('accountLoginRequired') }
        if (starsSyncingRef.current) {
          starsRerunRef.current = true
          if (groupId) starsPendingGroupRef.current = groupId
          return { queued: true }
        }
        starsSyncingRef.current = true
        if (!quiet) setImportingStars(true)
        try {
          return await runStarSync(groupId || starsPendingGroupRef.current || null)
        } catch (error) {
          return { error: error instanceof Error ? error.message : t('accountAuthFailed') }
        } finally {
          starsSyncingRef.current = false
          if (!quiet) setImportingStars(false)
          if (starsRerunRef.current) {
            starsRerunRef.current = false
            const rerunGroup = starsPendingGroupRef.current
            starsPendingGroupRef.current = null
            window.setTimeout(() => { void importStars(rerunGroup, true) }, 0)
          }
        }
      }
      syncStarsRef.current = importStars

      async function runStarSync(groupId) {
        const tokenValue = tokenRef.current.trim()
        const nowIso = () => new Date().toISOString()
        applyState(reconcileStarOps(stateRef.current))
        const remote = await fetchAllStarred(tokenValue)
        if (!remote.ok) {
          const err = remote.error || { code: 'unknown' }
          applyState(setStarSync(stateRef.current, { lastAttemptAt: nowIso(), lastError: err }))
          return { error: errorText(err, t, active) }
        }
        const remoteKeys = new Set(remote.items.map(item => item.key))
        const groups = stateRef.current.groups
        let targetGroup = typeof groupId === 'string' && groups.some(group => group.id === groupId)
          ? groupId
          : (groups.length > 0 ? groups[0].id : null)
        if (!targetGroup && remote.items.length > 0) {
          const created = createGroup(stateRef.current, { id: makeId('group'), name: t('accountDefaultGroupName') })
          if (created !== stateRef.current) applyState(created)
          targetGroup = stateRef.current.groups[0] ? stateRef.current.groups[0].id : null
        }
        let added = 0
        if (targetGroup) {
          const merged = syncStarredRepos(stateRef.current, remote.items, targetGroup)
          added = merged.added
          applyState(merged.state)
        }
        applyState(reconcileStarOps(stateRef.current))
        let queuedState = stateRef.current
        for (const target of computeStarPushTargets(queuedState, remoteKeys)) {
          queuedState = queueStarOp(queuedState, target.owner, target.repo, 'star')
        }
        applyState(queuedState)

        const ops = Array.isArray(stateRef.current.pendingStarOps)
          ? stateRef.current.pendingStarOps.map(op => ({ ...op }))
          : []
        let pushed = 0
        let failed = 0
        let abortError = null
        const abortOn = (status, error) => status === 0 || status === 401 || status === 403 || status === 429
          || (error && error.code === 'rateLimit')
        await mapLimit(ops, 4, async (opSnap) => {
          if (abortError) return
          const latest = stateRef.current
          const currentOp = (latest.pendingStarOps || []).find(item => item.key === opSnap.key)
          if (!currentOp || currentOp.op !== opSnap.op) return
          if (currentOp.op === 'star') {
            const repo = latest.repos.find(item => hasRepoAddress(item)
              && repoKeyOf(item.owner, item.repo) === currentOp.key)
            if (!repo) {
              applyState(queueStarOp(stateRef.current, currentOp.owner, currentOp.repo, 'unstar'))
              return
            }
            if (remoteKeys.has(currentOp.key)) {
              applyState(removeStarOp(stateRef.current, currentOp.key))
              return
            }
            const outcome = await requestGithub(buildStarRepoUrl(repo.owner, repo.repo), tokenValue, {
              method: 'PUT', body: '',
            })
            if (outcome.ok) {
              pushed += 1
              const afterOp = (stateRef.current.pendingStarOps || []).find(item => item.key === currentOp.key)
              if (afterOp && afterOp.op === 'star') applyState(removeStarOp(stateRef.current, currentOp.key))
              return
            }
            failed += 1
            const failedOp = (stateRef.current.pendingStarOps || []).find(item => item.key === currentOp.key)
            if (failedOp && failedOp.op === 'star') {
              applyState(markStarOpFailure(stateRef.current, currentOp.key, outcome.error))
            }
            if (abortOn(outcome.status, outcome.error)) abortError = outcome.error || { code: 'unknown' }
            return
          }
          const outcome = await requestGithub(buildStarRepoUrl(currentOp.owner, currentOp.repo), tokenValue, {
            method: 'DELETE',
          })
          if (outcome.ok || outcome.status === 304 || outcome.status === 404) {
            const afterOp = (stateRef.current.pendingStarOps || []).find(item => item.key === currentOp.key)
            if (afterOp && afterOp.op === 'unstar') applyState(removeStarOp(stateRef.current, currentOp.key))
            return
          }
          failed += 1
          const failedOp = (stateRef.current.pendingStarOps || []).find(item => item.key === currentOp.key)
          if (failedOp && failedOp.op === 'unstar') {
            applyState(markStarOpFailure(stateRef.current, currentOp.key, outcome.error))
          }
          if (abortOn(outcome.status, outcome.error)) abortError = outcome.error || { code: 'unknown' }
        })
        const pending = Array.isArray(stateRef.current.pendingStarOps) ? stateRef.current.pendingStarOps.length : 0
        const previousSync = stateRef.current.starSync || {}
        const syncError = abortError || (failed > 0 ? { code: 'unknown', message: t('accountPushFailed', { count: failed }) } : null)
        applyState(setStarSync(stateRef.current, {
          lastSyncedAt: failed === 0 && !abortError ? nowIso() : previousSync.lastSyncedAt || null,
          lastAttemptAt: nowIso(),
          lastError: syncError,
        }))
        if (abortError) {
          const message = abortError.code === 'rateLimit' || abortError.status === 429
            ? errorText(abortError, t, active)
            : abortError.status === 401
              ? t('errorToken')
              : (failed > 0 ? t('accountPushFailed', { count: failed }) : errorText(abortError, t, active))
          return { error: message, added, pushed, pending, failed }
        }
        if (failed > 0) return { error: t('accountPushFailed', { count: failed }), added, pushed, pending, failed }
        return { added, pushed, pending, failed: 0 }
      }

      function exportFavorites() {
        const base = stateRef.current
        if (base.repos.length === 0) return
        const payload = {
          app: 'repo-favorites',
          version: 1,
          exportedAt: new Date().toISOString(),
          sortMode: base.sortMode,
          refreshMinutes: base.refreshMinutes,
          pendingStarOps: base.pendingStarOps || [],
          starSync: base.starSync || null,
          groups: base.groups.map(group => ({ id: group.id, name: group.name, collapsed: group.collapsed })),
          repos: base.repos.map(repo => ({
            id: repo.id,
            name: repo.name,
            owner: repo.owner,
            repo: repo.repo,
            groupId: repo.groupId,
            note: repo.note,
            addedAt: repo.addedAt,
            release: repo.release,
            releaseCheckedAt: repo.releaseCheckedAt,
            hasNewRelease: repo.hasNewRelease,
            newReleaseAt: repo.newReleaseAt,
          })),
        }
        try {
          const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const link = document.createElement('a')
          link.href = url
          link.download = `repo-favorites-${new Date().toISOString().slice(0, 10)}.json`
          document.body.appendChild(link)
          link.click()
          link.remove()
          window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        } catch (error) {
          console.error('[repo-favorites] Export failed:', error)
        }
      }

      function openEdit(repo, anchorRect) {
        setModal({ type: 'repo', mode: 'edit', repoId: repo.id, initialGroupId: null, anchorRect })
      }

      function openDelete(repo, anchorRect) {
        setModal({ type: 'confirmRepo', repoId: repo.id, anchorRect })
      }

      let modalElement = null
      if (modal && modal.type === 'repo') {
        const repo = state.repos.find(item => item.id === modal.repoId)
        if (repo) {
          modalElement = h(RepoFormModal, {
            mode: 'edit', repo, state, initialGroupId: null, t,
            onCancel: () => setModal(null), onSave: saveRepo,
            onDelete: (anchorRect) => openDelete(repo, anchorRect),
            anchorRect: modal.anchorRect,
          })
        }
      } else if (modal && modal.type === 'groups') {
        modalElement = h(GroupsModal, {
          anchorRect: modal.anchorRect, state, t, onCancel: () => setModal(null),
          onCreate: addGroup, onRename: renameGroupAction, onDelete: deleteGroupAction,
        })
      } else if (modal && modal.type === 'confirmRepo') {
        const repo = state.repos.find(item => item.id === modal.repoId)
        if (repo) {
          modalElement = h(ConfirmDeleteModal, {
            anchorRect: modal.anchorRect, repo, t, onCancel: () => setModal(null),
            onConfirm: () => deleteRepoAction(repo.id),
          })
        }
      } else if (modal && modal.type === 'favorite') {
        const item = modal.item
        const filter = state.groupFilter
        const presetGroupId = filter !== 'all' && filter !== 'ungrouped'
          && state.groups.some(group => group.id === filter) ? filter : null
        modalElement = h(FavoriteModal, {
          anchorRect: modal.anchorRect, item, state, presetGroupId, t,
          onCancel: () => setModal(null),
          onConfirm: (choice) => {
            saveSearchResult(item, choice.groupId, choice.note)
            setModal(null)
          },
        })
      } else if (modal && modal.type === 'settings') {
        modalElement = h(SettingsModal, {
          anchorRect: modal.anchorRect, token, refreshMinutes: state.refreshMinutes,
          githubUser, state, t, refreshing, importing: importingStars,
          onCancel: () => setModal(null),
          onSave: (next) => {
            setToken(next.token)
            if (next.token !== token) setGithubUser(null)
            setState(previous => setRefreshMinutes(previous, next.refreshMinutes))
            setModal(null)
          },
          onRefresh: refreshAll,
          onLogin: loginGithub,
          onLogout: logoutGithub,
          onImportStars: importStars,
          onRestoreBackup: restoreBackup,
        })
      }

      function renderSection(section) {
        const label = section.id === null ? t('ungrouped') : section.name
        return h('section', {
          key: section.key, className: 'rfav-group',
          style: { '--rfav-group-accent': groupAccentColor(section.id === null ? 'ungrouped' : section.id) },
        },
          h('div', { className: 'rfav-group-head' },
            h('button', {
              type: 'button', className: 'rfav-group-toggle',
              'aria-expanded': !section.collapsed,
              'aria-label': t(section.collapsed ? 'expandGroup' : 'collapseGroup', { name: label }),
              onClick: () => toggleSectionCollapsed(section.id),
            },
            icon(section.collapsed ? 'chevronRight' : 'chevronDown', 14),
            h('span', { className: 'rfav-group-name' }, label),
            h('span', { className: 'rfav-group-count' }, String(section.items.length)))),
          section.collapsed ? null : h('div', { className: 'rfav-list' },
            section.items.length === 0
              ? h('div', { className: 'rfav-empty-line' },
                h('span', null, t(section.id === null ? 'ungroupedEmpty' : 'groupEmpty')))
              : section.items.map(repo => h(RepoRow, {
                key: repo.id, repo, t, active,
                onOpen: openExternal,
                onEdit: openEdit,
                onMarkRead: (id) => setState(previous => markRepoRead(previous, id)),
                selectable: batchMode,
                selected: selectedSet.has(repo.id),
                onToggleSelect: toggleSelect,
              }))))
      }

      return h('div', { className: 'rfav-root' },
        h('style', null, CSS),
        h('div', { className: 'rfav-shell' },
          h('header', { className: 'rfav-topbar' },
            h('form', {
              className: 'rfav-search', role: 'search',
              onSubmit: (event) => { event.preventDefault(); startGithubSearch(query) },
            },
            h('span', { className: 'rfav-search-icon' }, icon('search', 15)),
            h('input', {
              ref: searchInputRef, className: 'rfav-search-input', type: 'search', value: query,
              placeholder: t('searchPlaceholder'), 'aria-label': t('searchLabel'),
              autoComplete: 'off', spellCheck: false,
              onChange: handleQueryChange,
            }),
            query ? h('button', {
              type: 'button', className: 'rfav-icon-btn rfav-search-clear',
              'aria-label': t('clearSearch'), title: t('clearSearch'), onClick: clearSearch,
            }, icon('close', 13)) : null,
            h('button', {
              type: 'submit', className: 'rfav-icon-btn rfav-search-submit rfav-icon-btn-accent',
              disabled: !query.trim() || searching, title: t('searchGithub'), 'aria-label': t('searchGithub'),
            }, searching ? h('span', { className: 'rfav-spinner' }) : icon('search', 15))),
            h('div', { className: 'rfav-topbar-actions' },
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-secondary',
                onClick: (event) => setModal({ type: 'groups', anchorRect: rectOf(event) }),
              }, icon('folder', 14), h('span', null, t('manageGroups'))),
              h('button', {
                type: 'button', className: `rfav-btn ${batchMode ? 'rfav-btn-primary' : 'rfav-btn-secondary'}`,
                disabled: state.repos.length === 0 && !batchMode,
                onClick: toggleBatchMode,
              }, icon('list', 14), h('span', null, t(batchMode ? 'batchExit' : 'batchEdit'))),
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-secondary',
                disabled: state.repos.length === 0, onClick: exportFavorites,
              }, icon('download', 14), h('span', null, t('exportAction'))),
              h('button', {
                type: 'button', className: 'rfav-icon-btn rfav-icon-btn-border',
                title: refreshing ? t('refreshing') : t('refreshNow'),
                'aria-label': refreshing ? t('refreshing') : t('refreshNow'),
                disabled: refreshing || !hasAddressRepo,
                onClick: refreshAll,
              }, refreshing ? h('span', { className: 'rfav-spinner' }) : icon('refresh', 15)),
              h('button', {
                type: 'button', className: 'rfav-icon-btn rfav-icon-btn-border',
                title: t('settingsButton'), 'aria-label': t('settingsButton'),
                onClick: (event) => setModal({ type: 'settings', anchorRect: rectOf(event) }),
              }, icon('key', 15)))),
          storageError ? h('div', { className: 'rfav-banner', role: 'status' }, icon('warning', 15), h('span', null, t('storageError'))) : null,
          rateLimited
            ? h('div', { className: 'rfav-banner is-warn', role: 'status' },
              icon('key', 15),
              h('span', { className: 'rfav-banner-text' }, t('rateLimitBanner')),
              h('button', {
                type: 'button', className: 'rfav-btn rfav-btn-secondary rfav-btn-sm rfav-banner-action',
                onClick: (event) => setModal({ type: 'settings', anchorRect: rectOf(event) }),
              }, t('rateLimitAction')))
            : failedRepos.length > 0
              ? h('div', { className: 'rfav-banner', role: 'status' },
                icon('warning', 15),
                h('span', { className: 'rfav-banner-text' }, t('errorBanner', { count: failedRepos.length })))
              : null,
          progress ? h('div', {
            className: 'rfav-progress', role: 'progressbar',
            'aria-valuemin': 0, 'aria-valuemax': progress.total, 'aria-valuenow': progress.done,
            'aria-label': t('refreshProgress', { done: progress.done, total: progress.total }),
          }, h('span', { style: { width: `${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` } })) : null,
          githubSearch ? h(GitHubSearchPanel, {
            result: githubSearch, t, active, savedKeys,
            onFavorite: (item, anchorRect) => setModal({ type: 'favorite', item, anchorRect }),
            onRetry: (term) => startGithubSearch(term || query),
            onPageChange: changeGithubSearchPage,
          }) : null,
          state.repos.length > 0 ? h('div', { className: 'rfav-filters', role: 'group', 'aria-label': t('filterLabel') },
            h('button', {
              type: 'button', className: `rfav-chip${state.groupFilter === 'all' ? ' is-active' : ''}`,
              'aria-pressed': state.groupFilter === 'all', onClick: () => setFilter('all'),
            }, h('span', null, t('filterAll')), h('span', { className: 'rfav-chip-count' }, String(state.repos.length))),
            ungroupedCount > 0 ? h('button', {
              type: 'button', className: `rfav-chip${state.groupFilter === 'ungrouped' ? ' is-active' : ''}`,
              'aria-pressed': state.groupFilter === 'ungrouped', onClick: () => setFilter('ungrouped'),
            }, h('span', null, t('ungrouped')), h('span', { className: 'rfav-chip-count' }, String(ungroupedCount))) : null,
            state.groups.filter(group => (groupCounts.get(group.id) || 0) > 0).map(group => h('button', {
              key: group.id, type: 'button',
              className: `rfav-chip${state.groupFilter === group.id ? ' is-active' : ''}`,
              'aria-pressed': state.groupFilter === group.id,
              onClick: () => setFilter(group.id),
            }, h('span', null, group.name), h('span', { className: 'rfav-chip-count' }, String(groupCounts.get(group.id) || 0)))),
            h('label', { className: 'rfav-sort' },
              h('span', null, t('sortLabel')),
              h('select', {
                className: 'rfav-select rfav-select-compact', value: state.sortMode,
                'aria-label': t('sortLabel'), onChange: changeSort,
              },
              h('option', { value: 'updated' }, t('sortUpdated')),
              h('option', { value: 'added' }, t('sortAdded'))))) : null,
          batchMode && state.repos.length > 0 ? h(BatchBar, {
            state, t, selectedIds: activeSelectedIds, allIds: allRepoIds,
            onToggleAll: toggleSelectAll, onApplyGroup: batchMove, onApplyNote: batchNote, onRemove: batchRemove,
          }) : null,
          state.repos.length === 0
            ? h('div', { className: 'rfav-empty' },
              h('div', { className: 'rfav-empty-icon' }, icon('bookmark', 26)),
              h('h2', null, t('emptyTitle')),
              h('p', null, t('emptyDesc')),
              h('div', { className: 'rfav-empty-actions' },
                h('button', {
                  type: 'button', className: 'rfav-btn rfav-btn-primary',
                  onClick: () => {
                    if (searchInputRef.current) searchInputRef.current.focus()
                  },
                }, icon('search', 15), t('searchGithub'))))
            : sections.map(renderSection),
          modalElement))
    }

    function install(ctx) {
      const locale = ctx.locale
      ctx.effect(() => locale.register(NS, { en: MESSAGES.en, zh: MESSAGES.zh }), 'repo-favorites: locale')
      const t = locale.bind(NS)

      const Page = () => h(FavoritesPage, { ctx, t, locale })

      // 入口挂在插件页的标签栏，而不是左侧栏 / 独立 main 面板。
      // order 3 排在「已安装」(0)、市场(1) 与版本管理(2) 之后。
      ctx.slots.inject('plugins.tab', () => ctx.slots.register({
        name: 'plugins.tab', id: PANEL_ID, order: 3, label: () => t('navTitle'),
      }, Page))
    }

    function fetchLatestReleaseOutcome(target, signal, token = '') {
      const checkedAt = new Date().toISOString()
      const request = releaseRequestFor(target, token)
      return fetch(request.url, {
        method: 'GET', headers: request.headers, signal, cache: 'no-store',
      }).then(async (response) => {
        if (response.status === 304) {
          return {
            ok: true, notModified: true, release: null,
            etag: response.headers.get('etag') || target.etag || null, checkedAt,
          }
        }
        if (!response.ok) {
          return { ok: false, error: errorFromHttpResponse(response.status, response.headers, checkedAt) }
        }
        let data
        try {
          data = await response.json()
        } catch {
          return { ok: false, error: { code: 'parse', at: checkedAt } }
        }
        if (!Array.isArray(data)) return { ok: false, error: { code: 'parse', at: checkedAt } }
        return {
          ok: true, notModified: false, release: interpretReleaseList(data),
          etag: response.headers.get('etag') || null, checkedAt,
        }
      })
    }

    const CSS = `
.rfav-root {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
  overflow: auto;
  --rfav-accent: #2563eb;
  --rfav-accent-strong: #1d4ed8;
  --rfav-accent-2: #4f46e5;
  --rfav-accent-soft: rgba(37, 99, 235, 0.12);
  --rfav-accent-border: rgba(37, 99, 235, 0.42);
  --rfav-cyan: #0891b2;
  --rfav-card-border: color-mix(in srgb, var(--rfav-accent) 42%, var(--dsw-alias-border-l2));
  --rfav-card-shadow: 0 1px 2px rgba(15, 23, 42, 0.07), 0 0 0 1px color-mix(in srgb, var(--rfav-accent) 8%, transparent);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
}
.rfav-root *,
.rfav-root *::before,
.rfav-root *::after { box-sizing: border-box; }
.rfav-shell {
  max-width: 1144px;
  margin: 0 auto;
  padding: 20px clamp(16px, 3vw, 32px) 56px;
}
html[data-platform='darwin'] .rfav-shell {
  padding-top: calc(20px + var(--dsh-frame-top-clearance, 0px));
}
.rfav-root button,
.rfav-root input,
.rfav-root select { font-family: inherit; }
.rfav-root a:focus-visible,
.rfav-root button:focus-visible,
.rfav-root input:focus-visible,
.rfav-root select:focus-visible {
  outline: 2px solid var(--rfav-accent);
  outline-offset: 2px;
}
.rfav-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.rfav-topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.rfav-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 10px;
  margin-left: -10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  cursor: pointer;
}
.rfav-back:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  color: var(--dsw-alias-label-primary);
}
.rfav-topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rfav-meta { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.rfav-inline-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.rfav-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.rfav-title {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0;
  font-size: 24px;
  line-height: 1.25;
  font-weight: 650;
  letter-spacing: -0.01em;
}
.rfav-title-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border: 1px solid var(--rfav-accent-border);
  border-radius: 999px;
  background: var(--rfav-accent-soft);
  color: var(--rfav-accent);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
  letter-spacing: 0;
}
.rfav-subtitle {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.rfav-hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.rfav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 13px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, opacity 0.15s;
}
.rfav-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.rfav-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.rfav-btn-primary {
  border-color: transparent;
  background: linear-gradient(135deg, var(--rfav-accent), var(--rfav-accent-2));
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.28);
}
.rfav-btn-primary:hover:not(:disabled) {
  border-color: transparent;
  background: linear-gradient(135deg, var(--rfav-accent-strong), #4338ca);
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.34);
}
.rfav-btn-secondary { background: var(--dsw-alias-bg-layer-1); }
.rfav-btn-danger {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 38%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.rfav-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 20%, transparent);
}
.rfav-btn-sm { min-height: 30px; padding: 0 10px; border-radius: 8px; font-size: 12px; }
.rfav-btn-xs { min-height: 24px; padding: 0 7px; border-radius: 7px; font-size: 11px; gap: 4px; }
.rfav-btn-tiny {
  min-height: 26px;
  padding: 0 8px;
  border-color: var(--rfav-accent-border);
  border-radius: 7px;
  background: var(--rfav-accent-soft);
  color: var(--rfav-accent);
  font-size: 11px;
}
.rfav-btn-tiny:hover:not(:disabled) {
  background: color-mix(in srgb, var(--rfav-accent) 18%, transparent);
}
.rfav-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  flex: 0 0 auto;
}
.rfav-icon-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  color: var(--dsw-alias-label-primary);
}
.rfav-icon-btn-danger:hover {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.rfav-icon-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.rfav-icon-btn-sm { width: 24px; height: 24px; border-radius: 6px; }
.rfav-icon-btn-border { border-color: var(--dsw-alias-border-l2); }
.rfav-icon-btn-accent {
  border-color: transparent;
  background: linear-gradient(135deg, var(--rfav-accent), var(--rfav-accent-2));
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.28);
}
.rfav-icon-btn-accent:hover:not(:disabled) {
  border-color: transparent;
  background: linear-gradient(135deg, var(--rfav-accent-strong), #4338ca);
  color: #ffffff;
}
.rfav-input,
.rfav-select,
.rfav-textarea {
  min-height: 36px;
  padding: 0 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  outline: none;
}
.rfav-input { width: 100%; }
.rfav-textarea { width: 100%; min-height: 76px; padding: 8px 11px; resize: vertical; line-height: 1.5; }
.rfav-input::placeholder,
.rfav-textarea::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.82; }
.rfav-input:focus,
.rfav-select:focus,
.rfav-textarea:focus {
  border-color: var(--rfav-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rfav-accent) 18%, transparent);
}
.rfav-select { cursor: pointer; }
.rfav-select-compact { min-height: 30px; padding: 0 8px; font-size: 12px; border-radius: 8px; }
.rfav-select-full { width: 100%; }
.rfav-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12.5px;
}
.rfav-banner.is-warn {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent);
  color: var(--dsw-alias-state-warn-primary);
}
.rfav-banner-text { flex: 1 1 auto; min-width: 0; }
.rfav-banner-action { flex: 0 0 auto; margin-left: auto; }
.rfav-progress {
  height: 3px;
  margin: -10px 0 18px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.rfav-progress > span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--rfav-accent), var(--rfav-cyan));
  border-radius: inherit;
  transition: width 0.2s ease;
}
.rfav-search {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 260px;
  max-width: 480px;
  min-width: 200px;
  padding: 2px 3px 2px 10px;
  border: 1px solid var(--rfav-card-border);
  border-radius: 9px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--rfav-accent) 5%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1));
  box-shadow: var(--rfav-card-shadow);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.rfav-search:focus-within {
  border-color: var(--rfav-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rfav-accent) 16%, transparent);
}
.rfav-search-icon { display: inline-flex; color: var(--rfav-accent); flex: 0 0 auto; }
.rfav-search-input {
  flex: 1;
  min-width: 80px;
  min-height: 26px;
  padding: 0 4px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.rfav-search-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.82; }
.rfav-search-input::-webkit-search-cancel-button { display: none; }
.rfav-search-clear { width: 24px; height: 24px; }
.rfav-search-submit { width: 26px; height: 26px; border-radius: 7px; }
.rfav-gh-panel {
  margin: 0 0 20px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
.rfav-gh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.rfav-gh-head-spin { display: inline-flex; }
.rfav-gh-head-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.rfav-gh-count { color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.rfav-gh-state {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 16px 14px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.rfav-gh-state.is-error { color: var(--dsw-alias-state-error-primary); }
.rfav-gh-state .rfav-btn { margin-left: auto; }
.rfav-gh-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 0 12px 14px;
}
.rfav-gh-more-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.rfav-gh-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(164px, 1fr));
  gap: 6px;
  padding: 8px 10px 10px;
}
.rfav-gh-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--rfav-card-border);
  border-radius: 8px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--rfav-accent) 5%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1));
  box-shadow: var(--rfav-card-shadow);
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}
.rfav-gh-card:hover {
  border-color: var(--rfav-accent);
  box-shadow: 0 6px 18px rgba(37, 99, 235, 0.14);
  transform: translateY(-1px);
}
.rfav-gh-card .rfav-repo-link { font-size: 12px; }
.rfav-gh-card .rfav-desc {
  margin: 0; flex: 1 1 auto; font-size: 11px;
  display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden;
}
.rfav-gh-card .rfav-gh-actions { justify-content: flex-start; }
.rfav-gh-card .rfav-gh-meta { gap: 6px; font-size: 11px; }
.rfav-gh-card .rfav-gh-actions .rfav-btn-sm { min-height: 24px; padding: 0 6px; border-radius: 7px; font-size: 11px; }
.rfav-repo-link {
  color: var(--rfav-accent);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  word-break: break-word;
}
.rfav-repo-link:hover { text-decoration: underline; }
.rfav-desc {
  margin: 3px 0 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.rfav-gh-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.rfav-meta-item { display: inline-flex; align-items: center; gap: 4px; }
.rfav-archived-badge {
  padding: 1px 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  font-size: 11px;
}
.rfav-gh-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.rfav-filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.rfav-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--rfav-accent) 28%, var(--dsw-alias-border-l2));
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  cursor: pointer;
}
.rfav-chip:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
  color: var(--dsw-alias-label-primary);
}
.rfav-chip.is-active {
  border-color: transparent;
  background: linear-gradient(135deg, var(--rfav-accent), var(--rfav-accent-2));
  color: #ffffff;
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.26);
}
.rfav-chip.is-active .rfav-chip-count { opacity: 0.9; }
.rfav-chip-count { font-size: 11px; opacity: 0.75; font-variant-numeric: tabular-nums; }
.rfav-sort {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.rfav-group {
  margin-bottom: 14px;
  padding: 10px 12px 12px;
  border: 1px solid color-mix(in srgb, var(--rfav-group-accent, var(--rfav-accent)) 30%, var(--dsw-alias-border-l2));
  border-radius: 14px;
  background: transparent;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}
.rfav-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.rfav-group-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  margin-left: -6px;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.rfav-group-toggle:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
}
.rfav-group-toggle svg { color: var(--rfav-group-accent, var(--rfav-accent)); }
.rfav-group-name { word-break: break-word; }
.rfav-group-count {
  padding: 1px 8px;
  border: 1px solid color-mix(in srgb, var(--rfav-group-accent, var(--rfav-accent)) 38%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--rfav-group-accent, var(--rfav-accent)) 15%, transparent);
  color: var(--rfav-group-accent, var(--rfav-accent));
  font-size: 11.5px;
  font-weight: 650;
}
.rfav-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 6px;
}
.rfav-empty-line {
  padding: 14px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 60%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.rfav-empty-line-action {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.rfav-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  padding: 6px 7px 7px 9px;
  border: 1px solid var(--rfav-card-border);
  border-radius: 9px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--rfav-accent) 5%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1));
  box-shadow: var(--rfav-card-shadow);
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s, transform 0.15s;
}
.rfav-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: linear-gradient(180deg, var(--rfav-accent), var(--rfav-cyan));
  opacity: 0.45;
  transition: opacity 0.18s ease;
}
.rfav-card:hover {
  border-color: var(--rfav-accent);
  background: linear-gradient(180deg, color-mix(in srgb, var(--rfav-accent) 9%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1));
  box-shadow: 0 8px 20px rgba(37, 99, 235, 0.16), 0 0 0 1px color-mix(in srgb, var(--rfav-accent) 20%, transparent);
  transform: translateY(-1px);
}
.rfav-card:hover::before,
.rfav-card.has-new::before { opacity: 1; }
.rfav-card.is-plain { cursor: default; }
.rfav-card.is-selectable { cursor: pointer; }
.rfav-card.is-selected {
  border-color: var(--rfav-accent);
  background: linear-gradient(180deg, color-mix(in srgb, var(--rfav-accent) 13%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--rfav-accent) 25%, transparent), 0 6px 16px rgba(37, 99, 235, 0.16);
}
.rfav-card-check {
  width: 14px;
  height: 14px;
  margin: 0;
  flex: 0 0 auto;
  accent-color: var(--rfav-accent);
  cursor: pointer;
}
.rfav-card.is-plain:hover {
  transform: none;
  box-shadow: var(--rfav-card-shadow);
  border-color: var(--rfav-card-border);
  background: var(--dsw-alias-bg-layer-1);
}
.rfav-repo-note {
  margin: 0;
  padding-left: 6px;
  border-left: 2px solid color-mix(in srgb, var(--rfav-accent) 42%, transparent);
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 82%, var(--rfav-accent));
  font-size: 12px;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.rfav-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.rfav-card-head .rfav-repo-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rfav-repo-name {
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
  text-decoration: none;
}
.rfav-repo-name:hover { color: var(--rfav-accent); text-decoration: underline; }
.rfav-repo-name.is-plain { cursor: default; }
.rfav-repo-name.is-plain:hover { color: inherit; text-decoration: none; }
.rfav-card-tools {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
}
.rfav-card-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.rfav-card-row-meta {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.rfav-card-row-actions {
  justify-content: flex-start;
  gap: 5px;
  flex-wrap: nowrap;
  overflow: hidden;
  margin-top: 1px;
}
.rfav-card-row-actions .rfav-version { max-width: 100%; }
.rfav-card-note {
  flex: 1 1 auto;
  min-width: 0;
  padding-left: 6px;
  border-left: 2px solid color-mix(in srgb, var(--rfav-accent) 42%, transparent);
  color: color-mix(in srgb, var(--dsw-alias-label-secondary) 82%, var(--rfav-accent));
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rfav-card-time {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.rfav-version {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  max-width: 100%;
  padding: 1px 5px;
  border: 1px solid color-mix(in srgb, var(--rfav-accent) 48%, transparent);
  border-radius: 999px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--rfav-accent) 16%, transparent), color-mix(in srgb, var(--rfav-cyan) 12%, transparent));
  color: var(--rfav-accent);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  text-decoration: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.rfav-version:hover { background: color-mix(in srgb, var(--rfav-accent) 18%, transparent); }
.rfav-version.is-muted {
  border-color: var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
  cursor: pointer;
}
.rfav-new-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #f59e0b;
  box-shadow: 0 0 0 2px color-mix(in srgb, #f59e0b 28%, transparent);
  flex: 0 0 auto;
}
.rfav-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 56px 20px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 16px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 60%, transparent);
  text-align: center;
}
.rfav-empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-bottom: 14px;
  border-radius: 14px;
  background: linear-gradient(135deg, var(--rfav-accent), var(--rfav-accent-2));
  color: #ffffff;
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.28);
}
.rfav-empty h2 { margin: 0 0 6px; font-size: 17px; font-weight: 600; }
.rfav-empty p { margin: 0; max-width: 440px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.rfav-empty-actions {
  display: flex;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 18px;
}
.rfav-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 12px;
}
.rfav-modal-title { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.35; }
.rfav-modal-body { padding: 4px 18px 18px; overflow: auto; }
.rfav-popover {
  position: fixed;
  z-index: 900;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--rfav-card-border);
  border-radius: 14px;
  background: var(--dsw-alias-bg-overlay);
  box-shadow: 0 16px 48px color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent);
  overflow: hidden;
}
.rfav-popover-body { padding: 4px 18px 18px; overflow: auto; }
.rfav-popover .rfav-modal-head { padding: 13px 18px 10px; }
.rfav-form { display: flex; flex-direction: column; gap: 14px; }
.rfav-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.rfav-label { color: var(--dsw-alias-label-primary); font-size: 12.5px; font-weight: 600; }
.rfav-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
.rfav-form-error {
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12.5px;
  line-height: 1.45;
}
.rfav-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 2px;
}
.rfav-form-actions-spacer { flex: 1 1 auto; }
.rfav-address-full {
  padding: 7px 10px;
  border: 1px dashed var(--rfav-accent-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--rfav-accent) 6%, transparent);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-all;
  max-width: 100%;
  user-select: all;
}
.rfav-batch { display: flex; flex-direction: column; gap: 12px; }
.rfav-batch-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.rfav-batch-check { display: inline-flex; align-items: center; gap: 6px; min-width: 0; cursor: pointer; font-size: 12.5px; }
.rfav-batch-check input { accent-color: var(--rfav-accent); width: 14px; height: 14px; flex: 0 0 auto; }
.rfav-batch-count { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.rfav-batch-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 4px;
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--rfav-card-border);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  list-style: none;
}
.rfav-batch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
}
.rfav-batch-row.is-selected {
  border-color: var(--rfav-accent-border);
  background: color-mix(in srgb, var(--rfav-accent) 8%, transparent);
}
.rfav-batch-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rfav-batch-group {
  flex: 0 0 auto;
  padding: 1px 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.rfav-batch-section { display: flex; flex-direction: column; gap: 6px; }
.rfav-batch-inline { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.rfav-batch-inline .rfav-select { flex: 1 1 160px; min-width: 0; }
.rfav-batch-footer { display: flex; justify-content: flex-end; }
.rfav-batchbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--rfav-card-border);
  border-radius: 12px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--rfav-accent) 6%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1));
  box-shadow: var(--rfav-card-shadow);
}
.rfav-batchbar-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rfav-batchbar-spacer { flex: 1 1 auto; }
.rfav-account-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border: 1px solid var(--rfav-card-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--rfav-accent) 5%, var(--dsw-alias-bg-layer-1));
}
.rfav-account-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rfav-account-avatar { width: 24px; height: 24px; border-radius: 50%; flex: 0 0 auto; }
.rfav-account-name { flex: 1 1 auto; min-width: 0; font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rfav-account-section .rfav-select { min-width: 0; flex: 1 1 140px; }
.rfav-batch-label { color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
.rfav-batch-note { flex: 1 1 180px; min-width: 120px; max-width: 360px; min-height: 30px; padding: 0 9px; font-size: 12px; }
.rfav-confirm-text { margin: 0 0 10px; font-size: 13.5px; line-height: 1.55; }
.rfav-address-preview {
  margin-bottom: 16px;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  word-break: break-all;
}
.rfav-group-create { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 12px; }
.rfav-group-create .rfav-input { flex: 1; min-width: 0; }
.rfav-group-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.rfav-group-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
}
.rfav-group-row-edit { align-items: stretch; }
.rfav-group-info { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.rfav-group-name { font-size: 13px; font-weight: 600; word-break: break-word; }
.rfav-group-meta { color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.rfav-group-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-wrap: wrap;
}
.rfav-group-confirm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  width: 100%;
}
.rfav-group-confirm .rfav-input { flex: 1; min-width: 180px; }
.rfav-group-confirm-text {
  flex: 1;
  min-width: 180px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12.5px;
  line-height: 1.45;
}
.rfav-spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  border: 2px solid color-mix(in srgb, currentColor 25%, transparent);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: rfav-spin 0.8s linear infinite;
}
@keyframes rfav-spin { to { transform: rotate(360deg); } }
@media (max-width: 760px) {
  .rfav-topbar { align-items: flex-start; }
  .rfav-topbar-right { width: 100%; }
  .rfav-search { width: 100%; }
  .rfav-gh-item { flex-direction: column; }
  .rfav-gh-actions { justify-content: flex-start; }
}
@media (prefers-reduced-motion: reduce) {
  .rfav-spinner { animation: none; }
  .rfav-progress > span,
  .rfav-btn,
  .rfav-card { transition: none; }
}
`

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        install(ctx)
      },
    }
  },
})
