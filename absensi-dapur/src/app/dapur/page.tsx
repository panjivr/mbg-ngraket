import Link from "next/link";
import AbsenPanel from "@/components/AbsenPanel";
import StaffLeaderboard from "@/components/StaffLeaderboard";
import PengumumanCard from "@/components/PengumumanCard";
import BebanHariIni from "@/components/BebanHariIni";
import PengingatAPD from "@/components/PengingatAPD";
import DapurQuickMenu from "@/components/DapurQuickMenu";
import DapurHero from "@/components/DapurHero";
import { getSession } from "@/lib/session";
import { getUserAccess } from "@/lib/user-access";

export const dynamic = "force-dynamic";

export default async function DapurPage() {
  const session = await getSession();
  const me = session ? await getUserAccess(session.uid) : null;
  // Perusahaan/kantor: sembunyikan komponen khas dapur (pengingat APD & beban
  // distribusi). Fitur absensi & lainnya tetap relevan untuk karyawan kantor.
  const perusahaan = me?.sppg_jenis === "perusahaan";

  return (
    <div className="space-y-4">
      <DapurHero />
      <PengumumanCard />
      {!perusahaan && <PengingatAPD />}
      {!perusahaan && <BebanHariIni />}
      <AbsenPanel
        nama={session?.nama || ""}
        jenis={me?.sppg_jenis || "dapur"}
        unitLogo={me?.sppg_logo || ""}
      />
      <Link href="/dapur/wrapped" prefetch={false} className="group block rounded-3xl bg-emerald-300 p-5 text-slate-950 transition-colors hover:bg-emerald-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-300">
        <p className="text-[11px] font-black uppercase tracking-[.2em]">Rekap pribadi</p>
        <div className="mt-1 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-2xl font-black tracking-tight">Djati Wrapped</h2>
            <p className="mt-1 text-sm font-medium">Lihat perjalanan absensi, rekor tepat waktu, dan posisi peringkatmu.</p>
          </div>
          <span className="text-2xl font-black" aria-hidden="true">↗</span>
        </div>
      </Link>
      <DapurQuickMenu />
      <StaffLeaderboard compact />
    </div>
  );
}
