import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Play, Pause, SkipForward, SkipBack, Repeat, Volume2, VolumeX, MessageSquareQuote,
  Image as ImageIcon, Share2, Minimize2, Music
} from 'lucide-react';
import './TvMode.css';

function formatTime(ms) {
  if (!ms || isNaN(ms) || ms < 0) return '0:00';
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Full-bleed looping motion artwork (Apple Music HLS), fades in once frames are playing
function MotionBackdrop({ url, isPlaying, onReady }) {
  const videoRef = useRef(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !url) return;
    let hls = null;
    let cancelled = false;
    if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url;
    else if (Hls.isSupported()) {
      hls = new Hls({ enableWorker: true, backBufferLength: 30 });
      hls.loadSource(url);
      hls.attachMedia(video);
    }
    const onPlaying = () => { if (!cancelled) { setReady(true); onReady?.(true); } };
    video.addEventListener('playing', onPlaying);
    video.play().catch(() => {});
    return () => {
      cancelled = true;
      setReady(false);
      onReady?.(false);
      video.removeEventListener('playing', onPlaying);
      if (hls) hls.destroy();
      video.removeAttribute('src');
    };
  }, [url, onReady]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying) video.play().catch(() => {});
    else video.pause();
  }, [isPlaying]);

  return <video ref={videoRef} className={`tv-motion ${ready ? 'is-ready' : ''}`} muted loop playsInline autoPlay aria-hidden="true" />;
}

export default function TvMode({
  track, thumbnail, motionUrl, isPlaying, loop, volume, progress, duration,
  onClose, onPlayPause, onSkip, onRestart, onLoop, onSeek, onToggleMute, onShare,
  renderLyrics, hasLyrics
}) {
  const rootRef = useRef(null);
  const [showLyrics, setShowLyrics] = useState(true);
  const [idle, setIdle] = useState(false);
  const [motionReady, setMotionReady] = useState(false);
  const idleTimer = useRef(null);

  // Real fullscreen while the mode is open
  useEffect(() => {
    const el = rootRef.current;
    if (el?.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {});
    const onFsChange = () => { if (!document.fullscreenElement) onClose(); };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [onClose]);

  // Controls fade out after 3s without pointer movement
  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), 3000);
  };
  useEffect(() => {
    idleTimer.current = setTimeout(() => setIdle(true), 3000);
    return () => clearTimeout(idleTimer.current);
  }, []);

  const lyricsOpen = showLyrics && hasLyrics;
  const ratio = duration > 0 ? Math.min(1, progress / duration) : 0;
  const cover = thumbnail;

  return (
    <div
      ref={rootRef}
      className={`tv-root ${idle ? 'is-idle' : ''} ${lyricsOpen ? 'with-lyrics' : ''} ${motionReady ? 'has-motion' : ''}`}
      onPointerMove={wake}
      onPointerDown={wake}
    >
      {/* Living background: the cover, huge and blurred, slowly turning (Cider / Apple Music) */}
      <div className="tv-bg" aria-hidden="true">
        {cover && [0, 1, 2].map(i => (
          <div key={`${cover}-${i}`} className={`tv-bg-layer l${i}`} style={{ backgroundImage: `url(${cover})` }} />
        ))}
        <div className="tv-bg-shade" />
      </div>

      {motionUrl && <MotionBackdrop url={motionUrl} isPlaying={isPlaying} onReady={setMotionReady} />}
      <div className="tv-vignette" aria-hidden="true" />

      {/* Static artwork when there is no motion artwork */}
      {!motionReady && (
        <div className="tv-artwork-wrap">
          {cover ? (
            <img key={cover} src={cover} alt="" className={`tv-artwork ${isPlaying ? '' : 'is-paused'}`} />
          ) : (
            <div className="tv-artwork tv-artwork-empty"><Music size={96} /></div>
          )}
          <div className="tv-artwork-meta">
            <strong>{track?.title || 'Aucune musique'}</strong>
            <span>{track?.artist || ''}</span>
          </div>
        </div>
      )}

      {lyricsOpen && (
        <aside className="tv-lyrics" aria-label="Paroles">
          {renderLyrics()}
        </aside>
      )}

      <div className="tv-top">
        <button className={`tv-icon ${lyricsOpen ? 'active' : ''}`} onClick={() => setShowLyrics(v => !v)} disabled={!hasLyrics} title="Paroles (L)">
          <MessageSquareQuote size={18} />
        </button>
        <button className="tv-icon" onClick={onShare} disabled={!track} title="Partager (S)">
          <Share2 size={18} />
        </button>
      </div>

      <div className="tv-bar" role="toolbar" aria-label="Lecture">
        <div className="tv-bar-group">
          <button className={`tv-ctl ${loop ? 'active' : ''}`} onClick={onLoop} title="Boucle"><Repeat size={17} /></button>
          <button className="tv-ctl" onClick={onRestart} title="Recommencer"><SkipBack size={19} fill="currentColor" /></button>
          <button className="tv-ctl tv-play" onClick={onPlayPause} title="Lecture / pause (Espace)">
            {isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
          </button>
          <button className="tv-ctl" onClick={onSkip} title="Suivant (N)"><SkipForward size={19} fill="currentColor" /></button>
          <span className="tv-time">{formatTime(progress)} / -{formatTime(duration - progress)}</span>
        </div>

        <div
          className="tv-now"
          onClick={(e) => {
            if (!duration) return;
            const r = e.currentTarget.getBoundingClientRect();
            onSeek(Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration));
          }}
          title="Cliquer pour se déplacer dans le titre"
        >
          {cover ? <img src={cover} alt="" /> : <span className="tv-now-fallback"><ImageIcon size={14} /></span>}
          <div className="tv-now-text">
            <strong>{track?.title || 'Aucune musique'}</strong>
            <span>{track?.artist || ''}</span>
          </div>
          <i className="tv-now-progress" style={{ transform: `scaleX(${ratio})` }} />
        </div>

        <div className="tv-bar-group">
          <button className="tv-ctl" onClick={onToggleMute} title="Couper le son (M)">
            {volume > 0 ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <button className={`tv-ctl ${lyricsOpen ? 'active' : ''}`} onClick={() => setShowLyrics(v => !v)} disabled={!hasLyrics} title="Paroles">
            <MessageSquareQuote size={18} />
          </button>
          <button className="tv-ctl" onClick={onClose} title="Quitter (Échap / F)"><Minimize2 size={18} /></button>
        </div>
      </div>
    </div>
  );
}
