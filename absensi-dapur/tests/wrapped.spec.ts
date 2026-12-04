import { test, expect } from "@playwright/test";
import { privateRank, summarizeAttendance } from "../src/lib/wrapped";

test("rekap menghitung keterlambatan, status kosong, dan durasi yang valid", () => {
  expect(summarizeAttendance([
    { work_date: "2026-01-27", status_masuk: "Tepat Waktu", worked_minutes: 480 },
    { work_date: "2026-01-30", status_masuk: "Tepat Waktu", worked_minutes: 405 },
    { work_date: "2026-02-03", status_masuk: null, worked_minutes: null },
    { work_date: "2026-02-04", status_masuk: "Terlambat", worked_minutes: -1 },
  ])).toMatchObject({
    shifts: 4, late: 1, onTime: 2, unknown: 1, rate: 67, minutes: 885, complete: 2,
    longest: 2, first: "2026-01-27", last: "2026-02-04", peak: 2, peakMonths: ["2026-01", "2026-02"],
  });
});

test("tanpa absen tidak menyatakan ketepatan nol persen", () => {
  expect(summarizeAttendance([])).toMatchObject({ shifts: 0, rate: null, peakMonths: [], first: null });
});

test("peringkat pribadi mengecualikan akun tersembunyi dan tanpa absensi", () => {
  const board = [
    { user_id: 5, hadir: 11, hidden: true, skor: 96, nama: "Confidential 1" },
    { user_id: 2, hadir: 13, hidden: false, skor: 95, nama: "Confidential 2" },
    { user_id: 1, hadir: 10, hidden: false, skor: 93.1, nama: "Self" },
    { user_id: 3, hadir: 0, hidden: false, skor: 0, nama: "Confidential 3" },
  ];
  expect(privateRank(board, 1)).toEqual({ rank: 2, total: 2, score: 93.1 });
  expect(privateRank(board, 3)).toBeNull();
  expect(privateRank(board, 5)).toBeNull();
});

test("grafik mengisi bulan kosong dan tidak menyatukan shift pada tanggal sama", () => {
  const stats = summarizeAttendance([
    { work_date: "2026-01-26", status_masuk: "Tepat Waktu", worked_minutes: 401, arrival_hour: 23 },
    { work_date: "2026-01-26", status_masuk: null, worked_minutes: 400, arrival_hour: 0 },
    { work_date: "2026-03-02", status_masuk: "Terlambat", worked_minutes: null, arrival_hour: 12 },
  ], "2026-04-01");
  expect(stats.days).toBe(2);
  expect(stats.shifts).toBe(3);
  expect(stats.timeline.map(b => [b.month, b.count])).toEqual([
    ["2026-01", 2], ["2026-02", 0], ["2026-03", 1], ["2026-04", 0],
  ]);
  expect(stats.weekdays).toEqual([3, 0, 0, 0, 0, 0, 0]);
  expect(stats.arrival.map(b => b.count)).toEqual([1, 0, 1, 1]);
  expect(stats.averageMinutes).toBe(401);
  expect(stats.trend).toBeNull();
});

test("tren memakai dua blok berstatus dengan sampel sama dan tidak tumpang tindih", () => {
  const rows = Array.from({ length: 13 }, (_, i) => ({
    work_date: `2026-04-${String(i + 1).padStart(2, "0")}`,
    status_masuk: i === 6 ? null : i < 6 ? "Terlambat" : "Tepat Waktu",
    worked_minutes: null,
  }));
  const stats = summarizeAttendance(rows);
  expect(stats.trend).toEqual({ size: 6, early: 0, recent: 100 });
  expect(stats.streak).toBe(6);
  expect(stats.longest).toBe(6);
});

test("halaman tidak mengungkap rangkuman ke pengguna yang belum login", async ({ request }) => {
  const res = await request.get("/dapur/wrapped?periode=semua", { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(new URL(res.headers().location).pathname).toBe("/login");
  expect(await res.text()).not.toContain("shift tercatat");
});

test("album tidak mengirim foto ke pengguna tanpa sesi", async ({ request }) => {
  const result = await request.get("/api/me/wrapped-album?periode=semua&uid=2");
  expect(result.status()).toBe(401);
  expect(await result.text()).not.toContain("data:image");
});
