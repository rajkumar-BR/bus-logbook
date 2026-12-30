// How the renewal reminder emails run, chosen by each school in Settings (stored as Settings rows):
//   reminders_on          TRUE / FALSE: send the emails at all (default TRUE)
//   reminder_first_days   the first reminder, this many days before the valid-until date (default 30)
//   reminder_daily_before a reminder every day from this many days before (default 7)
//   reminder_daily_after  ... to this many days after the valid-until date (default 10)
//   reminder_weekly       TRUE / FALSE: after that, one a week until a new date is entered (default TRUE)
// Service (maintenance) reminders, in the same email:
//   service_first_days    the first reminder, this many days before the service is due (default 30)
//   service_second_days   the second reminder (default 14)
//   service_daily_before  a reminder every day from this many days before (default 7), and every day once it is overdue

export const REMINDER_DEFAULTS = { on: true, first_days: 30, daily_before: 7, daily_after: 10, weekly: true, service_first_days: 30, service_second_days: 14, service_daily_before: 7 };

const num = (v, lo, hi, fallback) => { const n = Number(String(v ?? '').trim()); return v !== undefined && v !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : fallback; };
const flag = (v, fallback) => (v === undefined || v === '' ? fallback : String(v).toUpperCase() !== 'FALSE');

// rows: the school's Settings rows ({ key, value })
export function reminderConfig(rows = []) {
  const m = Object.fromEntries(rows.filter((r) => r.key).map((r) => [r.key, r.value]));
  const d = REMINDER_DEFAULTS;
  const daily_before = num(m.reminder_daily_before, 0, 90, d.daily_before);
  const service_daily_before = num(m.service_daily_before, 0, 90, d.service_daily_before);
  const service_second_days = Math.max(num(m.service_second_days, 0, 365, d.service_second_days), service_daily_before);
  return {
    service_first_days: Math.max(num(m.service_first_days, 1, 365, d.service_first_days), service_second_days),
    service_second_days,
    service_daily_before,
    on: flag(m.reminders_on, d.on),
    first_days: Math.max(num(m.reminder_first_days, 1, 365, d.first_days), daily_before),
    daily_before,
    daily_after: num(m.reminder_daily_after, 0, 90, d.daily_after),
    weekly: flag(m.reminder_weekly, d.weekly),
  };
}
