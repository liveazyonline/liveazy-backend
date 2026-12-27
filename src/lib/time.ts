// Every society is in India: calendar days and clock times are Asia/Kolkata (UTC+5:30, no daylight
// saving). Days travel as 'YYYY-MM-DD'.
const IST_OFFSET_MS = 330 * 60_000;

const istNow = () => new Date(Date.now() + IST_OFFSET_MS);

export function today() {
  return istNow().toISOString().slice(0, 10);
}

// Minutes since midnight, now.
export function minuteNow() {
  const now = istNow();
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

export function addDays(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Days from `from` to `to` (0 when equal, negative when `to` is earlier).
export function daysBetween(from: string, to: string) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

// The instant a day and minute start in India, as ISO 8601 with offset.
export function istTimestamp(day: string, minute: number) {
  const hours = String(Math.floor(minute / 60)).padStart(2, '0');
  const minutes = String(minute % 60).padStart(2, '0');
  return minute >= 1440
    ? `${addDays(day, 1)}T00:00:00+05:30`
    : `${day}T${hours}:${minutes}:00+05:30`;
}
