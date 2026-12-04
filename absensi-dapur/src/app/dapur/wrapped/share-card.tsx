"use client";

import { useEffect, useState, type RefObject } from "react";

async function render(surface: HTMLDivElement, index: number): Promise<File> {
  await Promise.all(Array.from(surface.querySelectorAll("img"), image => image.decode()));
  const { toCanvas } = await import("html-to-image");
  // The source is the same card body at a consistent mobile width. Buttons,
  // swipe hints, and anything outside the card body are never captured.
  const capture = await toCanvas(surface, {
    width: surface.offsetWidth, height: surface.offsetHeight,
    pixelRatio: 3, skipFonts: true,
  });
  const output = document.createElement("canvas");
  output.width = 1080; output.height = 1920;
  const context = output.getContext("2d");
  if (!context || !capture.width || !capture.height) throw Error("canvas");
  context.fillStyle = "#101828"; context.fillRect(0,0,1080,1920);
  const scale = Math.min(1008/capture.width,1696/capture.height);
  const w = Math.round(capture.width*scale), h = Math.round(capture.height*scale);
  context.drawImage(capture,Math.round((1080-w)/2),Math.round((1920-h)/2),w,h);
  const blob = await new Promise<Blob|null>(resolve=>output.toBlob(resolve,"image/png"));
  if(!blob) throw Error("png");
  return new File([blob],`mbg-wrapped-${String(index).padStart(2,"0")}.png`,{type:"image/png"});
}

export default function ShareCard({source,index,photo}:{source:RefObject<HTMLDivElement|null>;index:number;photo?:boolean}) {
  const [file,setFile]=useState<File|null>(null);
  const [message,setMessage]=useState("");
  const [status,setStatus]=useState<"wait"|"ready"|"error">("wait");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let live=true;
    const frame=requestAnimationFrame(()=>{
      if(!source.current) {if(live)setStatus("error");return;}
      render(source.current,index).then(f=>{if(live){setFile(f);setStatus("ready");}},()=>{if(live)setStatus("error");});
    });
    return ()=>{live=false;cancelAnimationFrame(frame);};
  },[source,index,retry]);
  const download=(f:File)=>{
    const url=URL.createObjectURL(f);const a=document.createElement("a");
    a.href=url;a.download=f.name;document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60_000);
    setMessage("Gambar tersimpan. Buka WhatsApp lalu tambahkan ke Status.");
  };
  const share=async()=>{
    if(!file) return;
    try {
      if(typeof navigator.share==="function" && navigator.canShare?.({files:[file]})) {
        await navigator.share({files:[file]}); return;
      }
      download(file);
    } catch(e) {if((e as Error)?.name!=="AbortError") download(file);}
  };
  return <div className="w-full">
    {status === "error" ?
      <button type="button" onClick={()=>{setStatus("wait");setRetry(v=>v+1);}} className="wrapped-secondary w-full">Coba buat gambar lagi</button> :
      <button type="button" onClick={share} disabled={status!=="ready"} className="wrapped-secondary w-full disabled:opacity-60">
        {status==="wait"?"Menyiapkan gambar…":photo?"Bagikan album ke WhatsApp":"Bagikan kartu ke WhatsApp"}
      </button>}
    {message&&<p role="status" className="mt-2 text-base font-semibold">{message}</p>}
  </div>;
}
