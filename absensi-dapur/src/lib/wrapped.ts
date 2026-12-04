export type WrappedAttendance = {
  work_date: string;
  status_masuk: string | null;
  worked_minutes: number | null;
};

export function summarizeAttendance(rows: readonly WrappedAttendance[]) {
  const ordered = [...rows].sort((a, b) => a.work_date.localeCompare(b.work_date));
  let onTime = 0, late = 0, complete = 0, minutes = 0, streak = 0, longest = 0;
  const months = new Map<string, number>();
  for (const row of ordered) {
    const month = row.work_date.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
    if (row.status_masuk === "Tepat Waktu") {
      onTime++;
      longest = Math.max(longest, ++streak);
    } else {
      if (row.status_masuk === "Terlambat") late++;
      streak = 0;
    }
    if (row.worked_minutes !== null && row.worked_minutes >= 0) {
      complete++;
      minutes += row.worked_minutes;
    }
  }
  const byMonth = [...months].map(([month, count]) => ({ month, count }));
  const peak = Math.max(0, ...byMonth.map((m) => m.count));
  return {
    shifts: ordered.length, onTime, late, unknown: ordered.length - onTime - late,
    complete, minutes, longest, peak, peakMonths: byMonth.filter((m) => m.count === peak).map((m) => m.month),
    rate: onTime + late > 0 ? Math.round(onTime / (onTime + late) * 100) : null,
    first: ordered[0]?.work_date ?? null,
    last: ordered[ordered.length - 1]?.work_date ?? null,
  };
}

export function privateRank<T extends { user_id: number; hadir: number; hidden: boolean; skor: number }>(
  orderedBoard: readonly T[], uid: number,
) {
  const ranked = orderedBoard.filter((p) => !p.hidden && p.hadir > 0);
  const index = ranked.findIndex((p) => p.user_id === uid);
  return index < 0 ? null : { rank: index + 1, total: ranked.length, score: ranked[index].skor };
}
