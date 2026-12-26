import { MonthPickerInput } from '@mantine/dates';
import { useCalendarProps } from './calendar-props.ts';
import type { DateFieldProps } from './date-field-props.ts';

/** 値は YYYY-MM */
export function MonthField({ value, onChange, ...props }: DateFieldProps) {
  const {
    dropdownType,
    modalProps,
    popoverProps,
    clearButtonProps,
    clearSectionMode,
    ariaLabels,
    yearLabelFormat,
    classNames,
    getMonthControlProps,
  } = useCalendarProps(props.label);
  return (
    <MonthPickerInput
      dropdownType={dropdownType}
      modalProps={modalProps}
      popoverProps={popoverProps}
      clearButtonProps={clearButtonProps}
      clearSectionMode={clearSectionMode}
      ariaLabels={ariaLabels}
      yearLabelFormat={yearLabelFormat}
      classNames={classNames}
      getMonthControlProps={getMonthControlProps}
      valueFormat="YYYY年M月"
      value={value ? `${value}-01` : null}
      onChange={(date) => onChange?.(date === null ? null : date.slice(0, 7))}
      {...props}
    />
  );
}
