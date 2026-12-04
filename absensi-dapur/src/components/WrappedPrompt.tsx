"use client";
import Link from "next/link";
import { useEffect, useState } from "react";

const endpoint = "/api/me/wrapped-prompt";
async function save() {
  const r = await fetch(endpoint, {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({dismissed:true}), keepalive:true,
  });
  return r.ok;
}

export default function WrappedPrompt({uid}:{uid:number}) {
  const [show, setShow] = useState(false);
  const key = `mbg-wrapped-prompt:${uid}`;
  useEffect(()=>{
    let live = true;
    let cached: string | null = null;
    try { cached=localStorage.getItem(key); } catch {}
    if(cached){
      if(cached==="pending") void save().then(ok=>{if(ok)try{localStorage.setItem(key,"seen");}catch{}}).catch(()=>{});
      return;
    }
    void fetch(endpoint,{cache:"no-store"}).then(r=>r.ok?r.json():null).then(data=>{
      if(live && data?.show===true) setShow(true);
    }).catch(()=>{});
    return ()=>{live=false;};
  },[key]);

  function dismiss() {
    setShow(false);
    try { localStorage.setItem(key,"pending"); } catch {}
    void save().then(ok=>{if(ok)try{localStorage.setItem(key,"seen");}catch{}}).catch(()=>{});
  }
  if(!show) return null;
  return <aside aria-label="Pengingat MBG Wrapped" className="rounded-2xl border border-emerald-200 bg-emerald-300 p-4 text-slate-950 shadow-lg" role="region">
    <p className="text-xs font-black uppercase tracking-widest">✦ Rekap pribadi</p>
    <h2 className="mt-1 text-xl font-black">MBG Wrapped sudah siap!</h2>
    <p className="mt-1 text-sm">Lihat perjalanan absensimu. Kamu tetap bisa absen seperti biasa.</p>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Link href="/dapur/wrapped" onClick={dismiss} prefetch={false} className="inline-flex min-h-11 items-center rounded-full bg-slate-950 px-4 text-sm font-bold text-white">Lihat MBG Wrapped</Link>
      <button type="button" onClick={dismiss} className="min-h-11 rounded-full border border-slate-950/30 px-3 text-xs font-bold">Jangan tampilkan lagi</button>
    </div>
  </aside>;
}
