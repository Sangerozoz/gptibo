import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type Props = {
  id?: string
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  options: { value: string; label: string; disabled?: boolean }[]
}

export function AdminSelect({ id, label, value, onChange, disabled, options }: Props) {
  return <Select items={options} value={value} disabled={disabled} onValueChange={next => {
    if (next !== null) onChange(next)
  }}>
    <SelectTrigger id={id} aria-label={label} className="admin-select-trigger">
      <SelectValue />
    </SelectTrigger>
    <SelectContent align="start" sideOffset={6} alignItemWithTrigger={false} className="admin-select-popup motion-popover">
      {options.map(option => <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
        {option.label}
      </SelectItem>)}
    </SelectContent>
  </Select>
}
