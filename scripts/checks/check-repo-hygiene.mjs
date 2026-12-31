import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '../..')
const stagedOnly = process.argv.includes('--staged')

const maxNonImageFileBytes = 2 * 1024 * 1024
const maxMediaFileBytes = 2 * 1024 * 1024
const allowedEnvFiles = /(?:^|\/)\.env\.(?:example|sample|template)$/
const mediaExtensions = /\.(?:png|jpe?g|webp|gif|ico|woff2?|ttf|eot|svg)$/i

const forbiddenPathRules = [
  {
    label: 'local runtime data directory',
    test: file => /^(?:data(?:\.migrating-[^/]*)?|extensions|\.loomstudio-dev|\.artifacts|Playground|drafts)\//.test(file)
      || /(?:^|\/)(?:\.loomstudio-dev|\.artifacts)\//.test(file),
  },
  {
    label: 'local environment config file',
    test: file => /(?:^|\/)\.env(?:\..+)?$/.test(file) && !allowedEnvFiles.test(file),
  },
  {
    label: 'database or credential file',
    test: file => /\.(?:db|db-wal|db-shm|sqlite|sqlite3|sqlite-wal|sqlite-shm|pem|key|p12|pfx|keystore)$/i.test(file),
  },
  {
    label: 'OS metadata file',
    test: file => /(?:^|\/)\.DS_Store$/.test(file),
  },
]

const secretPatterns = [
  { label: 'private key block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { label: 'OpenAI API key', regex: /\bsk-(?:proj|svcacct)-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Anthropic API key', regex: /\bsk-ant-api\d{2}-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'GitHub token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/ },
  { label: 'GitHub fine-grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
]

const files = listTargetFiles(stagedOnly)
const failures = []

for (const file of files) {
  for (const rule of forbiddenPathRules) {
    if (rule.test(file)) failures.push(`${file}: forbidden ${rule.label}`)
  }
  const content = readTargetBytes(file, stagedOnly)
  if (!content) continue
  if (mediaExtensions.test(file)) {
    if (content.byteLength > maxMediaFileBytes) {
      failures.push(`${file}: media file exceeds ${Math.round(maxMediaFileBytes / (1024 * 1024))}MB (${(content.byteLength / (1024 * 1024)).toFixed(2)}MB)`)
    }
    continue
  }
  if (content.byteLength > maxNonImageFileBytes) {
    failures.push(`${file}: non-media file exceeds ${Math.round(maxNonImageFileBytes / (1024 * 1024))}MB (${(content.byteLength / (1024 * 1024)).toFixed(2)}MB)`)
    continue
  }
  if (content.includes(0)) continue
  const text = content.toString('utf8')
  for (const pattern of secretPatterns) {
    if (pattern.regex.test(text)) failures.push(`${file}: potential ${pattern.label} detected`)
  }
}

if (failures.length > 0) {
  console.error('Repository hygiene check failed:')
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}

console.log(`Repository hygiene check passed (${files.length} ${stagedOnly ? 'staged' : 'tracked'} files)`)

function listTargetFiles(staged) {
  const args = staged
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
    : ['ls-files', '-z']
  const out = execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' })
  return out.split('\0').filter(Boolean)
}

function readTargetBytes(file, staged) {
  if (staged) {
    return execFileSync('git', ['show', `:${file}`], { cwd: repositoryRoot, maxBuffer: 32 * 1024 * 1024 })
  }
  const fullPath = resolve(repositoryRoot, file)
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) return null
  return readFileSync(fullPath)
}
