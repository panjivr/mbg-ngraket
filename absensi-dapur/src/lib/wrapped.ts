export type WrappedAttendance = {
  work_date: string;
  status_masuk: string | null;
  worked_minutes: number | null;
  arrival_hour?: number | null;
};
const percent = (a: number, b: number) => b > 0 ? Math.round(a * 100 / b) : null;
const buckets = ["00–06", "06–12", "12–18", "18–24"] as const;

export function summarizeAttendance(rows: readonly WrappedAttendance[], through?: string) {
  // Stable sort preserves the server's check-in / id ordering within one shift date.
  const ordered = [...rows].sort((a, b) => a.work_date.localeCompare(b.work_date));
  let onTime = 0, late = 0, complete = 0, minutes = 0, streak = 0, longest = 0, longestMinutes = 0;
  const months = new Map<string, { month: string; count: number; onTime: number; late: number }>();
  const weekdays = Array<number>(7).fill(0);
  const arrival = Array<number>(4).fill(0);
  const known: boolean[] = [];
  const days = new Set<string>();
  for (const row of ordered) {
    const d = row.work_date;
    days.add(d);
    const weekday = (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7;
    if (Number.isInteger(weekday)) weekdays[weekday]++;
    const hour = row.arrival_hour;
    if (hour != null && Number.isInteger(hour) && hour >= 0 && hour < 24) arrival[Math.floor(hour / 6)]++;
    const month = d.slice(0, 7);
    const bucket = months.get(month) ?? { month, count: 0, onTime: 0, late: 0 };
    bucket.count++;
    if (row.status_masuk === "Tepat Waktu") {
      onTime++; bucket.onTime++; known.push(true);
      longest = Math.max(longest, ++streak);
    } else {
      if (row.status_masuk === "Terlambat") { late++; bucket.late++; known.push(false); }
      streak = 0;
    }
    months.set(month, bucket);
    if (row.worked_minutes !== null && row.worked_minutes >= 0) {
      complete++;
      minutes += row.worked_minutes;
      longestMinutes = Math.max(longestMinutes, row.worked_minutes);
    }
  }
  const byMonth = [...months.values()];
  const peak = Math.max(0, ...byMonth.map((m) => m.count));
  const end = (through ?? ordered.at(-1)?.work_date ?? "").slice(0, 7);
  const timeline: typeof byMonth = [];
  if (end && ordered.length) {
    const cursor = new Date(end + "-01T00:00:00Z");
    const firstMonth = ordered[0].work_date.slice(0, 7);
    for (let i = 0; i < 12 && cursor.toISOString().slice(0, 7) >= firstMonth; i++) {
      const month = cursor.toISOString().slice(0, 7);
      timeline.unshift(months.get(month) ?? { month, count: 0, onTime: 0, late: 0 });
      cursor.setUTCMonth(cursor.getUTCMonth() - 1);
    }
  }
  const window = Math.min(10, Math.floor(known.length / 2));
  const trend = window >= 5 ? {
    size: window,
    early: percent(known.slice(0, window).filter(Boolean).length, window)!,
    recent: percent(known.slice(-window).filter(Boolean).length, window)!,
  } : null;
  return {
    shifts: ordered.length, days: days.size, onTime, late, unknown: ordered.length - onTime - late,
    complete, minutes, averageMinutes: complete ? Math.round(minutes / complete) : null, longestMinutes,
    longest, streak, peak, peakMonths: byMonth.filter((m) => m.count === peak).map((m) => m.month),
    rate: percent(onTime, onTime + late), completeRate: percent(complete, ordered.length),
    first: ordered[0]?.work_date ?? null, last: ordered.at(-1)?.work_date ?? null,
    activeMonths: byMonth.length, timeline, weekdays, arrival: buckets.map((label, i) => ({ label, count: arrival[i] })), trend,
  };
}

export function privateRank<T extends { user_id: number; hadir: number; hidden: boolean; skor: number }>(
  orderedBoard: readonly T[], uid: number,
) {
  const ranked = orderedBoard.filter((p) => !p.hidden && p.hadir > 0);
  const index = ranked.findIndex((p) => p.user_id === uid);
  return index < 0 ? null : { rank: index + 1, total: ranked.length, score: ranked[index].skor };
}
