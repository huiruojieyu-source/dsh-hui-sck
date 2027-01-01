import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [core, template, manifestText] = await Promise.all([
  readFile(resolve(root, 'src/core.mjs'), 'utf8'),
  readFile(resolve(root, 'src/client.template.js'), 'utf8'),
  readFile(resolve(root, 'package.json'), 'utf8'),
])
const manifest = JSON.parse(manifestText)
const packageName = 'dsh-hui-sck'
if (manifest.name !== packageName) throw new Error(`Unexpected package name: ${manifest.name}`)
if (!template.includes(packageName)) throw new Error('Client template does not contain the reserved package name')
if (!template.includes('/*__CORE__*/')) throw new Error('Client template is missing the core injection marker')
if (/^\s*(?:import|export)\b/m.test(core.replace(/^export\s+/gm, ''))) {
  throw new Error('Core contains a leftover import/export statement')
}

const inlined = core.replace(/^export\s+/gm, '').trim()
const output = template.replace('/*__CORE__*/', () => inlined)
if (output.includes('/*__CORE__*/') || /\bexport\s+(?:const|function|async function)\b/.test(output)) {
  throw new Error('Built client still contains an unresolved marker or export')
}
await writeFile(resolve(root, 'client.js'), output, 'utf8')
execFileSync(process.execPath, ['--check', resolve(root, 'client.js')], { stdio: 'inherit' })
execFileSync(process.execPath, ['--check', resolve(root, 'index.js')], { stdio: 'inherit' })
console.log(`Built client.js (${Buffer.byteLength(output)} bytes) with core (${Buffer.byteLength(core)} bytes).`)
