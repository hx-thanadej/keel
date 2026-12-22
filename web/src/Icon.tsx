/** Line icons drawn in the current text colour. Always decorative: the control beside one carries the words. */
const paths = {
  budgets: 'M3 7h15a3 3 0 0 1 3 3v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11M16.5 14h.01',
  costs: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  savings: 'M12 3v12m0 0-4-4m4 4 4-4M4 21h16',
  findings: 'M12 3l10 18H2L12 3zm0 7v4m0 3v.01',
  security: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6l8-3z',
  compliance: 'M9 12l2 2 4-4M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  delivery: 'M12 3c4 2 6 6 5 11l-5 3-5-3c-1-5 1-9 5-11zm0 6v.01M8 17l-2 4m10-4 2 4',
  insights: 'M3 12h4l3-8 4 16 3-8h4',
  access: 'M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm3-7 9-9m-3 3 3 3',
  projects: 'M3 8l9-5 9 5v8l-9 5-9-5V8zm0 0 9 5 9-5m-9 5v8',
  activity: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  connections: 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0V8zm6 9v4',
  brand: 'M3 8l9-5 9 5v8l-9 5-9-5V8z M8 12l4 4 4-8',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm9 2-4-4',
  collapse: 'M4 4h16v16H4zM10 4v16M16 9l-3 3 3 3',
} as const

export type IconName = keyof typeof paths

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  )
}
