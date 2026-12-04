import { query } from "@/lib/db";
import { ok, route } from "@/lib/api";
import { requireSession } from "@/lib/session";
import { localDate } from "@/lib/time";

export const dynamic = "force-dynamic";
const privacy = {headers:{"Cache-Control":"private, no-store"}};
type Photo = { key: string; date: string; kind: "masuk" | "pulang"; image: string };

export const GET = route(async (req: Request) => {
  const session = await requireSession();
  const [member] = await query<{sppg_id:number;tz:string|null}>(
    `SELECT u.sppg_id,s.tz FROM users u JOIN sppg s ON s.id=u.sppg_id
      WHERE u.id=$1 AND u.aktif=TRUE AND s.aktif=TRUE`, [session.uid]);
  if(!member) return ok({photos:[]},privacy);
  const all = new URL(req.url).searchParams.get("periode")==="semua";
  const today = localDate(member.tz || "Asia/Jakarta");
  const photos = await query<Photo>(
    `WITH picked AS (
       SELECT a.id, p.kind, COALESCE(a.shift_tanggal,a.tanggal) AS day,
              ROW_NUMBER() OVER (ORDER BY COALESCE(a.shift_tanggal,a.tanggal), a.check_in, a.id, p.kind) AS seq,
              NTILE(6) OVER (ORDER BY COALESCE(a.shift_tanggal,a.tanggal), a.check_in, a.id, p.kind) AS bucket
       FROM attendance a JOIN users u ON u.id=a.user_id AND u.sppg_id=$2 AND u.aktif=TRUE
       CROSS JOIN LATERAL (VALUES ('masuk',a.selfie_in),('pulang',a.selfie_out)) AS p(kind,photo)
       WHERE a.user_id=$1 AND a.check_in IS NOT NULL
         AND ($3::date IS NULL OR COALESCE(a.shift_tanggal,a.tanggal)>=$3)
         AND COALESCE(a.shift_tanggal,a.tanggal)<=$4::date
         AND (p.kind <> 'pulang' OR a.check_out IS NOT NULL)
         AND LEFT(p.photo,24) ~ '^data:image/(jpeg|png|webp);base64,'
         AND length(p.photo) <= 1600000
    ), sample AS (SELECT DISTINCT ON (bucket) id,kind,day,seq FROM picked ORDER BY bucket,seq)
    SELECT a.id::text || '-' || sample.kind AS key,
           TO_CHAR(sample.day,'YYYY-MM-DD') AS date, sample.kind,
           CASE sample.kind WHEN 'masuk' THEN a.selfie_in ELSE a.selfie_out END AS image
      FROM sample JOIN attendance a ON a.id=sample.id AND a.user_id=$1 ORDER BY sample.seq`,
    [session.uid,member.sppg_id,all?null:`${today.slice(0,4)}-01-01`,today]);
  return ok({photos},privacy);
});
