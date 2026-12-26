import { TimePicker } from '@mantine/dates';
import { fromJst, toJstDate, toJstTime } from '@groupware-lab/contract/common/datetime';
import { useState } from 'react';
import type { DateFieldProps } from './date-field-props.ts';
import { DateField } from './date-field.tsx';
import classes from './date-time-field.module.css';

export interface DateTimeFieldProps extends DateFieldProps {
  /** 上下の key で分を動かす幅。直接の入力は 1 分単位でできる */
  minuteStep?: number;
}

interface Draft {
  source: string | null;
  date: string | null;
  time: string;
}

function toDraft(value: string | null): Draft {
  return value
    ? { source: value, date: toJstDate(value), time: toJstTime(value) }
    : { source: null, date: null, time: '' };
}

/**
 * 値は UTC の ISO。表示と入力は日本時間。
 * Mantine の DateTimePicker は端末の timezone で時刻を組み立てるため、日付と時刻を分ける。
 */
export function DateTimeField({
  value = null,
  onChange,
  minuteStep = 1,
  error,
  label,
  ...props
}: DateTimeFieldProps) {
  const [draft, setDraft] = useState(() => toDraft(value));
  // 外から値が変わったときは、入力中の内容を置き換える
  if (draft.source !== value) setDraft(toDraft(value));

  const update = (date: string | null, time: string) => {
    const source = date === null ? null : fromJst(date, time || '00:00');
    setDraft({ source, date, time });
    onChange?.(source);
  };

  return (
    <div className={classes.row} role="group" aria-label={label}>
      <div className={classes.date}>
        <DateField
          {...props}
          label={label}
          error={error}
          value={draft.date}
          onChange={(date) => {
            update(date, date === null ? '' : draft.time || '00:00');
          }}
        />
      </div>
      <TimePicker
        label="時刻"
        hoursInputLabel={`${label}の時`}
        minutesInputLabel={`${label}の分`}
        minutesStep={minuteStep}
        error={Boolean(error)}
        disabled={props.disabled === true || draft.date === null}
        value={draft.time}
        onChange={(time) => {
          update(draft.date, time.slice(0, 5));
        }}
        onBlur={() => {
          // 空の欄は 0:00 として扱うため、表示もそろえる
          if (draft.date !== null && draft.time === '') update(draft.date, '00:00');
        }}
      />
    </div>
  );
}
