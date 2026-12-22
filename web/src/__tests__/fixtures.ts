import { findingsEndpoint, operator, promotionsEndpoint, releasesEndpoint, tat } from './support'

export { operator }

// ---- A tenant with something on every page, so every page renders its full markup, not its empty state.

export const finding = (id: string, severity: string, kind: string, over: Record<string, unknown> = {}) => ({
  id, kind, severity, status: 'open', title: `Finding ${id}`, detail: { manual_steps: ['Rotate the key'] }, first_seen_at: '2026-10-01T12:00:00Z', resolution: null, ...over,
})
const findings = [
  finding('f1', 'critical', 'vulnerability', { due_at: '2026-10-10T00:00:00Z', overdue_at: '2026-10-11T00:00:00Z' }),
  finding('f2', 'high', 'landing_zone_drift'),
  finding('f3', 'medium', 'rightsizing'),
  finding('f4', 'low', 'sync_blocked'),
  finding('f5', 'high', 'vulnerability', { status: 'resolved', resolution: 'patched' }),
]
const digest = 'sha256:' + '0c5b7c93'.repeat(8)
const releases = [
  { id: 'r1', service_id: 's1', version: '1.2.0', images: [{ name: 'registry.example/crm-api', digest }], created_at: '2026-10-03T00:00:00Z' },
  { id: 'r0', service_id: 's1', version: '1.1.0', images: [{ name: 'registry.example/crm-api', digest }], created_at: '2026-10-01T00:00:00Z' },
]
const decision = { allow: true, reasons: [], needs_approval: false, policy: 'keel-promotion@1' }
const promotions = [
  { id: 'pr1', release_id: 'r1', environment_id: 'e1', state: 'pending_approval', decision: { ...decision, needs_approval: true }, pr_url: null, error: null, requested_by: 'user:eng@harmonyx.co', requested_at: '2026-10-04T00:00:00Z', service_id: 's1', version: '1.2.0' },
  { id: 'pr2', release_id: 'r0', environment_id: 'e2', state: 'merged', decision, pr_url: 'https://git.example/pr/2', error: null, requested_by: 'user:eng@harmonyx.co', requested_at: '2026-10-02T00:00:00Z', service_id: 's1', version: '1.1.0' },
]
const status = {
  period: 'month', start: '2026-10-01T00:00:00Z', as_of: '2026-10-02T00:00:00Z', currency: 'THB', cost_basis: 'effective', budget: '30000.00', budget_to_date: '2000.00', actual: '2600.00',
  forecast: '39000.00', forecast_p10: '35000.00', forecast_p90: '43000.00', forecast_method: 'seasonal_trend', history_days: 90, backtest_mape: 0.031, variance: '600.00', final: false,
  providers: [{ provider: 'tencent', final: false }], missing_fx: false,
  series: Array.from({ length: 30 }, (_, i) => ({ start: `2026-10-${String(i + 1).padStart(2, '0')}T00:00:00Z`, budget: '1000.00', actual: i < 2 ? '1300.00' : '' })),
}
const dora = { scope: 'tenant', deployments: 12, deployments_per_day: 0.4, lead_time_hours: 20, change_fail_rate: 0.08, recovery_hours: 3, rework_rate: 0.1, failed: 1, rework: 1 }
const levels = ['Ad hoc', 'Repeatable', 'Defined']
const indicators = { services: 1, template_adoption: 1, environments: 2, self_service_environments: 1, dora, suggested_levels: { a1: 1 } }
const grant = { id: 'g1', role_id: 'ro1', requester: 'user:eng@harmonyx.co', reason: 'incident 4711', hours: 2, state: 'requested', decision: { allow: true, reasons: [], approvals: ['team_lead'], policy: 'keel-access@1' }, approvals: [], error: null, expires_at: null }
const connection = {
  id: 'c1', provider: 'tencent', name: 'Tencent payer', payer_uin: '200045645249', default_region: 'ap-bangkok', org_region: 'ap-guangzhou', member_role: 'OrganizationAccessControlRole', mode: 'read_only',
  secret_id: 'AKID****abcd', created_at: '2026-09-01T00:00:00Z', created_by: 'user:admin@harmonyx.co', updated_at: '2026-09-02T00:00:00Z', rotated_at: null,
  last_test: { at: '2026-10-01T00:00:00Z', ok: true, caller_uin: '200045645249', detail: 'ok' },
}

export { connection }

/** The API's answers for one tenant, by path under /v1/tenants/:id/, as for a person who may see everything. */
export const tenantApi: Record<string, (u: URL) => unknown> = {
    '': () => ({ id: tat, slug: 'tat', name: 'TAT', is_home: false }),
    projects: () => ({ items: [{ id: 'p1', tenant_id: tat, team_id: 't1', slug: 'crm', name: 'CRM' }] }),
    'projects/p1/environments': () => ({ items: [{ id: 'e1', project_id: 'p1', name: 'prod', waste_cleanup: false }, { id: 'e2', project_id: 'p1', name: 'dev', waste_cleanup: true }] }),
    'cloud-accounts': () => ({ items: [{ id: 'a1', environment_id: 'e1', provider: 'tencent', external_id: '200048351622', name: 'crm-prod', ownership: 'platform', read_only_role: null }, { id: 'a2', environment_id: 'e2', provider: 'tencent', external_id: '200048351623', name: 'crm-dev', ownership: 'client', read_only_role: { role_arn: 'qcs::cam::uin/1:roleName/ro' } }] }),
    'cloud-accounts/role-health': () => ({ items: [{ cloud_account_id: 'a2', client_payer: false, last_assume_at: '2026-10-01T00:00:00Z', last_ingest_at: null, findings: [{ id: 'f4', kind: 'sync_blocked', severity: 'low', title: 'Blocked' }] }] }),
    'discovered-accounts': () => ({ items: [{ provider: 'tencent', external_id: '200048351699', name: 'crm-test', parent: 'Dev', first_seen_at: '2026-10-01T00:00:00Z', last_seen_at: '2026-10-02T00:00:00Z', registered: false, suggestion: { project_slug: 'crm', environment: 'test' } }] }),
    teams: () => ({ items: [{ id: 't1', slug: 'crm', name: 'CRM' }] }),
    budgets: () => ({ items: [{ id: 'b1', project_id: 'p1', environment_id: 'e1', provider: null, name: 'crm-prod 2026', year: 2026, amount: '365000', currency: 'THB', cost_basis: 'effective', thresholds: [{ pct: 80, basis: 'actual' }] }] }),
    'budgets/b1/status': () => status,
    'costs/breakdown': () => ({ items: [{ key: 'cvm', service: 'Cloud Virtual Machine', billed: '1200.00', effective: '1100.00', currency: 'THB' }, { key: 'cos', service: 'Object Storage', billed: '300.00', effective: '300.00', currency: 'THB' }] }),
    'costs/series': () => ({
      currency: 'THB',
      periods: ['2026-10-01', '2026-10-02'],
      items: [{ key: '200000000000', name: 'a-very-long-account-name-that-has-nowhere-to-break-at-all-0123456789', values: ['100.00', '50.00'], total: '150.00' }, { key: '', name: 'Other', other: true, values: ['1.00', '2.00'], total: '3.00' }],
      totals: ['101.00', '52.00'],
      total: '153.00',
    }),
    'costs/daily': () => ({ items: [{ day: '2026-10-01', project_slug: 'crm', environment_name: 'prod', provider: 'tencent', currency: 'THB', billed: '100.00', effective: '90.00' }] }),
    findings: findingsEndpoint(findings),
    recommendations: () => ({ items: [] }),
    savings: () => ({ currency: 'THB', open: '9850.00', accepted: '0', applied: '1200.00', realised: '800.00', regressions: 0, unconverted: [], items: [{ id: 'sv1', resource_id: 'ins-1', action: 'downsize', project_id: 'p1', recommended: '1200.00', realised: '800.00', currency: 'THB', converted_from: null, method: 'measured', regression: null, applied_at: '2026-09-20T00:00:00Z' }] }),
    flows: () => ({ items: [{ id: 'fl1', kind: 'create_service', subject: 'crm-api', state: 'failed', error: 'template missing', created_by: 'user:eng@harmonyx.co', created_at: '2026-10-01T00:00:00Z', steps: [{ seq: 1, name: 'create repo', state: 'done', attempts: 1, error: null }] }] }),
    services: () => ({ items: [{ id: 's1', project_id: 'p1', slug: 'crm-api', name: 'CRM API', repository: 'git.example/crm-api', template: 'go-service' }] }),
    templates: () => ({ items: [{ name: 'go-service', repo: 'git.example/tpl', ref: 'main', description: 'A Go service' }] }),
    releases: releasesEndpoint(releases),
    promotions: promotionsEndpoint(promotions),
    exceptions: () => ({ items: [{ id: 'x1', fingerprint: 'vuln:CVE-2026-1:', finding_ids: ['f1'], reason: 'patch next sprint', state: 'requested', requested_by: 'user:eng@harmonyx.co', decided_by: null, expires_at: '2026-11-01T00:00:00Z' }] }),
    vex: () => ({ items: [{ id: 'v1', vulnerability: 'CVE-2026-1', service_id: 's1', status: 'not_affected', justification: 'code_not_reachable', impact_statement: null, action_statement: null, author: 'user:eng@harmonyx.co', created_at: '2026-10-01T00:00:00Z' }] }),
    'releases/r1/attestations': () => ({ items: [{ id: 'at1', image_digest: digest, passed: false, checks: [{ name: 'sbom', pass: true, detail: 'ok' }, { name: 'signature', pass: false, detail: 'missing' }], created_at: '2026-10-03T00:00:00Z' }] }),
    'releases/r0/attestations': () => ({ items: [] }),
    controls: () => ({
      version: '1', services: 1,
      frameworks: [{ id: 'iso27001', name: 'ISO/IEC 27001:2022', controls: 2, mapped: 2, covered: 1, gaps: 1 }],
      controls: [
        { id: 'A.5.1', framework: 'iso27001', title: 'Policies for information security', covered_by: ['keel-access@1'], coverage: [{ name: 'keel-access@1', point: 'cloud', covered_services: 5 }], gap: false, open_findings: { count: 1, items: [{ id: 'f1', title: 'Finding f1', severity: 'critical' }] } },
        { id: 'A.6.1', framework: 'iso27001', title: 'Screening', covered_by: [], gap_reason: 'Outside Keel', coverage: [], gap: true, open_findings: { count: 0, items: [] } },
      ],
    }),
    pdpa: () => ({ settings: { data_regions: ['ap-bangkok'], deletion_enabled: false, legal_hold: '' }, breaches: [], last_retention_run: null }),
    'access/templates': () => ({ items: [{ name: 'operator', description: 'Run the service', write: true, max_hours: 4 }] }),
    'access/roles': () => ({ items: [{ id: 'ro1', environment_id: 'e1', team_id: 't1', template: 'operator', state: 'active', requested_by: 'u' }] }),
    'access/grants': () => ({ items: [grant, { ...grant, id: 'g2', state: 'active', expires_at: '2026-10-07T12:00:00Z' }] }),
    dora: () => ({ from: '2026-07-01', to: '2026-10-01', tenant: dora, services: [{ ...dora, scope: 'CRM API' }] }),
    scorecards: () => ({ version: '1', services: [{ service_id: 's1', service: 'CRM API', team_id: 't1', score: 80, checks: [{ name: 'Has CI', control: 'A.8.25', pass: true }, { name: 'Signed', control: 'A.8.24', pass: false, why: 'unsigned' }], previous_score: 70 }], teams: [{ team_id: 't1', team: 'CRM', services: 1, score: 80 }], score: 80 }),
    decisions: () => ({ items: [{ service_id: 's1', service: 'CRM API', path: 'docs/adr/1.md', number: 1, title: 'Use Postgres', status: 'accepted', date: '2026-09-01', superseded_by: '', url: 'https://git.example/adr/1' }] }),
    reports: () => [{ period: '2026-09', generated_at: '2026-10-01T00:00:00Z', final: true }],
    maturity: () => ({ questionnaire: { version: '1', levels, aspects: [{ id: 'a1', title: 'Delivery', question: 'How do you ship?', measured: 'DORA', levels }] }, quarter: '2026-Q4', indicators, assessments: [{ quarter: '2026-Q3', version: '1', answers: { a1: { level: 2 } }, indicators, submitted_by: 'user:admin@harmonyx.co', submitted_at: '2026-07-01T00:00:00Z' }] }),
    activities: () => ({ items: [{ id: 'ac1', seq: 2, occurred_at: '2026-10-07T03:00:00Z', type: 'keel.project.created', actor_uid: 'user:admin@harmonyx.co', operation: 'CreateProject', event: { data: { status_id: 1, why: { reason: 'onboarding' } } } }, { id: 'ac2', seq: 1, occurred_at: '2026-10-06T03:00:00Z', type: 'keel.session.signed_in', actor_uid: 'user:admin@harmonyx.co', operation: 'SignIn', event: { data: { status_id: 2, status_detail: 'keel-authz@1: deny' } } }] }),
    'bill-sync': () => ({ items: [{ provider: 'tencent', billing_account_id: '200045645249', source: 'api', checked_at: '2026-10-01T00:00:00Z', state: 'ok', since: '2026-09-30T00:00:00Z', months: [{ month: '2026-09', state: 'ok', lines: 120, since: '2026-09-30T00:00:00Z', checked_at: '2026-10-01T00:00:00Z' }] }] }),
};
