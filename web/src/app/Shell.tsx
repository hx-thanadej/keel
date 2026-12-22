import { useEffect, useRef, useState } from 'react'
import { api, visibleTenantIds, type Principal, type Tenant } from '../lib/api'
import { TenantView } from '../features/projects/TenantView'
import { actorName } from '../lib/activityLabels'
import { ActivityFeed } from '../features/activity/ActivityFeed'
import { BudgetsView } from '../features/budgets/BudgetsView'
import { CostsView } from '../features/costs/CostsView'
import { FindingsView } from '../features/findings/FindingsView'
import { SavingsView } from '../features/savings/SavingsView'
import { DeliveryView } from '../features/delivery/DeliveryView'
import { SecurityView } from '../features/security/SecurityView'
import { AccessView } from '../features/access/AccessView'
import { InsightsView } from '../features/insights/InsightsView'
import { ComplianceView } from '../features/compliance/ComplianceView'
import { ConnectionsView } from '../features/connections/ConnectionsView'

import { setTheme, storedTheme, themes, type Theme } from '../lib/theme'
import { GettingStarted } from './GettingStarted'
import { Icon } from './Icon'
import { Jump } from './Jump'
import { storedRail, storeRail } from './rail'
import { groups, parseRoute, routeHref, tabLabel, useHash, type Tab } from '../lib/nav'

export function Shell({ me, onSignedOut }: { me: Principal; onSignedOut: () => void }) {
  const [tenants, setTenants] = useState<Tenant[]>([])
  const [menuOpen, setMenuOpen] = useState(false)
  const [theme, setThemeState] = useState<Theme>(storedTheme)
  const [rail, setRail] = useState(storedRail)
  const menuButton = useRef<HTMLButtonElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const route = parseRoute(useHash())

  useEffect(() => {
    // A binding the policy rejects (e.g. outside a Tenant Member's own Tenant) simply fails to load.
    Promise.allSettled(visibleTenantIds(me).map((id) => api.tenant(id))).then((rs) => {
      const ok = rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      ok.sort((a, b) => Number(b.is_home) - Number(a.is_home) || a.name.localeCompare(b.name))
      setTenants(ok)
    })
  }, [me])

  const signOut = async () => {
    await api.logout()
    onSignedOut()
  }
  // The address names the tenant by slug; a tenant it names that this person cannot see falls back to the first one.
  const current = tenants.find((t) => t.slug === route.tenant || t.id === route.tenant) ?? tenants[0]
  // Cloud connections are platform data in the home Tenant, managed by its platform admins (ADR-0022).
  const isAdmin = (tenantId: string) => me.bindings.some((b) => b.tenant_id === tenantId && b.role === 'platform_admin')
  const showConnections = !!current?.is_home && isAdmin(current.id)
  const visible = (t: Tab) => t !== 'connections' || showConnections
  const active: Tab = route.tab && visible(route.tab) ? route.tab : 'budgets'
  const focusFinding = active === 'findings' ? route.finding : undefined
  const href = (tab: Tab, finding?: string) => routeHref({ tenant: current?.slug ?? '', tab, finding })
  const openFinding = (id: string) => {
    window.location.hash = href('findings', id)
  }
  const closeMenu = (refocus: boolean) => {
    setMenuOpen(false)
    if (refocus) menuButton.current?.focus()
  }

  const destinations = [
    ...groups.flatMap((g) => g.pages.filter(([id]) => visible(id)).map(([id, name]) => ({ label: name, hint: g.name, href: href(id) }))),
    ...tenants.map((t) => ({ label: t.name, hint: 'Organisation', href: routeHref({ tenant: t.slug, tab: active }) })),
  ]

  return (
    <div className={`shell${rail ? ' rail' : ''}`} onKeyDown={(e) => e.key === 'Escape' && menuOpen && closeMenu(true)}>
      <button type="button" className="skip" onClick={() => mainRef.current?.focus()}>
        Skip to page content
      </button>
      <header>
        <strong className="brand">
          <span className="brand-mark">
            <Icon name="brand" />
          </span>
          Keel
        </strong>
        {current && <Jump destinations={destinations} />}
        <span className="who" title={me.subject}>
          {actorName(me.subject)}
          {me.mfa ? ' · MFA' : ''}
        </span>
        <label className="theme">
          <span className="muted">Theme</span>
          <select
            value={theme}
            onChange={(e) => {
              const next = e.target.value as Theme
              setThemeState(next)
              setTheme(next)
            }}
          >
            {themes.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="link" onClick={signOut}>
          Sign out
        </button>
      </header>
      <button ref={menuButton} type="button" className="menu-button" aria-expanded={menuOpen} aria-controls="site-nav" onClick={() => setMenuOpen((o) => !o)}>
        <span aria-hidden="true">☰ </span>Menu <span className="menu-here">· {tabLabel(active)}</span>
      </button>
      <div id="site-nav" className={`sidebar${menuOpen ? ' open' : ''}`}>
        {/* Stays in view while the page scrolls, so the menu and its collapse button are never below the fold. */}
        <div className="sidebar-inner">
          <nav aria-label="Tenants">
            <p className="nav-group-name" aria-hidden="true">
              Organisation
            </p>
            {tenants.length === 0 && <p className="muted">No organisations available.</p>}
            <ul>
              {tenants.map((t) => (
                <li key={t.id}>
                  <a href={routeHref({ tenant: t.slug, tab: active })} aria-current={t.id === current?.id ? 'true' : undefined} data-initial={t.name.charAt(0)} title={t.name} onClick={() => closeMenu(false)}>
                    <span className="nav-label">{t.name}</span>
                    {t.is_home && <span className="badge">home</span>}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          {current && (
            <nav aria-label="Pages">
              {groups.map((g) => (
                <div key={g.name} role="group" aria-label={g.name} className="nav-group">
                  <p className="nav-group-name" aria-hidden="true">
                    {g.name}
                  </p>
                  <ul>
                    {g.pages
                      .filter(([id]) => visible(id))
                      .map(([id, name]) => (
                        <li key={id}>
                          <a href={href(id)} aria-current={active === id ? 'page' : undefined} title={name} onClick={() => closeMenu(false)}>
                            <Icon name={id} />
                            <span className="nav-label">{name}</span>
                          </a>
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
            </nav>
          )}
          <button
            type="button"
            className="rail-toggle"
            aria-pressed={rail}
            title={rail ? 'Expand menu' : 'Collapse menu'}
            onClick={() => {
              storeRail(!rail)
              setRail(!rail)
            }}
          >
            <Icon name="collapse" />
            <span className="nav-label">Collapse menu</span>
          </button>
        </div>
      </div>
      <main id="main" ref={mainRef} tabIndex={-1}>
        {current && (
          <>
            <div className="page-head">
              <h1>{current.name}</h1>
              <p className="page-title">{tabLabel(active)}</p>
            </div>
            {active === 'budgets' && (
              <>
                <GettingStarted key={`setup-${current.id}`} tenantId={current.id} tenantSlug={current.slug} canManageConnections={showConnections} />
                <BudgetsView key={`budgets-${current.id}`} tenantId={current.id} />
              </>
            )}
            {active === 'costs' && <CostsView key={current.id} tenantId={current.id} />}
            {active === 'findings' && <FindingsView key={current.id} tenantId={current.id} focus={focusFinding} />}
            {active === 'savings' && <SavingsView key={current.id} tenantId={current.id} />}
            {active === 'delivery' && <DeliveryView key={current.id} tenantId={current.id} />}
            {active === 'security' && <SecurityView key={current.id} tenantId={current.id} />}
            {active === 'compliance' && <ComplianceView key={current.id} tenantId={current.id} onOpenFinding={openFinding} canConfigure={me.bindings.some((b) => b.tenant_id === current.id && b.role === 'platform_admin')} />}
            {active === 'access' && <AccessView key={current.id} tenantId={current.id} />}
            {active === 'insights' && <InsightsView key={current.id} tenantId={current.id} canSubmit={me.bindings.some((b) => b.tenant_id === current.id && (b.role === 'platform_admin' || b.role === 'tenant_approver'))} canGenerate={me.bindings.some((b) => b.tenant_id === current.id && (b.role === 'platform_admin' || b.role === 'finops_lead'))} />}
            {active === 'projects' && (
              <TenantView
                key={current.id}
                tenant={current}
                discovery={current.is_home && isAdmin(current.id) ? tenants.filter((t) => isAdmin(t.id)) : undefined}
                rights={{
                  vend: me.bindings.some((b) => b.tenant_id === current.id && b.role === 'platform_admin'),
                  wasteCleanup: me.bindings.some((b) => b.tenant_id === current.id && (b.role === 'platform_admin' || b.role === 'team_lead')),
                  ownership: me.bindings.some((b) => b.tenant_id === current.id && b.role === 'platform_admin'),
                }}
              />
            )}
            {active === 'activity' && <ActivityFeed key={current.id} tenantId={current.id} />}
            {active === 'connections' && <ConnectionsView tenantId={current.id} />}
          </>
        )}
      </main>
    </div>
  )
}
