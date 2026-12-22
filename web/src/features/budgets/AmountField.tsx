import { Field } from '../../components/Field'
import { money } from '../../lib/fmt'
import { yearlyAmount, type Per } from './amount'

/** The budget's amount, typed per day or per year, with what the other comes to. */
export function AmountField({ value, per, year, currency, error, autoFocus, onChange, onPer, onBlur }: {
  value: string
  per: Per
  year: number
  currency?: string
  error: string | null
  autoFocus?: boolean
  onChange: (v: string) => void
  onPer: (p: Per) => void
  onBlur: () => void
}) {
  const n = Number(value.replace(/[,\s]/g, ''))
  const total = per === 'day' && n > 0 && year >= 2000 && year <= 2100 ? ` That is ${money(yearlyAmount(n, per, year), currency)} for ${year}.` : ''
  return (
    <>
      <Field label="Amount applies" help="Per day: the same limit every day. Per year: each month gets its share by number of days.">
        {(f) => (
          <select {...f} value={per} onChange={(e) => onPer(e.target.value as Per)}>
            <option value="day">per day</option>
            <option value="year">per year</option>
          </select>
        )}
      </Field>
      <Field label={`Amount (${currency ?? 'organisation currency'})`} help={`What you plan to spend ${per === 'day' ? 'each day, for example 30' : 'in the year, for example 10950'}.${total}`} error={error}>
        {(f) => <input {...f} required inputMode="decimal" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={per === 'day' ? '30' : '10950'} />}
      </Field>
    </>
  )
}
