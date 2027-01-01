import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_NAME = 'dsh-hui-sck'
const PANEL_ID = 'repo-favorites-629c3ac2'

const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
const source = await readFile(resolve(root, 'client.js'), 'utf8')
const en = JSON.parse(await readFile(resolve(root, 'locale/en.json'), 'utf8'))
const zh = JSON.parse(await readFile(resolve(root, 'locale/zh.json'), 'utf8'))
const icon = await readFile(resolve(root, 'icon.svg'), 'utf8')

assert.equal(manifest.name, PACKAGE_NAME)
assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
assert.equal(manifest.exports['./client'], './client.js')
assert.equal(manifest.exports['./icon'], './icon.svg')
assert.equal(manifest.dsh.client.platform, 'web')
assert.ok(manifest.files.includes('client.js'))
assert.ok(manifest.files.includes('cordis.patch.yml'))
assert.ok(manifest.files.includes('icon.svg'))
assert.ok(typeof en.meta.title === 'string' && en.meta.title.length > 0)
assert.ok(typeof en.meta.description === 'string' && en.meta.description.length > 0)
assert.ok(typeof zh.meta.title === 'string' && zh.meta.title.length > 0)
assert.ok(typeof zh.meta.description === 'string' && zh.meta.description.length > 0)
assert.match(icon, /^<svg\b[^>]*\bwidth="36"[^>]*\bheight="36"[^>]*\bviewBox="0 0 36 36"/)
assert.ok(!/<script|<style|<image|<foreignObject|\son\w+=/i.test(icon), 'icon must be self-contained geometry')

assert.match(source, /^window\.__ModuleLoader__\.load\(/)
assert.equal(icon.includes('data:'), false)
assert.equal(/\bimport\s+[^('"]/.test(source), false)
assert.equal(source.includes('require("@deepseek-ai'), false)
assert.equal(source.includes("require('@deepseek-ai"), false)

class FakeElement {
  constructor(type, props, children) {
    this.type = type
    this.props = props || {}
    this.children = children
  }
}
const fakeReact = {
  Fragment: Symbol.for('react.fragment'),
  createElement(type, props, ...children) { return new FakeElement(type, props, children) },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {},
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  useRef(value) { return { current: value } },
  useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot() },
  Component: class {},
}

function loadPlugin() {
  let handoff = null
  const window = { __ModuleLoader__: { load(value) { handoff = value } } }
  const globals = {
    window,
    console,
    React: fakeReact,
    URL,
    URLSearchParams,
    Intl,
    Date,
    Math,
    JSON,
    Promise,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Map,
    Set,
    Error,
    TypeError,
    RegExp,
    Symbol,
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    AbortController,
    setTimeout,
    clearTimeout,
  }
  globals.globalThis = globals
  vm.runInNewContext(source, globals, { filename: 'client.js' })
  assert.ok(handoff, 'client.js must register with the module loader')
  assert.equal(handoff.id, PACKAGE_NAME)
  let required = null
  const plugin = handoff.factory((specifier) => {
    assert.equal(specifier, 'react', 'only React is required from the module table')
    required = specifier
    return fakeReact
  })
  assert.equal(required, 'react')
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale'])
  assert.equal(typeof plugin.apply, 'function')
  return plugin
}

function makeHarness(plugin, activePanelId) {
  let active = 'zh'
  const dicts = new Map()
  const slotEntries = []
  const injections = []
  const effects = []
  const selectCalls = []
  const layout = {
    panelInfo: { getSnapshot: () => ({ activePanelId }) },
    selectPanel(id) { selectCalls.push(id); activePanelId = id },
  }
  const ctx = {
    locale: {
      register(ns, value) {
        dicts.set(ns, value)
        return () => { dicts.delete(ns) }
      },
      bind(ns) {
        return (key, params) => {
          const entry = dicts.get(ns) || {}
          const dict = entry[active] || entry.en || {}
          let text = dict[key] ?? key
          if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
          return text
        }
      },
      subscribe() { return () => {} },
      getSnapshot() { return { active, locales: [], revision: 1 } },
    },
    slots: {
      inject(name, callback) {
        const dispose = callback()
        injections.push({ name, dispose })
        return () => { if (typeof dispose === 'function') dispose() }
      },
      register(options, component) {
        const entry = { slot: options.name, options, component, disposed: false }
        slotEntries.push(entry)
        return () => { entry.disposed = true }
      },
    },
    get(name) { return name === 'layout' ? layout : undefined },
    effect(callback, label) {
      const dispose = callback()
      effects.push({ label, dispose })
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
  plugin.apply(ctx)
  return { ctx, dicts, slotEntries, injections, effects, selectCalls, setActive: value => { active = value } }
}

const plugin = loadPlugin()
const harness = makeHarness(plugin, PANEL_ID)

assert.equal(harness.injections.length, 1)
assert.deepEqual(harness.injections.map(item => item.name), ['plugins.tab'])
assert.equal(harness.slotEntries.length, 1)

const tab = harness.slotEntries.find(entry => entry.slot === 'plugins.tab')
assert.ok(tab)
assert.equal(tab.options.name, 'plugins.tab')
assert.equal(tab.options.id, PANEL_ID)
assert.equal(tab.options.order, 3)
assert.equal(typeof tab.component, 'function')
assert.equal(tab.disposed, false)
assert.equal(typeof tab.options.label, 'function')
assert.equal(tab.options.label(), '收藏仓库')
harness.setActive('en')
assert.equal(tab.options.label(), 'Repo favorites')

const dicts = harness.dicts.get('repoFavorites')
assert.ok(dicts, 'locale namespace must be registered during activation')
assert.deepEqual(Object.keys(dicts.en).sort(), Object.keys(dicts.zh).sort(), 'en and zh dictionaries must have the same keys')
for (const key of Object.keys(dicts.en)) {
  assert.ok(typeof dicts.en[key] === 'string' && dicts.en[key].length > 0, `en.${key}`)
  assert.ok(typeof dicts.zh[key] === 'string' && dicts.zh[key].length > 0, `zh.${key}`)
}
assert.equal(dicts.en.interval60, 'Every 60 minutes')
assert.ok(dicts.zh.githubResultsTitle.includes('{query}'))

// The locale registration is released by its own effect.
const localeEffect = harness.effects.find(effect => effect.label === 'repo-favorites: locale')
assert.ok(localeEffect)
localeEffect.dispose()
assert.equal(harness.dicts.has('repoFavorites'), false)

console.log('client registration checks passed.')
