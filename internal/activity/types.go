package activity

import (
	"database/sql/driver"
	"errors"
	"strings"
)

// Type is an Activity type. Its field is unexported, so the values below, and
// Denied, are the only types Go code can record: a type that is not listed does
// not compile, and the portal's labels, the golden file behind them and the
// tests all read this one list (#265, as findings.Kind does for Findings).
type Type struct{ name string }

func (t Type) String() string { return t.name }

// Value stores a Type as its name. The zero Type is not a type.
func (t Type) Value() (driver.Value, error) {
	if t.name == "" {
		return nil, errors.New("activity: zero Type")
	}
	return t.name, nil
}

func (t Type) MarshalText() ([]byte, error) { return []byte(t.name), nil }

// IsZero reports whether t is the zero Type, which Validate refuses.
func (t Type) IsZero() bool { return t.name == "" }

// Types is every Activity type Keel records by name, in declaration order.
var Types []Type

// Named is the registered Type with this name. A name Keel builds from a value
// that takes a fixed set of values, such as "keel.pdpa.breach." + state, goes
// through here, so a value nobody registered is an error, not a new type.
func Named(name string) (Type, bool) {
	for _, t := range Types {
		if t.name == name {
			return t, true
		}
	}
	return Type{}, false
}

// Lookup is Named for a name built from a value that takes a fixed set of values.
// A value nobody registered gives the zero Type, which Record refuses as a missing
// type, so a new value fails loudly instead of recording an unlabelled type.
func Lookup(name string) Type {
	t, _ := Named(name)
	return t
}

// Patterns are the Activity types built from a variable with no fixed set of
// values that the portal labels by their shape.
var Patterns = []string{"keel.*.denied"}

// Denied is the type of a write the policy refused: "keel.<action>.denied", for
// action "project.create" and the like. It is the one type built from an open
// set, the policy's actions, so it has no list entry.
func Denied(action string) Type {
	return Type{"keel." + strings.TrimPrefix(action, "keel.") + ".denied"}
}

// GitHubEvent is the type of a GitHub organisation webhook event: "github.<event>", or
// "github.<event>.<action>" when the event has one. GitHub chooses the names, so
// this family, like Denied, is open.
func GitHubEvent(event, action string) Type {
	if action == "" {
		return Type{"github." + event}
	}
	return Type{"github." + event + "." + action}
}

// ForTest is a Type of any name, for tests of the Activity machinery itself, which
// record events that are not Keel's ("test.event"). Production code must not call
// it: TestForTestIsOnlyCalledFromTests fails if a non-test file does.
func ForTest(name string) Type { return Type{name} }

func typ(name string) Type {
	t := Type{name}
	Types = append(Types, t)
	return t
}

var (
	AccessGrantActive                        = typ("keel.access.grant_active")
	AccessGrantApproved                      = typ("keel.access.grant_approved")
	AccessGrantExpired                       = typ("keel.access.grant_expired")
	AccessGrantFailed                        = typ("keel.access.grant_failed")
	AccessGrantOrphaned                      = typ("keel.access.grant_orphaned")
	AccessGrantRejected                      = typ("keel.access.grant_rejected")
	AccessGrantRequested                     = typ("keel.access.grant_requested")
	AccessGrantRevoked                       = typ("keel.access.grant_revoked")
	AccessRoleDecided                        = typ("keel.access.role_decided")
	AccessRoleRequested                      = typ("keel.access.role_requested")
	AdmissionModeChanged                     = typ("keel.admission.mode_changed")
	AdmissionProposed                        = typ("keel.admission.proposed")
	BoundaryApplied                          = typ("keel.boundary.applied")
	BreakglassDrilled                        = typ("keel.breakglass.drilled")
	BreakglassPostmortem                     = typ("keel.breakglass.postmortem")
	BreakglassRegistered                     = typ("keel.breakglass.registered")
	BreakglassUsed                           = typ("keel.breakglass.used")
	BudgetArchived                           = typ("keel.budget.archived")
	BudgetCreated                            = typ("keel.budget.created")
	BudgetMirrorCreated                      = typ("keel.budget.mirror_created")
	BudgetMirrorDeleted                      = typ("keel.budget.mirror_deleted")
	BudgetMirrorDriftCorrected               = typ("keel.budget.mirror_drift_corrected")
	BudgetMirrorRecreated                    = typ("keel.budget.mirror_recreated")
	BudgetThresholdCrossed                   = typ("keel.budget.threshold_crossed")
	BudgetUpdated                            = typ("keel.budget.updated")
	CIIdentityChanged                        = typ("keel.ci_identity.changed")
	CloudAccountArchived                     = typ("keel.cloud_account.archived")
	CloudAccountChangeRefused                = typ("keel.cloud_account.change_refused")
	CloudAccountClientPayerExternalIDRotated = typ("keel.cloud_account.client_payer_external_id_rotated")
	CloudAccountClientPayerSet               = typ("keel.cloud_account.client_payer_set")
	CloudAccountCreated                      = typ("keel.cloud_account.created")
	CloudAccountOwnershipChanged             = typ("keel.cloud_account.ownership_changed")
	CloudAccountReleased                     = typ("keel.cloud_account.released")
	CloudAccountUnarchived                   = typ("keel.cloud_account.unarchived")
	CloudAccountsDiscovered                  = typ("keel.cloud_accounts.discovered")
	CloudConnectionCreated                   = typ("keel.cloud_connection.created")
	CloudConnectionDeleted                   = typ("keel.cloud_connection.deleted")
	CloudConnectionKeysRotated               = typ("keel.cloud_connection.keys_rotated")
	CloudConnectionResealed                  = typ("keel.cloud_connection.resealed")
	CloudConnectionTested                    = typ("keel.cloud_connection.tested")
	CloudConnectionUpdated                   = typ("keel.cloud_connection.updated")
	CostBillCurrencyUnknown                  = typ("keel.cost.bill_currency_unknown")
	CostBillFileSkipped                      = typ("keel.cost.bill_file_skipped")
	CostBillFilesOverlap                     = typ("keel.cost.bill_files_overlap")
	CostBillSyncChanged                      = typ("keel.cost.bill_sync_changed")
	CostLoaded                               = typ("keel.cost.loaded")
	CostReconciled                           = typ("keel.cost.reconciled")
	CRAClockStarted                          = typ("keel.cra.clock_started")
	DecisionRecorded                         = typ("keel.decision.recorded")
	DecisionStatusChanged                    = typ("keel.decision.status_changed")
	DeploymentFailed                         = typ("keel.deployment.failed")
	DeploymentSucceeded                      = typ("keel.deployment.succeeded")
	EnvironmentArchived                      = typ("keel.environment.archived")
	EnvironmentCreated                       = typ("keel.environment.created")
	EnvironmentPromotionPathChanged          = typ("keel.environment.promotion_path_changed")
	EnvironmentWasteCleanupChanged           = typ("keel.environment.waste_cleanup_changed")
	EvidenceExported                         = typ("keel.evidence.exported")
	ExceptionApproved                        = typ("keel.exception.approved")
	ExceptionExpired                         = typ("keel.exception.expired")
	ExceptionRejected                        = typ("keel.exception.rejected")
	ExceptionRequested                       = typ("keel.exception.requested")
	ExceptionRevoked                         = typ("keel.exception.revoked")
	FindingOverdue                           = typ("keel.finding.overdue")
	FindingRaised                            = typ("keel.finding.raised")
	FindingResolved                          = typ("keel.finding.resolved")
	FlowCancelRequested                      = typ("keel.flow.cancel_requested")
	FlowCancelled                            = typ("keel.flow.cancelled")
	FlowRetried                              = typ("keel.flow.retried")
	FlowStarted                              = typ("keel.flow.started")
	FlowStepCompensated                      = typ("keel.flow.step.compensated")
	FlowStepFailed                           = typ("keel.flow.step.failed")
	FlowStepSucceeded                        = typ("keel.flow.step.succeeded")
	FlowSucceeded                            = typ("keel.flow.succeeded")
	GHAlertsSynced                           = typ("keel.ghalerts.synced")
	GitHubGovernanceReconciled               = typ("keel.github_governance.reconciled")
	IdentityProviderCreated                  = typ("keel.identity_provider.created")
	IDPGroupRoleCreated                      = typ("keel.idp_group_role.created")
	LandingZoneApplied                       = typ("keel.landing_zone.applied")
	LeakedKeyHandled                         = typ("keel.leaked_key.handled")
	MaturityAssessed                         = typ("keel.maturity.assessed")
	OSVMatched                               = typ("keel.osv.matched")
	PDPABreachClosed                         = typ("keel.pdpa.breach.closed")
	PDPABreachDeadline                       = typ("keel.pdpa.breach.deadline")
	PDPABreachDeclared                       = typ("keel.pdpa.breach.declared")
	PDPABreachNotified                       = typ("keel.pdpa.breach.notified")
	PDPABreachWarning                        = typ("keel.pdpa.breach.warning")
	PDPADeletionDisabled                     = typ("keel.pdpa.deletion.disabled")
	PDPADeletionEnabled                      = typ("keel.pdpa.deletion.enabled")
	PDPALegalHoldLifted                      = typ("keel.pdpa.legal_hold.lifted")
	PDPALegalHoldPlaced                      = typ("keel.pdpa.legal_hold.placed")
	PDPAResidencyChecked                     = typ("keel.pdpa.residency.checked")
	PDPARetentionDeleted                     = typ("keel.pdpa.retention.deleted")
	PDPARetentionDryRun                      = typ("keel.pdpa.retention.dry_run")
	PDPARetentionHeld                        = typ("keel.pdpa.retention.held")
	PDPASettingsUpdated                      = typ("keel.pdpa.settings.updated")
	ProjectArchived                          = typ("keel.project.archived")
	ProjectConfigRepoChanged                 = typ("keel.project.config_repo_changed")
	ProjectCreated                           = typ("keel.project.created")
	ProjectUpdated                           = typ("keel.project.updated")
	PromotionApproved                        = typ("keel.promotion.approved")
	PromotionClosed                          = typ("keel.promotion.closed")
	PromotionFailed                          = typ("keel.promotion.failed")
	PromotionMerged                          = typ("keel.promotion.merged")
	PromotionPROpened                        = typ("keel.promotion.pr_opened")
	PromotionRequested                       = typ("keel.promotion.requested")
	RecommendationAccepted                   = typ("keel.recommendation.accepted")
	RecommendationApplied                    = typ("keel.recommendation.applied")
	RecommendationDismissed                  = typ("keel.recommendation.dismissed")
	RecommendationPROpened                   = typ("keel.recommendation.pr_opened")
	RecommendationRaised                     = typ("keel.recommendation.raised")
	RecommendationRegression                 = typ("keel.recommendation.regression")
	RecommendationReopened                   = typ("keel.recommendation.reopened")
	RecommendationWithdrawn                  = typ("keel.recommendation.withdrawn")
	RegistryNamespaceCreated                 = typ("keel.registry.namespace_created")
	RegistryTokenIssued                      = typ("keel.registry.token_issued")
	ReleaseCreated                           = typ("keel.release.created")
	ReleaseSBOM                              = typ("keel.release.sbom")
	ReleaseVerified                          = typ("keel.release.verified")
	ReportGenerated                          = typ("keel.report.generated")
	ScanIngested                             = typ("keel.scan.ingested")
	ServiceCodeScanningSourceChanged         = typ("keel.service.code_scanning_source_changed")
	ServiceCreated                           = typ("keel.service.created")
	ServiceSynced                            = typ("keel.service.synced")
	SessionSignInFailed                      = typ("keel.session.sign_in_failed")
	SessionSignedIn                          = typ("keel.session.signed_in")
	SessionSignedOut                         = typ("keel.session.signed_out")
	SessionsRevoked                          = typ("keel.session.revoked")
	TeamCreated                              = typ("keel.team.created")
	TenantCreated                            = typ("keel.tenant.created")
	TenantCurrencyChanged                    = typ("keel.tenant.currency_changed")
	TenantTimeZoneChanged                    = typ("keel.tenant.time_zone_changed")
	VEXRecorded                              = typ("keel.vex.recorded")
)
