// Builds a shareable image (cover + title + current lyric line) in a canvas, then shares it
// with the Web Share API, or downloads it when sharing files is not supported.

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = (text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
      if (lines.length === maxLines) break;
    } else line = test;
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…';
  }
  return lines;
}

export async function renderShareCard({ title, artist, coverUrl, lyric }) {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  await document.fonts?.ready;

  const cover = await loadImage(coverUrl);

  // Background: the cover blown up and blurred, darkened
  ctx.fillStyle = '#121218';
  ctx.fillRect(0, 0, W, H);
  if (cover) {
    ctx.save();
    ctx.filter = 'blur(70px) saturate(1.6)';
    ctx.drawImage(cover, -300, -300, W + 600, H + 600);
    ctx.restore();
  }
  const shade = ctx.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, 'rgba(0,0,0,0.15)');
  shade.addColorStop(1, 'rgba(0,0,0,0.6)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);

  // Cover with rounded corners and shadow
  const size = 620;
  const cx = (W - size) / 2;
  const cy = 120;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = 60;
  ctx.shadowOffsetY = 24;
  ctx.beginPath();
  ctx.roundRect(cx, cy, size, size, 28);
  ctx.fillStyle = '#222';
  ctx.fill();
  ctx.restore();
  if (cover) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cx, cy, size, size, 28);
    ctx.clip();
    const s = Math.min(cover.width, cover.height);
    ctx.drawImage(cover, (cover.width - s) / 2, (cover.height - s) / 2, s, s, cx, cy, size, size);
    ctx.restore();
  }

  ctx.textAlign = 'left';
  const x = 110;
  let y = cy + size + 110;

  // Lyric line (if any), big and bold
  if (lyric) {
    ctx.fillStyle = '#fff';
    ctx.font = '700 58px Outfit, Inter, sans-serif';
    for (const l of wrapLines(ctx, `« ${lyric} »`, W - 2 * x, 3)) {
      ctx.fillText(l, x, y);
      y += 70;
    }
    y += 20;
  }

  ctx.fillStyle = '#fff';
  ctx.font = `700 ${lyric ? 40 : 56}px Outfit, Inter, sans-serif`;
  for (const l of wrapLines(ctx, title, W - 2 * x, 2)) {
    ctx.fillText(l, x, y);
    y += lyric ? 50 : 66;
  }
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = `500 ${lyric ? 32 : 40}px Inter, sans-serif`;
  if (artist) ctx.fillText(wrapLines(ctx, artist, W - 2 * x, 1)[0] || '', x, y + 6);

  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = '600 28px Outfit, Inter, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('Foxy Music', W - x, H - 70);

  try {
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null; // tainted canvas (cover without CORS): retried without the cover by the caller
  }
}

export async function shareNowPlaying(info, apiUrl) {
  const coverUrl = info.coverUrl && apiUrl ? `${apiUrl}/api/image-proxy?url=${encodeURIComponent(info.coverUrl)}` : info.coverUrl;
  info = { ...info, coverUrl };
  let blob = await renderShareCard(info);
  if (!blob && info.coverUrl) blob = await renderShareCard({ ...info, coverUrl: null });
  if (!blob) return false;

  const fileName = `${(info.title || 'foxy-music').replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 60)}.png`;
  const file = new File([blob], fileName, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: info.title, text: `${info.title} — ${info.artist || ''}` });
      return true;
    } catch (e) {
      if (e?.name === 'AbortError') return true;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}
