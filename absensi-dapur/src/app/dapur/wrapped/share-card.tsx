"use client";

import { useEffect, useState } from "react";

type Card = {
  title: string; value?: string; unit?: string; detail?: string;
  period: string; index: number; total: number; color: string;
};
const ink = "#101828";
const accents: Record<string, string> = {
  "bg-emerald-300": "#a7f3d0", "bg-cyan-200": "#a5f3fc", "bg-violet-300": "#c4b5fd",
  "bg-amber-200": "#fde68a", "bg-sky-300": "#7dd3fc", "bg-pink-300": "#f9a8d4",
  "bg-lime-300": "#bef264", "bg-orange-200": "#fed7aa", "bg-fuchsia-300": "#f0abfc",
};
let logoPromise: Promise<HTMLImageElement> | undefined;
function getLogo() {
  return logoPromise ??= new Promise<HTMLImageElement>((resolve, reject) => {
    const logo = new Image(); logo.src = "/bgn-logo.webp";
    logo.decode().then(() => resolve(logo), reject);
  }).catch((error: unknown) => { logoPromise = undefined; throw error; });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, step: number) {
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && ctx.measureText(line + " " + word).width > width) {
      ctx.fillText(line, x, y, width); y += step; line = word;
    } else line = line ? line + " " + word : word;
  }
  if (line) ctx.fillText(line, x, y, width);
  return y + step;
}

async function render(card: Card): Promise<File> {
  const logo = await getLogo();
  const c = document.createElement("canvas"); c.width = 1080; c.height = 1920;
  const ctx = c.getContext("2d"); if (!ctx) throw new Error("canvas");
  ctx.fillStyle = ink; ctx.fillRect(0, 0, 1080, 1920);
  ctx.fillStyle = accents[card.color] || accents["bg-emerald-300"];
  ctx.beginPath(); ctx.roundRect(54, 190, 972, 1540, 56); ctx.fill();
  ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.roundRect(780, 280, 160, 160, 38); ctx.fill();
  const scale = 120 / Math.max(logo.naturalWidth, logo.naturalHeight);
  ctx.drawImage(logo, 860 - logo.naturalWidth * scale / 2, 360 - logo.naturalHeight * scale / 2, logo.naturalWidth * scale, logo.naturalHeight * scale);
  ctx.fillStyle = ink; ctx.font = "900 39px system-ui";
  ctx.fillText("MBG WRAPPED", 112, 342);
  ctx.font = "650 32px system-ui";
  ctx.fillText(card.period + " · Bab " + card.index + "/" + card.total, 112, 399);
  ctx.font = "900 90px system-ui";
  let y = wrap(ctx, card.title, 112, 600, 840, 104) + 54;
  if (card.value) {
    ctx.font = "900 132px system-ui"; y = wrap(ctx, card.value, 112, y, 840, 148);
    ctx.font = "750 53px system-ui"; y = wrap(ctx, card.unit || "", 112, y - 24, 840, 61) + 53;
  }
  if (card.detail) {
    ctx.font = "650 45px system-ui";
    wrap(ctx, card.detail, 112, y, 840, 59);
  }
  ctx.font = "bold 33px system-ui"; ctx.fillText("SATU SHIFT, SATU KONTRIBUSI.", 112, 1595);
  ctx.fillRect(112, 1637, 825, 3);
  const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("png");
  return new File([blob], `mbg-wrapped-${String(card.index).padStart(2,"0")}.png`, {type:"image/png"});
}

export default function ShareCard(props: Card) {
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const { title, value, unit, detail, period, index, total, color } = props;
  useEffect(() => {
    let live = true;
    render({ title, value, unit, detail, period, index, total, color }).then(f => { if (live) setFile(f); }, () => { if (live) setFailed(true); });
    return () => {live = false;};
  }, [title, value, unit, detail, period, index, total, color]);
  const download = (f: File) => {
    const url = URL.createObjectURL(f); const a = document.createElement("a");
    a.href = url; a.download = f.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setMessage("PNG disimpan. Kamu bisa unggah ke Status WhatsApp.");
  };
  const share = async () => {
    if (!file) return;
    try {
      // Rendering is done before the tap so native sharing retains user activation.
      if (typeof navigator.share === "function" && navigator.canShare?.({files:[file]})) {
        await navigator.share({ files:[file] }); return;
      }
      download(file);
    } catch (e) { if ((e as Error)?.name !== "AbortError") download(file); }
  };
  return <div className="min-w-0">
    <button type="button" onClick={share} disabled={!file} className="min-h-11 rounded-full bg-slate-950 px-4 text-xs font-black text-white disabled:opacity-50">
      {failed ? "Gambar tidak siap" : "Bagikan ↗"}
    </button>
    {message && <p role="status" className="mt-2 text-xs font-semibold">{message}</p>}
  </div>;
}
