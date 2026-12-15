/**
 * The one place that turns Keel's internal names into words a person reads.
 * Every Finding kind and policy the Go code emits has an entry here, and a test
 * fails when one is missing (see __tests__/labels.test.ts). A name with no entry
 * still reads as words, so a new one never shows up as a raw identifier.
 */
import { number } from './fmt'

/** "landing_zone_drift" -> "Landing zone drift". Replaces every separator, not just the first. */
export function humanize(raw: string): string {
  // A record from the API may lack the field; that reads as nothing, never as a crash.
  const words = (raw ?? '').replace(/[_.\-\s]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const providerNames: Record<string, string> = { tencent: 'Tencent', aws: 'AWS', azure: 'Azure', gcp: 'Google Cloud', alibaba: 'Alibaba Cloud' }
export const providerName = (p: string) => providerNames[p] ?? humanize(p)

const findingKinds: Record<string, string> = {
  access_grant_orphaned: 'Orphaned access grant',
  bill_delivery_missing: 'Cloud bill not delivered',
  bill_sync_blocked: 'Bill sync blocked',
  breakglass: 'Break-glass access',
  ci_identity: 'CI identity',
  client_role_unusable: 'Client role unusable',
  cloud_budget: 'Cloud budget',
  cloud_security: 'Cloud security',
  code_scan: 'Code scan',
  cost_anomaly: 'Cost anomaly',
  cra_report: 'CRA reporting',
  github_governance: 'GitHub governance',
  iac: 'Infrastructure as code',
  keel_identity_unusable: 'Keel identity unusable',
  landing_zone_drift: 'Landing zone drift',
  leaked_key: 'Leaked key',
  maturity_assessment_due: 'Maturity assessment due',
  pdpa_breach: 'Personal data breach',
  pdpa_residency: 'Data residency',
  permission_boundary: 'Permission boundary',
  rightsizing: 'Rightsizing',
  sast: 'Code security (SAST)',
  secret: 'Exposed secret',
  standing_access: 'Standing access',
  unowned_findings: 'Findings with no owner',
  vulnerability: 'Vulnerability',
  workflow: 'CI workflow',
}
export const findingKind = (kind: string) => findingKinds[kind] ?? humanize(kind)

/** Short names for the policies Keel evaluates. The id stays available as a tooltip. */
const policies: Record<string, string> = {
  'keel-access@1': 'Access approvals',
  'keel-activity@1': 'Activity log',
  'keel-admission@1': 'Deployment admission',
  'keel-authz@1': 'Who may do what',
  'keel-baseline@1': 'Cloud baseline',
  'keel-ci-identity@1': 'Keyless CI',
  'keel-findings@1': 'Finding ownership and deadlines',
  'keel-github@1': 'GitHub settings',
  'keel-pdpa-breach@1': 'Personal data breaches',
  'keel-pdpa-residency@1': 'Data residency',
  'keel-pdpa-retention@1': 'Data retention',
  'keel-promotion@1': 'Promotion to an environment',
  'keel-release@1': 'Release provenance',
  'keel-sbom@1': 'Software bill of materials',
  'keel-scans@1': 'Security scans',
  'keel-vex@1': 'Vulnerability exploitability statements',
}
const policyId = /keel-[a-z0-9-]+@\d+/g
export const policyName = (id: string) => policies[id] ?? humanize(id.replace(/^keel-/, '').replace(/@\d+$/, ''))

/** Free text from the server with any policy id in it swapped for the policy's name. */
export const plainText = (text: string) => text.replace(policyId, policyName)

/** Where in the pipeline a policy is enforced. */
const points: Record<string, string> = {
  api: 'in the Keel API',
  pr: 'on pull requests',
  pipeline: 'in the build pipeline',
  promotion: 'when promoting a release',
  admission: 'when deploying to a cluster',
  cloud: 'in the cloud account',
  platform: 'in Keel itself',
}
export const enforcementPoint = (p: string) => points[p] ?? humanize(p).toLowerCase()

export type Tone = { text: string; cls: string; icon: string }

const severities: Record<string, Tone> = {
  critical: { text: 'Critical', cls: 'critical', icon: '✕' },
  high: { text: 'High', cls: 'serious', icon: '!' },
  medium: { text: 'Medium', cls: 'warning', icon: '!' },
  low: { text: 'Low', cls: 'good', icon: 'i' },
}
export const severity = (s: string): Tone => severities[s] ?? { text: humanize(s), cls: 'warning', icon: '?' }

const good = { cls: 'good', icon: '✓' }
const wait = { cls: 'warning', icon: '…' }
const ask = { cls: 'warning', icon: '!' }
const bad = { cls: 'critical', icon: '✕' }
const stop = { cls: 'serious', icon: '–' }
/** Run, promotion, access, exception, VEX and finding states: one label and tone per state name. */
const states: Record<string, { text?: string; cls: string; icon: string }> = {
  succeeded: good,
  deployed: { text: 'Deployed', ...good },
  active: good,
  approved: good,
  applied: good,
  resolved: good,
  ok: good,
  fixed: good,
  not_affected: good,
  running: wait,
  cancelling: { ...stop, icon: '…' },
  pr_open: { text: 'Pull request open', ...wait },
  merged: { text: 'Pull request merged', ...wait },
  pending: wait,
  pending_approval: { text: 'Waiting for approval', ...ask },
  requested: ask,
  declared: ask,
  warning: ask,
  under_investigation: ask,
  open: ask,
  empty: wait,
  affected: bad,
  failed: bad,
  denied: bad,
  rejected: bad,
  blocked: bad,
  deadline: { text: 'Deadline passed', ...bad },
  orphaned: bad,
  closed: stop,
  cancelled: stop,
  revoked: stop,
  expired: stop,
  retired: stop,
  dismissed: stop,
  superseded: stop,
  accepted: good,
  notified: good,
  compensated: { text: 'Rolled back', ...stop },
}
export function stateLabel(s: string): Tone {
  const l = states[s]
  return l ? { text: l.text ?? humanize(s), cls: l.cls, icon: l.icon } : { text: humanize(s), cls: 'warning', icon: '?' }
}

const costBases: Record<string, string> = { effective: 'Effective cost', billed: 'Billed cost' }
export const costBasis = (b: string) => costBases[b] ?? humanize(b)

/** Run kinds: `vend_environment_<provider>` and `create_service`. */
export function flowKind(kind: string): string {
  const vend = /^vend_environment_(.+)$/.exec(kind)
  if (vend) return `Create ${providerName(vend[1])} account`
  return { create_service: 'Create service' }[kind] ?? humanize(kind)
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * What a run is about, as a name. A subject is `environment/<id>/<provider>` or
 * `service/<org>/<slug>`; `names` maps an id to its name. An id it cannot name is dropped, never shown.
 */
export function subjectName(subject: string, names: ReadonlyMap<string, string>): string {
  const [kind, a, b] = subject.split('/')
  if (kind === 'environment') return `${names.get(a) ?? 'an environment'}${b ? ` (${providerName(b)})` : ''}`
  if (kind === 'service') return b ?? names.get(a) ?? 'a service'
  return subject
    .split('/')
    .filter((s) => !uuid.test(s))
    .map(humanize)
    .join(' ')
}

/** An Exception's fingerprint as words: `vuln:CVE-2026-1:crm-api` is "CVE-2026-1 in crm-api". */
export function fingerprintName(fp: string): string {
  const [kind, ...rest] = fp.split(':')
  if (kind === 'vuln') return rest[1] ? `${rest[0]} in ${rest[1]}` : `${rest[0]} in every service`
  if (kind === 'scan') return `${rest[1] ?? 'a rule'} found by ${rest[0]}${rest[2] ? ` in ${rest[2]}` : ''}`
  return fp
}

/** What a Finding kind or policy may be looked up by; the tests read these to prove none is missing. */
export const labelled = { findingKinds, policies }

const roles: Record<string, string> = {
  platform_admin: 'Platform admin',
  team_lead: 'Team lead',
  security_lead: 'Security lead',
  tenant_approver: 'Approver',
  finops_lead: 'FinOps lead',
  tenant_viewer: 'Viewer',
}
export const roleName = (r: string) => roles[r] ?? humanize(r)

/** A short plural for a count: `count(5, 'service')` is "5 services". */
export const count = (n: number, noun: string) => `${number(n)} ${noun}${n === 1 ? '' : 's'}`
