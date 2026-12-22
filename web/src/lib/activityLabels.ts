import { deniedActions, humanize } from './labels'

/**
 * What each Activity type means, as the end of a sentence that starts with who did it:
 * "demo@harmonyx.co" + "tested the Tencent connection". Every type the Go code records
 * has an entry; a test fails when one is missing (see __tests__/labels.test.ts).
 */
export const activityTypes: Record<string, string> = {
  'keel.access.grant_active': 'activated an access grant',
  'keel.access.grant_approved': 'approved an access grant',
  'keel.access.grant_expired': 'ended an access grant because it ran out',
  'keel.access.grant_failed': 'could not activate an access grant',
  'keel.access.grant_orphaned': 'found an access grant that Keel has no record of',
  'keel.access.grant_rejected': 'rejected an access grant request',
  'keel.access.grant_requested': 'requested temporary access',
  'keel.access.grant_revoked': 'revoked an access grant',
  'keel.access.role_decided': 'decided on an eligible access role',
  'keel.access.role_requested': 'requested an eligible access role',
  'keel.admission.mode_changed': 'changed the deployment admission mode',
  'keel.admission.proposed': 'proposed a deployment admission change',
  'keel.boundary.applied': 'applied a permission boundary',
  'keel.breakglass.drilled': 'ran a break-glass drill',
  'keel.breakglass.postmortem': 'recorded a break-glass post-mortem',
  'keel.breakglass.registered': 'registered a break-glass account',
  'keel.breakglass.used': 'used a break-glass account',
  'keel.budget.archived': 'archived a budget',
  'keel.budget.created': 'created a budget',
  'keel.budget.mirror_created': 'created the cloud copy of a budget',
  'keel.budget.mirror_deleted': 'deleted the cloud copy of a budget',
  'keel.budget.mirror_drift_corrected': 'corrected a cloud budget that no longer matched',
  'keel.budget.mirror_recreated': 'recreated the cloud copy of a budget',
  'keel.budget.threshold_crossed': 'saw a budget cross an alert threshold',
  'keel.budget.updated': 'updated a budget',
  'keel.ci_identity.changed': 'changed a CI identity',
  'keel.cloud_account.archived': 'archived a cloud account',
  'keel.cloud_account.change_refused': 'was refused a change to a cloud account',
  'keel.cloud_account.client_payer_external_id_rotated': 'rotated the external ID of a client payer account',
  'keel.cloud_account.client_payer_set': 'set up a client payer account',
  'keel.cloud_account.created': 'registered a cloud account',
  'keel.cloud_account.ownership_changed': 'changed who owns a cloud account',
  'keel.cloud_account.released': 'released a cloud account that another organisation had claimed',
  'keel.cloud_account.unarchived': 'restored a cloud account',
  'keel.cloud_accounts.discovered': 'looked for cloud accounts',
  'keel.cloud_connection.created': 'added the Tencent connection',
  'keel.cloud_connection.deleted': 'deleted the Tencent connection',
  'keel.cloud_connection.keys_rotated': 'rotated the Tencent connection keys',
  'keel.cloud_connection.resealed': 're-encrypted the stored Tencent keys',
  'keel.cloud_connection.tested': 'tested the Tencent connection',
  'keel.cloud_connection.updated': 'updated the Tencent connection',
  'keel.cost.bill_currency_unknown': 'found a bill in a currency it does not know',
  'keel.cost.bill_file_skipped': 'skipped a bill file',
  'keel.cost.bill_files_overlap': 'found bill files that cover the same period',
  'keel.cost.bill_sync_changed': 'saw the bill sync status change',
  'keel.cost.loaded': 'loaded cost data',
  'keel.cost.reconciled': 'reconciled cost data',
  'keel.cra.clock_started': 'started a CRA reporting clock',
  'keel.decision.recorded': 'recorded a decision',
  'keel.decision.status_changed': 'changed the status of a decision',
  'keel.deployment.failed': 'saw a deployment fail',
  'keel.deployment.succeeded': 'saw a deployment succeed',
  'keel.environment.archived': 'archived an environment',
  'keel.environment.created': 'created an environment',
  'keel.environment.promotion_path_changed': 'changed where releases promote from for an environment',
  'keel.environment.waste_cleanup_changed': 'changed the waste cleanup setting of an environment',
  'keel.evidence.exported': 'exported compliance evidence',
  'keel.exception.approved': 'approved an exception',
  'keel.exception.expired': 'let an exception expire',
  'keel.exception.rejected': 'rejected an exception',
  'keel.exception.requested': 'requested an exception',
  'keel.exception.revoked': 'revoked an exception',
  'keel.finding.overdue': 'marked a finding overdue',
  'keel.finding.raised': 'raised a finding',
  'keel.finding.resolved': 'resolved a finding',
  'keel.flow.cancel_requested': 'asked to cancel a run',
  'keel.flow.cancelled': 'cancelled a run',
  'keel.flow.retried': 'retried a run',
  'keel.flow.started': 'started a run',
  'keel.flow.step.compensated': 'rolled back a step of a run',
  'keel.flow.step.failed': 'saw a step of a run fail',
  'keel.flow.step.succeeded': 'finished a step of a run',
  'keel.flow.succeeded': 'finished a run',
  'keel.ghalerts.synced': 'synced GitHub code scanning alerts',
  'keel.github_governance.reconciled': 'brought GitHub settings back in line with policy',
  'keel.identity_provider.created': 'added an identity provider',
  'keel.idp_group_role.created': 'mapped an identity provider group to a role',
  'keel.landing_zone.applied': 'applied the landing zone',
  'keel.leaked_key.handled': 'handled a leaked key',
  'keel.maturity.assessed': 'submitted a maturity assessment',
  'keel.osv.matched': 'checked components against known vulnerabilities',
  'keel.pdpa.breach.closed': 'closed a personal data breach',
  'keel.pdpa.breach.deadline': 'reached the deadline to notify the PDPC of a breach',
  'keel.pdpa.breach.declared': 'declared a personal data breach',
  'keel.pdpa.breach.notified': 'recorded that the PDPC was notified of a breach',
  'keel.pdpa.breach.warning': 'warned that a breach is close to its notification deadline',
  'keel.pdpa.deletion.disabled': 'turned off data deletion',
  'keel.pdpa.deletion.enabled': 'turned on data deletion',
  'keel.pdpa.legal_hold.lifted': 'lifted the legal hold',
  'keel.pdpa.legal_hold.placed': 'placed a legal hold',
  'keel.pdpa.residency.checked': 'checked data residency',
  'keel.pdpa.retention.deleted': 'deleted data past its retention period',
  'keel.pdpa.retention.dry_run': 'ran a retention check without deleting anything',
  'keel.pdpa.retention.held': 'held back retention deletion',
  'keel.pdpa.settings.updated': 'updated the PDPA settings',
  'keel.project.archived': 'archived a project',
  'keel.project.config_repo_changed': 'changed the config repository of a project',
  'keel.project.created': 'created a project',
  'keel.project.updated': 'updated a project',
  'keel.promotion.approved': 'approved a promotion',
  'keel.promotion.closed': 'closed a promotion',
  'keel.promotion.failed': 'saw a promotion fail',
  'keel.promotion.merged': 'merged a promotion pull request',
  'keel.promotion.pr_opened': 'opened a promotion pull request',
  'keel.promotion.requested': 'requested a promotion',
  'keel.recommendation.accepted': 'accepted a savings recommendation',
  'keel.recommendation.applied': 'applied a savings recommendation',
  'keel.recommendation.dismissed': 'dismissed a savings recommendation',
  'keel.recommendation.pr_opened': 'opened a pull request for a savings recommendation',
  'keel.recommendation.raised': 'raised a savings recommendation',
  'keel.recommendation.regression': 'saw a saving fall back',
  'keel.recommendation.reopened': 'reopened a savings recommendation',
  'keel.recommendation.withdrawn': 'withdrew a savings recommendation',
  'keel.registry.namespace_created': 'created a registry namespace',
  'keel.registry.token_issued': 'issued a registry token',
  'keel.release.created': 'recorded a release',
  'keel.release.sbom': 'recorded the software bill of materials of a release',
  'keel.release.verified': 'verified a release',
  'keel.report.generated': 'generated a monthly report',
  'keel.scan.ingested': 'received scan results',
  'keel.service.code_scanning_source_changed': 'changed where a service gets its code scan results',
  'keel.service.created': 'created a service',
  'keel.service.synced': 'synced a service from the catalog',
  'keel.session.sign_in_failed': 'failed to sign in',
  'keel.session.signed_in': 'signed in',
  'keel.session.signed_out': 'signed out',
  'keel.session.revoked': 'signed someone out everywhere',
  'keel.team.created': 'created a team',
  'keel.tenant.created': 'created an organisation',
  'keel.tenant.currency_changed': 'changed the currency of an organisation',
  'keel.tenant.time_zone_changed': 'changed the time zone of an organisation',
  'keel.vex.recorded': 'recorded a vulnerability exploitability statement',
}

/** The group a type belongs to in the filter: its second segment, by name. */
const categories: Record<string, string> = {
  access: 'Access',
  admission: 'Deployment admission',
  boundary: 'Permission boundaries',
  breakglass: 'Break-glass',
  budget: 'Budgets',
  ci_identity: 'CI identity',
  cloud_account: 'Cloud accounts',
  cloud_accounts: 'Cloud accounts',
  cloud_connection: 'Cloud connections',
  cost: 'Costs',
  cra: 'CRA reporting',
  decision: 'Decisions',
  deployment: 'Deployments',
  environment: 'Environments',
  evidence: 'Compliance evidence',
  exception: 'Exceptions',
  finding: 'Findings',
  flow: 'Runs',
  ghalerts: 'GitHub alerts',
  github_governance: 'GitHub settings',
  identity_provider: 'Sign-in',
  idp_group_role: 'Sign-in',
  landing_zone: 'Landing zone',
  leaked_key: 'Leaked keys',
  maturity: 'Maturity',
  osv: 'Vulnerabilities',
  pdpa: 'PDPA',
  project: 'Projects',
  promotion: 'Promotions',
  recommendation: 'Savings',
  registry: 'Registry',
  release: 'Releases',
  report: 'Reports',
  scan: 'Scans',
  service: 'Services',
  session: 'Sign-in',
  team: 'Teams',
  tenant: 'Organisations',
  vex: 'Vulnerabilities',
}
const segment = (type: string) => type.split('.')[1] ?? ''
export const activityCategory = (type: string) => categories[segment(type)] ?? humanize(segment(type) || 'other')

/** `user:a@b.co` is "a@b.co"; `keel:cost-anomaly` is "Keel (cost anomaly)". */
export function actorName(uid: string): string {
  if (!uid) return 'Someone'
  const [kind, ...rest] = uid.split(':')
  const who = rest.join(':')
  if (!who) return uid
  if (kind === 'user') return who
  if (kind === 'keel') return `Keel (${who.replace(/[-_]+/g, ' ')})`
  if (kind === 'github') return `${who} (GitHub)`
  if (kind === 'pipeline') return `CI pipeline (${who})`
  return uid
}

/** A write the policy refused is recorded as `keel.<noun>.<verb>.denied`; the phrase comes from the table of actions, never from the words. */
function denied(type: string): string | undefined {
  const m = /^keel\.(.+)\.denied$/.exec(type)
  if (!m) return undefined
  const action = deniedActions[m[1]]
  return action ? `was not allowed to ${action}` : `was refused permission for “${humanize(m[1].replace(/\./g, ' ')).toLowerCase()}”`
}

export type Described = { sentence: string; phrase: string; category: string }

/** A sentence for an Activity row. An unknown type reads as its words, never as an error. */
export function describeActivity(a: { type: string; actor_uid: string }): Described {
  const known = activityTypes[a.type] ?? denied(a.type)
  const words = a.type.replace(/^keel\./, '').replace(/\./g, ' ')
  const readable = humanize(words)
  const phrase = known ?? `recorded “${readable.charAt(0).toLowerCase() + readable.slice(1)}”`
  return { sentence: `${actorName(a.actor_uid)} ${phrase}`, phrase, category: activityCategory(a.type) }
}
