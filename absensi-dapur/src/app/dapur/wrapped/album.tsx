"use client";

import { useEffect, useState } from "react";
import Image from "next/image";

export type Photo = { key:string; date:string; kind:"masuk"|"pulang"; image:string };
type Result = { photos:Photo[]; error?:boolean } | null;
const day = new Intl.DateTimeFormat("id-ID",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});

export function useWrappedAlbum(enabled:boolean, all:boolean) {
  const [result,setResult]=useState<Result>(null);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!enabled || result) return;
    const controller=new AbortController();
    fetch(`/api/me/wrapped-album?periode=${all?"semua":"tahun"}`,{cache:"no-store",signal:controller.signal})
      .then(async res=>{if(!res.ok) throw Error("album");return await res.json() as {photos:Photo[]};})
      .then(data=>{
        if(!controller.signal.aborted) setResult({photos:(data.photos || []).filter(p=>/^data:image\/(jpeg|png|webp);base64,/.test(p.image))});
      }).catch(()=>{if(!controller.signal.aborted) setResult({photos:[],error:true});});
    return ()=>controller.abort();
  },[enabled,all,result,retry]);
  return {result, retry:()=>{setResult(null);setRetry(v=>v+1);}};
}

export function AlbumGrid({photos}:{photos:Photo[]}) {
  return <ul className="grid grid-cols-2 gap-2.5" aria-label="Foto absensi pilihan">
    {photos.map(p=><li key={p.key} className="overflow-hidden rounded-xl border border-slate-950/25 bg-white/40">
      <div className="relative aspect-square w-full bg-slate-950/10">
        <Image unoptimized loading="eager" fill src={p.image} alt={`Foto absen ${p.kind}`} className="object-cover" />
      </div>
      <div className="p-2 text-sm leading-snug">
        <p className="font-black">Absen {p.kind}</p>
        <p>{day.format(new Date(p.date+"T00:00:00Z"))}</p>
      </div>
    </li>)}
  </ul>;
}
