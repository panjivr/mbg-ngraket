import { requireSession } from "@/lib/session";
import { query } from "@/lib/db";
import { fail, ok, route } from "@/lib/api";

export const dynamic = "force-dynamic";
const privateResponse = { headers: {"Cache-Control":"private, no-store"} };

export const GET = route(async () => {
  const s = await requireSession();
  const [r] = await query<{ show: boolean }>(
    `SELECT (u.wrapped_prompt_seen_at IS NULL AND EXISTS
       (SELECT 1 FROM attendance a WHERE a.user_id=u.id AND a.check_in IS NOT NULL)) AS show
     FROM users u WHERE u.id=$1 AND u.aktif=TRUE`, [s.uid]);
  return ok({show: r?.show === true}, privateResponse);
});

export const POST = route(async (request: Request) => {
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      !request.headers.get("content-type")?.startsWith("application/json")) {
    return fail(403, "Permintaan tidak diizinkan.");
  }
  const s = await requireSession();
  const body: unknown = await request.json().catch(()=>null);
  if (!body || typeof body !== "object" || !("dismissed" in body) || body.dismissed !== true) {
    return fail(400, "Tanda dibaca tidak valid.");
  }
  await query(`UPDATE users SET wrapped_prompt_seen_at=NOW()
    WHERE id=$1 AND aktif=TRUE AND wrapped_prompt_seen_at IS NULL`, [s.uid]);
  return ok({dismissed:true}, privateResponse);
});
