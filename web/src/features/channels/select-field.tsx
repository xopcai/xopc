import { PopoverSelect } from '@/components/ui/popover-select';

type SelectFieldProps<T extends string> = {
  label: string;
  disabled?: boolean;
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string }>;
};

export function SelectField<T extends string>({
  label,
  disabled,
  value,
  onChange,
  options,
}: SelectFieldProps<T>) {
  const selected = options.find((option) => option.value === value);

  return (
    <PopoverSelect
      value={value}
      options={options}
      placeholder={label}
      allowEmpty={false}
      disabled={disabled}
      align="end"
      triggerClassName="inline-flex h-9 w-fit max-w-full rounded-pill whitespace-nowrap"
      contentClassName="min-w-36"
      selectedLabel={selected && (
        <>
          <span className="me-1.5 text-fg-muted">{label}</span>{' '}
          <span className="font-medium">{selected.label}</span>
        </>
      )}
      onChange={(option) => onChange(option as T)}
    />
  );
}
