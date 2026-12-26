import { DatePickerInput } from '@mantine/dates';
import { useCalendarProps } from './calendar-props.ts';
import type { DateFieldProps } from './date-field-props.ts';

/** 値は YYYY-MM-DD */
export function DateField({ value, ...props }: DateFieldProps) {
  const { today, getMonthControlProps, ...calendar } = useCalendarProps(props.label);
  return (
    <DatePickerInput
      {...calendar}
      getMonthControlProps={getMonthControlProps}
      defaultDate={value ?? today()}
      valueFormat="YYYY/MM/DD(dd)"
      value={value ?? null}
      {...props}
    />
  );
}
