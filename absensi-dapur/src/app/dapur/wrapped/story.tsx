"use client";

import { useState } from "react";
import type { summarizeAttendance } from "@/lib/wrapped";

type Props = {
  period: string;
  summary: ReturnType<typeof summarizeAttendance>;
  ranking: { rank: number; total: number; score: number; from: string; to: string } | null;
};

const number = new Intl.NumberFormat("id-ID");
const formatDate = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const formatMonth = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const date = (day: string) => formatDate.format(new Date(`${day}T00:00:00Z`));
const tones = [
  "bg-emerald-300 text-slate-950", "bg-violet-300 text-slate-950", "bg-amber-200 text-slate-950",
  "bg-pink-300 text-slate-950", "bg-cyan-200 text-slate-950",
];

export default function WrappedStory({ period, summary: s, ranking }: Props) {
  const [active, setActive] = useState(0);
  if (!s.shifts) return (
    <section className="rounded-[2rem] border border-emerald-300/25 bg-emerald-300/10 p-7">
      <p className="text-xs font-black uppercase tracking-[.22em] text-emerald-300">Djati Wrapped · {period}</p>
      <h1 className="mt-4 text-3xl font-black">Ceritamu baru mulai.</h1>
      <p className="mt-3 text-slate-300">Belum ada absen masuk yang tercatat pada periode ini.</p>
    </section>
  );
  const months = s.peakMonths.map((m) => formatMonth.format(new Date(`${m}-01T00:00:00Z`)));
  const slides = [
    { tag: "01 · Selamat datang", title: "Djati Wrapped", value: number.format(s.shifts), unit: "shift tercatat", detail: s.first && s.last ? `${date(s.first)} sampai ${date(s.last)}` : "" },
    { tag: "02 · Tepat waktu", title: "Ritme datangmu", value: s.rate === null ? "—" : `${s.rate}%`, unit: "ketepatan waktu", detail: `${s.onTime} tepat waktu · ${s.late} kali terlambat${s.unknown ? ` · ${s.unknown} belum berstatus` : ""}. Persentase hanya dari shift yang punya status.` },
    { tag: "03 · Di balik layanan", title: "Waktu di dapur", value: number.format(Math.floor(s.minutes / 60)), unit: `jam ${s.minutes % 60} menit`, detail: `${s.complete} dari ${s.shifts} shift punya catatan masuk dan pulang yang valid. Durasi yang belum lengkap tidak dijumlahkan.` },
    { tag: "04 · Konsistensi", title: "Rekor dan bulan tersibuk", value: number.format(s.longest), unit: "shift tepat waktu beruntun", detail: `Dihitung dari urutan shift tercatat. Bulan tersibuk: ${months.slice(0, 2).join(", ")}${months.length > 2 ? ` dan ${months.length - 2} lainnya` : ""} (${s.peak} shift).` },
    { tag: "05 · Posisi pribadi", title: "Peringkat absensimu", value: ranking ? `#${ranking.rank}` : "—", unit: ranking ? `dari ${ranking.total} peserta` : "belum ditampilkan", detail: ranking ? `Skor ${number.format(ranking.score)}/100. Periode resmi dapur: ${date(ranking.from)}–${date(ranking.to)}. Tidak berubah saat filter rangkuman diganti.` : "Posisi muncul jika admin sudah menerbitkan periode peringkat dan akunmu masuk dalam papan peringkat." },
  ];
  const current = slides[active];
  return (
    <section aria-label="Djati Wrapped" className="space-y-3">
      <div className="flex gap-1.5" aria-label="Navigasi bab">
        {slides.map((slide, i) => (
          <button key={slide.tag} type="button" onClick={() => setActive(i)} aria-current={active === i ? "step" : undefined}
            aria-label={slide.tag} className="group flex min-h-11 min-w-0 flex-1 items-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300">
            <span className={`h-1.5 w-full rounded-full ${i <= active ? "bg-emerald-300" : "bg-white/20 group-hover:bg-white/40"}`} />
          </button>
        ))}
      </div>
      <article aria-live="polite" className={`relative isolate min-h-[340px] overflow-hidden rounded-[2rem] p-6 sm:p-9 ${tones[active]} motion-safe:transition-colors`}>
        <div className="pointer-events-none absolute -right-16 -top-16 -z-10 h-60 w-60 rotate-12 rounded-[3rem] border-[28px] border-black/10" aria-hidden="true" />
        <p className="text-xs font-black uppercase tracking-[.18em]">{current.tag} · {period}</p>
        <h1 className="mt-5 max-w-lg text-3xl font-black leading-tight sm:text-5xl">{current.title}</h1>
        <p className="mt-7 break-words text-6xl font-black leading-none tracking-tighter tabular-nums sm:text-7xl">{current.value}</p>
        <p className="mt-1 text-xl font-bold">{current.unit}</p>
        <p className="mt-5 max-w-md text-sm font-semibold leading-relaxed">{current.detail}</p>
      </article>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => setActive((i) => Math.max(0, i - 1))} disabled={active === 0} className="min-h-11 rounded-full border border-white/15 px-4 text-sm font-bold disabled:opacity-40">← Kembali</button>
        <span className="whitespace-nowrap text-xs text-slate-300">{active + 1} / {slides.length}</span>
        <button type="button" onClick={() => setActive((i) => (i + 1) % slides.length)} className="min-h-11 rounded-full bg-emerald-300 px-4 text-sm font-black text-slate-950">{active === slides.length - 1 ? "Ulangi" : "Lanjut →"}</button>
      </div>
      <p className="text-center text-xs text-slate-400">Pribadi · hanya kamu yang melihat rangkuman ini. Peringkat ini berdasarkan absensi, bukan penilaian mutu kerja.</p>
    </section>
  );
}
