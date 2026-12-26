import { TimePicker } from '@mantine/dates';
import { fromJst, toJstDate, toJstTime } from '@groupware-lab/contract/common/datetime';
import { useRef, useState } from 'react';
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
  // TimePicker は入力途中の内容を内側に持つため、表示を戻すときは作り直す
  const [revision, setRevision] = useState(0);
  const incomplete = useRef(false);
  // 外から値が変わったときは、入力中の内容を置き換える
  if (draft.source !== value) {
    setDraft(toDraft(value));
    setRevision(revision + 1);
  }

  const update = (date: string | null, time: string) => {
    const source = date === null ? null : fromJst(date, time);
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
        key={revision}
        label="時刻"
        hoursInputLabel={`${label}の時`}
        minutesInputLabel={`${label}の分`}
        minutesStep={minuteStep}
        error={Boolean(error)}
        disabled={props.disabled === true || draft.date === null}
        value={draft.time}
        onChange={(time) => {
          // 空は入力の途中。値を渡すと、時と分の両方が消える
          incomplete.current = time === '';
          if (!incomplete.current) update(draft.date, time.slice(0, 5));
        }}
        onBlur={() => {
          if (!incomplete.current) return;
          incomplete.current = false;
          setRevision((current) => current + 1);
        }}
      />
    </div>
  );
}
