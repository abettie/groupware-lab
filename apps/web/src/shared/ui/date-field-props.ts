import type { FocusEventHandler, ReactNode } from 'react';

/** form.field() の結果をそのまま spread できる形 */
export interface DateFieldProps {
  label: string;
  value?: string | null;
  onChange?: (value: string | null) => void;
  onFocus?: FocusEventHandler<HTMLButtonElement>;
  onBlur?: FocusEventHandler<HTMLButtonElement>;
  error?: ReactNode;
  'data-path'?: string;
  description?: string;
  withAsterisk?: boolean;
  disabled?: boolean;
  clearable?: boolean;
}
