import Link from "next/link";
import { redirect } from "next/navigation";
import { query } from "@/lib/db";
import { getSession } from "@/lib/session";
import { computeBoard } from "@/lib/leaderboard";
import { localDate } from "@/lib/time";
import { privateRank, summarizeAttendance, type WrappedAttendance } from "@/lib/wrapped";
import WrappedStory from "./story";

export const dynamic = "force-dynamic";
export const metadata = { title: "MBG Wrapped", robots: { index: false, follow: false } };

type Member = {
  sppg_id: number;
  tz: string | null;
  leaderboard_hidden: boolean;
  board_from: string | null;
  board_to: string | null;
};

export default async function WrappedPage({ searchParams }: { searchParams: Promise<{ periode?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  // Resolve membership from the database, not a possibly stale tenant claim.
  const [member] = await query<Member>(
    `SELECT u.sppg_id, s.tz, u.leaderboard_hidden,
            TO_CHAR(s.leaderboard_from, 'YYYY-MM-DD') AS board_from,
            TO_CHAR(s.leaderboard_to, 'YYYY-MM-DD') AS board_to
       FROM users u JOIN sppg s ON s.id = u.sppg_id
      WHERE u.id = $1 AND u.aktif = TRUE AND s.aktif = TRUE`,
    [session.uid],
  );
  if (!member) redirect("/dapur");
  const tz = member.tz || "Asia/Jakarta";
  const today = localDate(tz);
  const year = today.slice(0, 4);
  const all = (await searchParams).periode === "semua";
  const from = all ? null : `${year}-01-01`;
  const rankPeriod = !member.leaderboard_hidden && member.board_from && member.board_to && member.board_from <= member.board_to
    ? { from: member.board_from, to: member.board_to } : null;

  const [rows, board] = await Promise.all([
    query<WrappedAttendance>(
      `SELECT TO_CHAR(COALESCE(a.shift_tanggal, a.tanggal), 'YYYY-MM-DD') AS work_date,
              a.status_masuk,
              EXTRACT(HOUR FROM a.check_in AT TIME ZONE $5)::int AS arrival_hour,
              CASE WHEN a.check_out >= a.check_in
                   THEN FLOOR(EXTRACT(EPOCH FROM (a.check_out - a.check_in)) / 60)::int
              END AS worked_minutes
         FROM attendance a
         JOIN users u ON u.id = a.user_id AND u.sppg_id = $2 AND u.aktif = TRUE
        WHERE a.user_id = $1 AND a.check_in IS NOT NULL
          AND ($3::date IS NULL OR COALESCE(a.shift_tanggal, a.tanggal) >= $3)
          AND COALESCE(a.shift_tanggal, a.tanggal) <= $4::date
        ORDER BY COALESCE(a.shift_tanggal, a.tanggal), a.check_in, a.id`,
      [session.uid, member.sppg_id, from, today, tz],
    ),
    rankPeriod ? computeBoard(member.sppg_id, rankPeriod.from, rankPeriod.to) : null,
  ]);
  const placement = board ? privateRank(board.board, session.uid) : null;
  const ranking = placement && rankPeriod ? { ...placement, ...rankPeriod } : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/dapur" className="rounded-lg px-2 py-2 text-sm text-slate-300 hover:text-white focus-visible:outline focus-visible:outline-2">← Dasbor</Link>
        <nav aria-label="Periode rangkuman" className="flex gap-1 rounded-full border border-white/15 bg-white/5 p-1 text-xs font-bold">
          <Link href="/dapur/wrapped" aria-current={!all ? "page" : undefined} className={`rounded-full px-4 py-2 ${!all ? "bg-emerald-300 text-slate-950" : "text-slate-200"}`}>{year}</Link>
          <Link href="/dapur/wrapped?periode=semua" aria-current={all ? "page" : undefined} className={`rounded-full px-4 py-2 ${all ? "bg-emerald-300 text-slate-950" : "text-slate-200"}`}>Semua waktu</Link>
        </nav>
      </div>
      <WrappedStory key={all ? "semua" : year} period={all ? "Semua waktu" : year} summary={summarizeAttendance(rows, today)} ranking={ranking} />
    </div>
  );
}
