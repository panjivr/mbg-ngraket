"use client";

import Image from "next/image";
import Link from "next/link";
import ShareCard from "./share-card";
import { AlbumGrid, useWrappedAlbum } from "./album";
import { useRef, useState, type ReactNode } from "react";
import type { summarizeAttendance } from "@/lib/wrapped";
import styles from "./story.module.css";

type Props = {
  period: string;
  year: string;
  all: boolean;
  sppgName: string;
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
    <span className="block text-sm font-semibold">{title}</span>
    <strong className="mt-1 block break-words text-xl font-black">{value}</strong>
  </div>;
}

function Bars({ values }: { values: { key: string; label: string; hint: string; count: number }[] }) {
  const max = Math.max(1, ...values.map((m) => m.count));
  return <ol className="mt-4 flex items-end gap-1.5 sm:gap-2" aria-label="Grafik jumlah shift">
    {values.map(({ key, label, hint, count }) => (
      <li key={key} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${hint}: ${count} shift`} aria-label={`${hint}: ${count} shift`}>
        <span className="text-xs font-black tabular-nums" aria-hidden="true">{count}</span>
        <span aria-hidden="true" className="w-full max-w-9 rounded-t-md bg-slate-950/80" style={{ height: `${Math.max(2, Math.round(count / max * 55))}px`, opacity: count === 0 ? 0.25 : 1 }} />
        <span className="w-full truncate text-center text-[10px] font-bold sm:text-xs" aria-hidden="true">{label}</span>
      </li>
    ))}
  </ol>;
}

function CardBody({slide, period, sppgName, position, children}:{slide:Slide;period:string;sppgName:string;position:string;children?:ReactNode}) {
  return <div className={`relative isolate overflow-hidden rounded-[1.5rem] ${slide.theme} p-4 text-slate-950`}>
    <div className={`${styles.pattern} pointer-events-none absolute -right-10 -top-20 -z-10 h-60 w-60 rotate-12 rounded-[4rem] border-[20px] border-slate-950/15 text-slate-950/20`} aria-hidden="true" />
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="break-words text-base font-black">{sppgName}</p>
        <p className="mt-1 text-sm font-bold">MBG Wrapped · {period}</p>
      </div>
      <Image unoptimized loading="eager" src="/bgn-logo.webp" alt="Logo Badan Gizi Nasional" width={52} height={52}
        className="h-12 w-12 shrink-0 rounded-xl bg-white p-1.5 object-contain" />
    </div>
    <p className="mt-4 text-sm font-bold">{position} · {slide.eyebrow}</p>
    <h1 tabIndex={-1} className="mt-1 break-words text-[1.9rem] font-black leading-tight">{slide.title}</h1>
    {slide.value && <><p className="mt-4 break-words text-5xl font-black leading-none tracking-tight tabular-nums">{slide.value}</p><p className="mt-1 text-lg font-bold">{slide.unit}</p></>}
    <div className="mt-4 text-base font-semibold leading-relaxed">{slide.content}</div>
    {children}
  </div>;
}
export default function WrappedStory({ period, year, all, sppgName, summary: s, ranking }: Props) {
  const [active, setActive] = useState(0);
  const [photoConsent, setPhotoConsent] = useState(false);
  const shareSource = useRef<HTMLDivElement>(null);
  const visibleCard = useRef<HTMLDivElement>(null);
  const isAlbum = active === 15;
  const album = useWrappedAlbum(isAlbum, all);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const toolbar = <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
    <Link href="/dapur" className="wrapped-secondary">Kembali ke Absen</Link>
    <nav aria-label="Periode rangkuman" className="flex flex-wrap gap-1">
      <Link href="/dapur/wrapped" aria-current={!all ? "page" : undefined} className={`wrapped-secondary ${!all ? "wrapped-selected" : ""}`}>{year}</Link>
      <Link href="/dapur/wrapped?periode=semua" aria-current={all ? "page" : undefined} className={`wrapped-secondary ${all ? "wrapped-selected" : ""}`}>Semua waktu</Link>
    </nav>
  </div>;
  if (!s.shifts) return (
    <section data-wrapped-focus className="rounded-[2rem] border border-emerald-300/25 bg-emerald-300 p-5 text-slate-950">
      {toolbar}
      <p className="my-3 break-words text-sm font-black">{sppgName}</p>
      <Image src="/bgn-logo.webp" alt="Logo Badan Gizi Nasional" width={48} height={48} className="mb-3 h-12 w-12 rounded-xl bg-white p-1 object-contain" />
      <p className="text-xs font-black uppercase tracking-[.22em]">MBG Wrapped · {period}</p>
      <h1 className="mt-4 text-3xl font-black">Ceritamu baru mulai.</h1>
      <p className="mt-3">Belum ada absen masuk yang tercatat pada periode ini.</p>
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
  const quietLabel = names.filter((_, i) => s.weekdays[i] === peakWeek).join(", ");
  const arrivalLabel = topArrival > 0 ? s.arrival.filter((a) => a.count === topArrival).map(a => a.label).join(", ") : "Belum ada data";
  const activeMonths = s.activeMonths;
  const latest = s.timeline.filter(m=>m.count>0).slice(-3).reverse();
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
    { label:"Pencapaian", eyebrow:"Lencana pribadi", title:"Yang patut dirayakan", value:String(achievements.length), unit:"lencana pribadi", theme:"bg-orange-200",
      content:achievements.length ? <ul className="grid gap-2 sm:grid-cols-2">{achievements.map(a=><li key={a.label} className="rounded-xl border border-black/20 bg-white/30 p-3"><strong>✦ {a.label}</strong><span className="mt-1 block text-xs">{a.note}</span></li>)}</ul> : <p>Belum ada lencana di periode ini. Target pertama: lima shift tepat waktu beruntun.</p> },
    { label:"Peringkat saya", eyebrow:"Posisi pribadi", title:"Peringkat absensimu", value:ranking ? `#${ranking.rank}` : "—", unit:ranking ? `dari ${ranking.total} peserta` : "belum ditampilkan", theme:"bg-fuchsia-300",
      content:ranking ? <><div className="grid grid-cols-2 gap-2"><Stat title="Skor resmi" value={`${n.format(ranking.score)}/100`} />{rankedTop !== null && <Stat title="Kelompok peringkat" value={`Top ${rankedTop}%`}/>}</div>
      <p className="mt-3">Periode resmi dapur: {day.format(at(ranking.from))} – {day.format(at(ranking.to))}. Tidak berubah saat filter rangkuman diganti.</p></> : <p>Posisi muncul jika admin menerbitkan periode resmi dan akunmu masuk papan peringkat.</p> },
    { label:"Catatan lengkap", eyebrow:"Masuk dan pulang", title:"Sampai selesai", value:`${s.completeRate ?? 0}%`, unit:"shift dengan catatan lengkap", theme:"bg-cyan-200",

      content:<><div className="grid grid-cols-2 gap-2"><Stat title="Lengkap" value={s.complete} /><Stat title="Belum lengkap" value={s.shifts-s.complete} /></div><p className="mt-3">Shift yang masih berlangsung bisa termasuk belum lengkap.</p></> },
    { label:"Jam andalan", eyebrow:"Jam masuk lokal", title:"Rentang jam andalanmu", value:String(topArrival), unit:"shift di rentang teratas", theme:"bg-violet-300",
      content:<><p>{arrivalLabel}</p><Bars values={s.arrival.map(a=>({key:a.label,label:a.label,hint:a.label,count:a.count}))}/></> },
    { label:"Jejak kalender", eyebrow:"Dari bulan ke bulan", title:"Bulan dengan kehadiran", value:String(activeMonths), unit:"bulan aktif", theme:"bg-amber-200",
      content:<><p>Satu bulan aktif berarti memiliki sedikitnya satu shift tercatat.</p>{latest.length > 0 && <div className="mt-3 grid gap-2">{latest.map(m=><Stat key={m.month} title={month.format(at(m.month+"-01"))} value={`${m.count} shift · ${m.late} telat`}/>)}</div>}</> },
    { label:"Sorotan telat", eyebrow:"Bahan refleksi", title:"Keterlambatan per bulan", value:String(s.late), unit:"keterlambatan pada periode ini", theme:"bg-pink-300",

      content:<><Bars values={s.timeline.map(m=>({key:m.month,label:shortMonth.format(at(m.month+"-01")),hint:month.format(at(m.month+"-01")),count:m.late}))}/><p className="mt-3">Grafik hingga 12 bulan terakhir dalam periode ini. Shift tanpa status tidak dianggap terlambat.</p></> },
    { label:"Shift lengkap terlama", eyebrow:"Catatan durasi", title:"Shift terlama tercatat", value:dur(s.complete ? s.longestMinutes : null), unit:"durasi masuk hingga pulang", theme:"bg-lime-300",
      content:<p>Rata-rata shift lengkap: {dur(s.averageMinutes)}. Angka ini bukan perhitungan lembur atau gaji.</p> },
    { label:"Absen pertama dan terakhir", eyebrow:"Rentang perjalanan", title:"Awal dan akhir catatan", value:String(s.days), unit:"tanggal kerja berbeda", theme:"bg-sky-300",
      content:<div className="grid grid-cols-2 gap-2"><Stat title="Pertama tercatat" value={s.first ? day.format(at(s.first)) : "—"}/><Stat title="Terakhir tercatat" value={s.last ? day.format(at(s.last)) : "—"}/></div> },
    { label:"Album foto", eyebrow:"Kenangan dari dapur", title:"Album Absensi", theme:"bg-orange-200",
      content:<>{album.result?.photos.length ? <AlbumGrid photos={album.result.photos} /> :
        <p>{album.result?.error ? "Foto belum bisa dimuat." : album.result ? "Belum ada foto absensi pada periode ini." : "Sedang menyiapkan foto absensi…"}</p>}</> },
    { label:"Kartu penutup", eyebrow:"Sampai shift berikutnya", title:"Rangkuman selesai!", value:n.format(s.shifts), unit:"shift yang jadi bagian ceritamu", theme:"bg-emerald-300",
      content:<p>Terima kasih sudah melihat perjalanan absensimu.</p> },
  ];
  const current = slides[active];
  const choose = (i:number) => {
    if (i === active) return;
    setPhotoConsent(false);
    setActive(i);
    requestAnimationFrame(() => {
      const heading = visibleCard.current?.querySelector("h1");
      heading?.focus({preventScroll:true});
      visibleCard.current?.closest("article")?.scrollIntoView({block:"start"});
    });
  };
  const move = (i: number) => choose(Math.max(0, Math.min(slides.length - 1, active + i)));
  const isLast = active === slides.length - 1;
  const canPrepare = !isAlbum || (!!album.result?.photos.length && photoConsent);
  const face = {slide:current,period,sppgName,position:`Kartu ${active+1} dari ${slides.length}`};
  return (
    <section data-wrapped-focus aria-label="MBG Wrapped"
      onKeyDown={(e) => { if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return; if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); move(e.key === "ArrowRight" ? 1 : -1); } }}>
      <p className="sr-only" role="status">Kartu {active + 1} dari {slides.length}: {current.label}.</p>
      <article key={active} className={`${styles.chapter} ${current.theme} relative isolate overflow-hidden rounded-[2rem] p-3 text-slate-950 sm:p-5`}
        onTouchStart={(e) => { if(e.touches.length === 1) touch.current = { x:e.touches[0].clientX, y:e.touches[0].clientY }; }}
        onTouchCancel={() => { touch.current = null; }}
        onTouchEnd={(e) => { const start=touch.current; touch.current=null; const t=e.changedTouches[0]; if(!start || !t) return; const dx=t.clientX-start.x,dy=t.clientY-start.y; if(Math.abs(dx)>55 && Math.abs(dx)>Math.abs(dy)*1.4) move(dx<0 ? 1 : -1); }}>
        {toolbar}
        <div ref={visibleCard}><CardBody {...face} /></div>
        {!isLast && <div className="grid grid-cols-1 gap-2 px-2 pb-2 sm:grid-cols-2">
          <button type="button" onClick={() => move(1)} className="wrapped-primary">
            {active === 0 ? "Mulai melihat" : "Kartu berikutnya"}
          </button>
          {active > 0 && <button type="button" onClick={()=>move(-1)} className="wrapped-secondary">Kartu sebelumnya</button>}
        </div>}
        <div className="space-y-2 border-t border-slate-950/25 px-2 pt-3">
          {isAlbum && album.result?.error && <button type="button" onClick={album.retry} className="wrapped-secondary w-full">Muat ulang foto</button>}
          {isAlbum && !!album.result?.photos.length && !photoConsent && <div className="rounded-xl border-2 border-slate-950/35 bg-white/55 p-3">
            <p className="mb-2 text-base font-semibold">Kartu ini berisi wajah dan tanggal absensi. Bagikan hanya jika kamu nyaman dan orang lain yang terlihat setuju.</p>
            <button type="button" onClick={()=>setPhotoConsent(true)} className="wrapped-secondary w-full">Sertakan foto di gambar Story</button>
          </div>}
          {canPrepare && <>
            <div className="fixed left-[-10000px] top-0 w-[360px] overflow-hidden" aria-hidden="true" inert>
              <div ref={shareSource} data-story-render className={`w-[360px] ${current.theme} rounded-[1.5rem]`}>
                <CardBody {...face} />
              </div>
            </div>
            <ShareCard source={shareSource} index={active+1} photo={isAlbum} />
          </>}
          {isLast && <div className="pt-2">
            <Link href="/dapur" prefetch={false} className="wrapped-primary w-full flex-col gap-1" style={{minHeight:"4.75rem"}}>
              <span className="text-2xl font-black tracking-wider">FINISH</span>
              <span className="text-base font-semibold">Kembali ke dasbor utama</span>
            </Link>
            <button type="button" onClick={()=>move(-1)} className="wrapped-secondary mt-2 w-full">Kartu sebelumnya</button>
          </div>}
        </div>
      </article>
    </section>
  );
}
