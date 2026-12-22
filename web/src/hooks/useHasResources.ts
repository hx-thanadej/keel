import { useEffect, useState } from 'react'
import { finops } from '../lib/api'

export const NO_RESOURCE = '(no resource id)'

/**
 * Whether any spend in the range names a resource. Some sources (Tencent's Cost Explorer) never do, and then a
 * "Resource" view could only show one row saying nothing, so it is not offered.
 */
export function useHasResources(tenantId: string, q: { from: string; to: string; project?: string; environment?: string; account?: string }): boolean {
  const { from, to, project, environment, account } = q
  const [has, setHas] = useState(false)
  useEffect(() => {
    let stale = false
    finops
      // Two rows, because the one without an id may rank first.
      .breakdown(tenantId, { from, to, by: 'resource', project, environment, account, limit: 2 })
      .then((rows) => !stale && setHas(rows.some((r) => r.key !== NO_RESOURCE)))
      .catch(() => !stale && setHas(false))
    return () => {
      stale = true
    }
  }, [tenantId, from, to, project, environment, account])
  return has
}
