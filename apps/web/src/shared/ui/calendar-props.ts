import { formatDate, formatMonth, toJstDate } from '@groupware-lab/contract/common/datetime';
import classes from './calendar.module.css';
import { useIsMobile } from './use-is-mobile.ts';

// 見出しの button は、表示中の年月がそのまま名前になるように、label を付けない
const ariaLabels = {
  previousMonth: '前の月',
  nextMonth: '次の月',
  previousYear: '前の年',
  nextYear: '次の年',
  previousDecade: '前の 10 年',
  nextDecade: '次の 10 年',
};

/** 日付と月の入力欄に共通の設定 */
export function useCalendarProps(label: string) {
  const isMobile = useIsMobile();
  return {
    dropdownType: isMobile ? ('modal' as const) : ('popover' as const),
    // 7 列の 44px が、幅 360px に収まる余白にする
    modalProps: {
      centered: true,
      padding: 'xs',
      xOffset: 4,
      title: label,
      withCloseButton: true,
      closeButtonProps: { 'aria-label': '閉じる' },
    },
    // 日付を選んで閉じた後に、focus が body に落ちないようにする
    popoverProps: { returnFocus: true },
    clearButtonProps: { 'aria-label': 'クリア' },
    clearSectionMode: 'clear' as const,
    ariaLabels,
    monthLabelFormat: 'YYYY年M月',
    yearLabelFormat: 'YYYY年',
    classNames: {
      day: classes.day ?? '',
      calendarHeaderControl: classes.header ?? '',
      calendarHeaderLevel: classes.header ?? '',
      monthsListControl: classes.cell ?? '',
      yearsListControl: classes.cell ?? '',
    },
    getDayAriaLabel: formatDate,
    getMonthControlProps: (date: string) => ({ 'aria-label': formatMonth(date.slice(0, 7)) }),
    // 開いたときの月は、端末の timezone ではなく日本時間の今日で決める
    today: () => toJstDate(new Date().toISOString()),
  };
}
