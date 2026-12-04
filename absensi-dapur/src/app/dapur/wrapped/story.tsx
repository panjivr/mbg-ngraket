"use client";

import Image from "next/image";
import { useRef, useState, type ReactNode } from "react";
import type { summarizeAttendance } from "@/lib/wrapped";
import styles from "./story.module.css";

type Props = {
  period: string;
  summary: ReturnType<typeof summarizeAttendance>;
  ranking: { rank: number; total: number; score: number; from: string; to: string } | null;
};
type Slide = { label: string; eyebrow: string; title: string; value?: string; unit?: string; content: ReactNode; theme: string };
const n = new Intl.NumberFormat("id-ID");
const shortMonth = new Intl.DateTimeFormat("id-ID", { month: "short", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const at = (iso: string) => new Date(iso + "T00:00:00Z");
const dur = (v: number | null) => v === null ? "—" : `${n.format(Math.floor(v / 60))} j ${v % 60} m`;
const names = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];

function Stat({ title, value }: { title: string; value: ReactNode }) {
  return <div className="min-w-0 rounded-2xl border border-black/20 bg-white/25 px-3 py-3">
    <span className="block text-xs font-semibold">{title}</span>
    <strong className="mt-1 block break-words text-xl font-black">{value}</strong>
  </div>;
}

function Bars({ values }: { values: { key: string; label: string; hint: string; count: number }[] }) {
  const max = Math.max(1, ...values.map((m) => m.count));
  return <ol className="mt-4 flex items-end gap-1.5 sm:gap-2" aria-label="Grafik jumlah shift">
    {values.map(({ key, label, hint, count }) => (
      <li key={key} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${hint}: ${count} shift`} aria-label={`${hint}: ${count} shift`}>
        <span className="text-[10px] font-black tabular-nums" aria-hidden="true">{count}</span>
        <span aria-hidden="true" className="w-full max-w-9 rounded-t-md bg-slate-950/80" style={{ height: `${Math.max(2, Math.round(count / max * 55))}px`, opacity: count === 0 ? 0.25 : 1 }} />
        <span className="w-full truncate text-center text-[9px] font-bold sm:text-[10px]" aria-hidden="true">{label}</span>
      </li>
    ))}
  </ol>;
}

export default function WrappedStory({ period, summary: s, ranking }: Props) {
  const [active, setActive] = useState(0);
  const [downloadMessage, setDownloadMessage] = useState("");
  const touch = useRef<{ x: number; y: number } | null>(null);
  if (!s.shifts) return (
    <section className="rounded-[2rem] border border-emerald-300/25 bg-emerald-300/10 p-7">
      <Image src="/bgn-logo.webp" alt="Logo Badan Gizi Nasional" width={48} height={48} className="mb-3 h-12 w-12 rounded-xl bg-white p-1 object-contain" />
      <p className="text-xs font-black uppercase tracking-[.22em] text-emerald-300">MBG Wrapped · {period}</p>
      <h1 className="mt-4 text-3xl font-black">Ceritamu baru mulai.</h1>
      <p className="mt-3 text-slate-300">Belum ada absen masuk yang tercatat pada periode ini.</p>
    </section>
  );
  const known = s.onTime + s.late;
  const months = s.peakMonths.map((m) => month.format(at(m + "-01")));
  const peakWeek = Math.max(...s.weekdays);
  const rankedTop = ranking && ranking.total >= 10 ? Math.ceil(ranking.rank / ranking.total * 100) : null;
  const topArrival = Math.max(...s.arrival.map((b) => b.count));
  const achievements = [
    s.longest >= 5 ? { label: "Ritme Konsisten", note: "5+ shift tepat waktu beruntun" } : null,
    known >= 10 && s.rate === 100 ? { label: "Tepat Terus", note: "100% tepat dari ≥10 shift berstatus" } : null,
    s.shifts >= 10 && s.completeRate === 100 ? { label: "Tuntas Sampai Pulang", note: "10+ shift dengan catatan lengkap" } : null,
    s.days >= 50 ? { label: "50 Hari Berkarya", note: "Hadir pada sedikitnya 50 tanggal kerja" } : null,
    s.trend && s.trend.recent > s.trend.early ? { label: "Makin Tepat", note: "Ketepatan naik di rangkaian terbaru" } : null,
  ].filter((v) => v !== null);
  const download = async () => {
    try {
      const c = document.createElement("canvas"); c.width = 1080; c.height = 1080;
      const ctx = c.getContext("2d"); if (!ctx) throw new Error("canvas");
      ctx.fillStyle = "#a7f3d0"; ctx.fillRect(0, 0, 1080, 1080);
      ctx.fillStyle = "#0f172a"; ctx.beginPath(); ctx.arc(1010, 50, 280, 0, Math.PI * 2); ctx.fill();
      const logo = new window.Image(); logo.src = "/bgn-logo.webp"; await logo.decode();
      const scale = 112 / Math.max(logo.naturalWidth, logo.naturalHeight);
      ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.roundRect(834, 48, 166, 166, 30); ctx.fill();
      ctx.drawImage(logo, 917 - logo.naturalWidth * scale / 2, 131 - logo.naturalHeight * scale / 2, logo.naturalWidth * scale, logo.naturalHeight * scale);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 31px system-ui"; ctx.fillText("MBG · REKAP ABSENSI", 76, 110);
      ctx.font = "900 112px system-ui"; ctx.fillText("MBG", 70, 295); ctx.fillText("Wrapped", 70, 408);
      ctx.font = "bold 46px system-ui"; ctx.fillText(period, 79, 493);
      ctx.font = "900 84px system-ui"; ctx.fillText(n.format(s.shifts), 78, 665); ctx.fillText(n.format(s.days), 560, 665);
      ctx.font = "bold 30px system-ui"; ctx.fillText("shift tercatat", 82, 718); ctx.fillText("tanggal kerja", 565, 718);
      ctx.fillStyle = "#0f172a"; ctx.fillRect(80, 835, 920, 3);
      ctx.font = "bold 34px system-ui"; ctx.fillText("Satu shift, satu kontribusi.", 80, 915);
      ctx.font = "25px system-ui"; ctx.fillText("Tanpa nama, lokasi, atau peringkat.", 80, 969);
      c.toBlob((blob) => {
        if (!blob) { setDownloadMessage("Gambar gagal dibuat."); return; }
        const url = URL.createObjectURL(blob); const a = document.createElement("a");
        a.href = url; a.download = `mbg-wrapped-${period.toLowerCase().replaceAll(" ", "-")}.png`;
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setDownloadMessage("Kartu siap disimpan. Tidak dikirim ke mana pun.");
      }, "image/png");
    } catch { setDownloadMessage("Gambar gagal dibuat di browser ini."); }
  };

  const slides: Slide[] = [
    { label:"Pembuka", eyebrow:"Volume 01", title:"MBG Wrapped", value:n.format(s.shifts), unit:"shift tercatat",
      theme:"bg-emerald-300", content:<><p>Di balik setiap shift, ada kontribusimu. Yuk, lihat cerita absensimu.</p><p className="mt-3">{s.first && s.last ? `${day.format(at(s.first))} – ${day.format(at(s.last))}` : ""}</p></> },
    { label:"Kehadiran", eyebrow:"Jejakmu", title:"Hari-hari kamu hadir", value:n.format(s.days), unit:"tanggal kerja berbeda",
      theme:"bg-cyan-200", content:<><div className="grid grid-cols-2 gap-2"><Stat title="Total shift" value={s.shifts} /><Stat title="Catatan lengkap" value={`${s.complete}/${s.shifts}`} /></div><p className="mt-3">Shift malam dihitung pada tanggal kerja shift, bukan tanggal pulangnya.</p></> },
    { label:"Ketepatan waktu", eyebrow:"Tepat atau telat", title:"Ritme datangmu", value:s.rate === null ? "—" : `${s.rate}%`, unit:"ketepatan waktu",
      theme:"bg-violet-300", content:<><div className="grid grid-cols-2 gap-2"><Stat title="Tepat waktu" value={`${s.onTime} kali`} /><Stat title="Terlambat" value={`${s.late} kali`} /></div><p className="mt-3">Dari {known} shift berstatus{s.unknown ? `; ${s.unknown} belum berstatus dan tidak dihitung dalam persentase` : ""}.</p></> },
    { label:"Durasi", eyebrow:"Di balik layanan", title:"Waktu yang tercatat", value:s.complete ? n.format(Math.floor(s.minutes / 60)) : "—", unit:s.complete ? `jam ${s.minutes % 60} menit` : "belum ada durasi valid",
      theme:"bg-amber-200", content:<><div className="grid grid-cols-2 gap-2"><Stat title="Rata-rata per shift lengkap" value={dur(s.averageMinutes)} /><Stat title="Shift tercatat terlama" value={dur(s.complete ? s.longestMinutes : null)} /></div><p className="mt-3">Berdasarkan selisih absen masuk dan pulang. Bukan perhitungan payroll.</p></> },
    { label:"Jam dan hari", eyebrow:"Pola kerja", title:"Kapan paling sering tercatat?",
      theme:"bg-sky-300", content:<><p>Tanggal kerja terbanyak: <strong>{names.filter((_, i) => s.weekdays[i] === peakWeek).join(", ")}</strong>.</p><Bars values={s.weekdays.map((count, i)=>({key:names[i],label:names[i],hint:names[i],count}))}/>
      <p className="mt-4">Rentang jam masuk terbanyak (jam lokal):</p><div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{s.arrival.map((a)=><Stat key={a.label} title={a.label} value={a.count > 0 && a.count === topArrival ? <>{a.count} <span aria-label="terbanyak">✦</span></> : a.count}/>)}</div></> },
    { label:"Perjalanan bulanan", eyebrow:"Dari bulan ke bulan", title:"Bulan paling padat",
      value:n.format(s.peak), unit:"shift di bulan tersibuk", theme:"bg-pink-300",
      content:<><p>{months.slice(0, 2).join(" & ")}{months.length > 2 ? ` +${months.length - 2} bulan lain` : ""}.</p>
      <Bars values={s.timeline.map((m)=>({key:m.month,label:shortMonth.format(at(m.month+"-01")),hint:month.format(at(m.month+"-01")),count:m.count}))}/><p className="mt-2 text-xs">Grafik hingga 12 bulan terakhir dalam periode ini.</p></> },
    { label:"Rekor dan tren", eyebrow:"Progress pribadi", title:"Lihat kamu berkembang", value:n.format(s.longest), unit:"rekor shift tepat beruntun", theme:"bg-lime-300",
      content:<><p>Saat ini: {s.streak} shift tepat beruntun, berdasarkan urutan shift tercatat.</p>
      {s.trend ? <><div className="mt-3 grid grid-cols-2 gap-2"><Stat title={`${s.trend.size} shift berstatus pertama`} value={`${s.trend.early}%`}/><Stat title={`${s.trend.size} shift berstatus terbaru`} value={`${s.trend.recent}%`}/></div>
      <p className="mt-3">{s.trend.recent === s.trend.early ? "Tingkat ketepatan sama." : `${s.trend.recent > s.trend.early ? "Naik" : "Turun"} ${Math.abs(s.trend.recent - s.trend.early)} poin persentase.`}</p></> :
      <p className="mt-3">Tren awal vs terbaru muncul setelah ada 10 shift berstatus.</p>}</> },
    { label:"Pencapaian", eyebrow:"Lencana pribadi", title:"Yang patut dirayakan", theme:"bg-orange-200",
      content:achievements.length ? <ul className="grid gap-2 sm:grid-cols-2">{achievements.map(a=><li key={a.label} className="rounded-xl border border-black/20 bg-white/30 p-3"><strong>✦ {a.label}</strong><span className="mt-1 block text-xs">{a.note}</span></li>)}</ul> : <p>Belum ada lencana di periode ini. Target pertama: lima shift tepat waktu beruntun.</p> },
    { label:"Peringkat saya", eyebrow:"Posisi pribadi", title:"Peringkat absensimu", value:ranking ? `#${ranking.rank}` : "—", unit:ranking ? `dari ${ranking.total} peserta` : "belum ditampilkan", theme:"bg-fuchsia-300",
      content:ranking ? <><div className="grid grid-cols-2 gap-2"><Stat title="Skor resmi" value={`${n.format(ranking.score)}/100`} />{rankedTop !== null && <Stat title="Kelompok peringkat" value={`Top ${rankedTop}%`}/>}</div>
      <p className="mt-3">Periode resmi dapur: {day.format(at(ranking.from))} – {day.format(at(ranking.to))}. Tidak berubah saat filter rangkuman diganti.</p></> : <p>Posisi muncul jika admin menerbitkan periode resmi dan akunmu masuk papan peringkat.</p> },
    { label:"Kartu penutup", eyebrow:"Sampai shift berikutnya", title:"Satu shift, satu kontribusi.", value:n.format(s.shifts), unit:"shift yang jadi bagian ceritamu", theme:"bg-emerald-300",
      content:<><p>Simpan kartu ringkas tanpa nama, lokasi, atau peringkat. Tidak dibagikan otomatis.</p><button type="button" onClick={download} className="mt-4 min-h-11 rounded-full bg-slate-950 px-5 text-white">Unduh kartu PNG ↓</button>
      {downloadMessage && <p role="status" className="mt-2">{downloadMessage}</p>}</> },
  ];
  const current = slides[active];
  const move = (i: number) => setActive((v) => Math.max(0, Math.min(slides.length - 1, v + i)));
  return (
    <section aria-label="MBG Wrapped" className="space-y-3"
      onKeyDown={(e) => { if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return; if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); move(e.key === "ArrowRight" ? 1 : -1); } }}>
      <div className="flex gap-1" aria-label="Navigasi bab">
        {slides.map((slide, i) => (
          <button key={slide.label} type="button" onClick={() => setActive(i)} aria-current={active === i ? "step" : undefined}
            aria-label={`${i + 1}. ${slide.label}`} className="group flex min-h-11 min-w-0 flex-1 items-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-300">
            <span className={`h-1.5 w-full rounded-full ${i <= active ? "bg-emerald-300" : "bg-white/20 group-hover:bg-white/40"}`} />
          </button>
        ))}
      </div>
      <p className="sr-only" role="status">Bab {active + 1} dari {slides.length}: {current.label}.</p>
      <article key={active} className={`${styles.chapter} ${current.theme} relative isolate min-h-[385px] overflow-hidden rounded-[2rem] p-5 text-slate-950 sm:p-9`}
        onTouchStart={(e) => { if(e.touches.length === 1) touch.current = { x:e.touches[0].clientX, y:e.touches[0].clientY }; }}
        onTouchCancel={() => { touch.current = null; }}
        onTouchEnd={(e) => { const start=touch.current; touch.current=null; const t=e.changedTouches[0]; if(!start || !t) return; const dx=t.clientX-start.x,dy=t.clientY-start.y; if(Math.abs(dx)>55 && Math.abs(dx)>Math.abs(dy)*1.4) move(dx<0 ? 1 : -1); }}>
        <div className={`${styles.pattern} pointer-events-none absolute -right-10 -top-20 -z-10 h-64 w-64 rotate-12 rounded-[4rem] border-[20px] border-slate-950/15 text-slate-950/20`} aria-hidden="true" />
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] font-black uppercase tracking-[.18em]">{current.eyebrow} · {period}</p>
          <Image src="/bgn-logo.webp" alt="Logo Badan Gizi Nasional" width={52} height={52}
            className="h-12 w-12 shrink-0 rounded-2xl bg-white p-1.5 object-contain shadow-sm" />
        </div>
        <h1 className="mt-4 max-w-lg text-3xl font-black leading-tight sm:text-5xl">{current.title}</h1>
        {current.value && <><p className="mt-4 break-words text-6xl font-black leading-none tracking-tighter tabular-nums sm:text-7xl">{current.value}</p><p className="mt-1 font-bold sm:text-xl">{current.unit}</p></>}
        <div className="mt-4 text-sm font-semibold leading-relaxed">{current.content}</div>
      </article>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => move(-1)} disabled={active === 0} className="min-h-11 rounded-full border border-white/15 px-4 text-sm font-bold disabled:opacity-40">← Kembali</button>
        <span className="whitespace-nowrap text-xs text-slate-300">{active + 1} / {slides.length}</span>
        <button type="button" onClick={() => active === slides.length - 1 ? setActive(0) : move(1)} className="min-h-11 rounded-full bg-emerald-300 px-4 text-sm font-black text-slate-950">{active === slides.length - 1 ? "Ulangi" : "Lanjut →"}</button>
      </div>
      <details className="rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-300">
        <summary className="min-h-9 cursor-pointer py-2 font-bold">Pilih bab</summary>
        <div className="mt-1 grid grid-cols-2 gap-1.5">
          {slides.map((slide, i) => <button key={slide.label} type="button" onClick={() => setActive(i)} aria-current={active === i ? "step" : undefined}
            className={`min-h-11 rounded-lg p-2 text-left font-semibold ${active === i ? "bg-emerald-300 text-slate-950" : "bg-white/5"}`}>{i + 1}. {slide.label}</button>)}
        </div>
      </details>
      <details className="rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-300">
        <summary className="min-h-9 cursor-pointer py-2 font-bold">Lihat angka per bulan</summary>
        <table className="my-2 w-full text-right">
          <caption className="sr-only">Ringkasan absensi bulanan sampai 12 bulan terakhir</caption>
          <thead><tr className="border-b border-white/15"><th scope="col" className="py-2 text-left">Bulan</th><th scope="col">Shift</th><th scope="col">Tepat</th><th scope="col">Telat</th></tr></thead>
          <tbody>{s.timeline.map((m) => <tr key={m.month} className="border-b border-white/5">
            <th scope="row" className="py-2 text-left font-medium">{month.format(at(m.month+"-01"))}</th>
            <td>{m.count}</td><td>{m.onTime}</td><td>{m.late}</td>
          </tr>)}</tbody>
        </table>
        <p>Shift tanpa status termasuk di total, tapi tidak di kolom tepat atau telat.</p>
      </details>
      <details className="rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-300">
        <summary className="min-h-9 cursor-pointer py-2 font-bold">Bagaimana hitungannya?</summary>
        <p className="mb-2 mt-1 leading-relaxed">Berdasarkan absensi akunmu, bukan penilaian mutu kerja. Shift tanpa absen masuk tidak dianggap alfa. Izin dan gaji tidak disimpulkan. Jam masuk menggunakan zona waktu unit. Peringkat hanya untuk periode resmi dan tidak mencantumkan data rekan kerja di sini.</p>
      </details>
    </section>
  );
}
