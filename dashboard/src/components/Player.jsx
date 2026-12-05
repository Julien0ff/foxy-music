import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  Play, 
  Pause, 
  SkipForward, 
  SkipBack, 
  Repeat, 
  Music, 
  Mic, 
  MicOff, 
  Search, 
  Loader2,
  Sparkles,
  X,
  Maximize2,
  Share2,
  Keyboard
} from 'lucide-react';
import { API_URL } from '../config';
import TvMode from './TvMode';
import ShortcutsHelp from './ShortcutsHelp';
import { shareNowPlaying } from '../shareCard';
import { notifyNowPlaying } from '../nowPlayingNotify';
import Hls from 'hls.js';

// Apple Music Style Motion Artwork with Hls.js & graceful fallback
function MotionArtwork({ url, fallbackThumbnail, isPlaying, className }) {
  const videoRef = useRef(null);
  const [videoReady, setVideoReady] = useState(false);

  useEffect(() => {
    setVideoReady(false);
    const video = videoRef.current;
    if (!video || !url) return;

    let hls = null;
    let destroyed = false;

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
    } else if (Hls && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    }

    const handlePlaying = () => {
      if (!destroyed) setVideoReady(true);
    };
    const handleError = () => {
      if (!destroyed) setVideoReady(false);
    };

    video.addEventListener('playing', handlePlaying);
    video.addEventListener('error', handleError);

    video.play().catch(() => {});

    return () => {
      destroyed = true;
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('error', handleError);
      if (hls) hls.destroy();
      video.src = '';
    };
  }, [url]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [isPlaying]);

  return (
    <div className={`motion-artwork-container ${className || ''}`}>
      {fallbackThumbnail ? (
        <img
          src={fallbackThumbnail}
          alt="Cover"
          className="artwork-static-base"
        />
      ) : (
        <div className="artwork-static-base" style={{ background: 'linear-gradient(135deg, var(--primary), var(--secondary))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Music size={80} color="white" opacity={0.5} />
        </div>
      )}
      <video
        ref={videoRef}
        className={`artwork-motion-video ${videoReady ? 'video-active' : ''}`}
        muted
        loop
        playsInline
        autoPlay
      />
      {videoReady && (
        <div className="motion-badge" title="Pochette animée Apple Music">
          <span className="motion-badge-dot" />
          <span>ANIMÉ</span>
        </div>
      )}
    </div>
  );
}

// Helper to extract YouTube video ID
const getYoutubeThumbnail = (url) => {
  if (!url) return null;
  const match = url.match(/(?:v=|youtu\.be\/)([^&?]+)/);
  if (match && match[1]) return `https://img.youtube.com/vi/${match[1]}/maxresdefault.jpg`;
  return null;
};

function formatTime(ms) {
  if (!ms || isNaN(ms)) return '0:00';
  const seconds = Math.floor(ms / 1000);
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// Parse line into main vocal and secondary parenthetical backing vocals
function parseLyricLineText(rawText) {
  if (!rawText) return { main: '', backing: [], isOnlyBacking: false };
  const trimmed = rawText.trim();
  // Entire line is parenthesized: e.g. "(Ooh, hee-hee-hee)"
  if (/^\(([^)]+)\)$/.test(trimmed)) {
    return { isOnlyBacking: true, main: '', backing: [trimmed.slice(1, -1)] };
  }
  const backing = [];
  const main = trimmed.replace(/\(([^)]+)\)/g, (_, match) => {
    backing.push(match.trim());
    return '';
  }).replace(/\s{2,}/g, ' ').trim();

  if (!main && backing.length > 0) {
    return { isOnlyBacking: true, main: '', backing };
  }
  return { isOnlyBacking: false, main, backing };
}

// Real word timings (enhanced LRC): syllables are grouped back into words (a word ends on a space).
// Text in parentheses is backing vocals, rendered separately, so it is dropped from the main words.
function buildTimedWords(syllables, lineEndTime) {
  const words = [];
  let current = null;
  let depth = 0;
  syllables.forEach((syl, i) => {
    const end = syl.end ?? syllables[i + 1]?.start ?? Math.min(lineEndTime, syl.start + 1200);
    let text = '';
    for (const ch of syl.text) {
      if (ch === '(') { depth++; continue; }
      if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
      if (depth === 0) text += ch;
    }
    const core = text.trim();
    if (core) {
      if (!current) current = { text: '', start: syl.start, end, parts: [] };
      current.text += core;
      current.end = end;
      current.parts.push({ len: core.length, start: syl.start, end });
    }
    if (current && /\s$/.test(syl.text)) {
      words.push(current);
      current = null;
    }
  });
  if (current) words.push(current);
  return words;
}

// No word timings available: spread the line's vocal time over its words, weighted by length
function estimateWordTimings(mainText, start, vocalEnd) {
  const tokens = mainText ? mainText.split(/\s+/).filter(Boolean) : [];
  const weights = tokens.map(w => Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, '').length));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const span = Math.max(1600, Math.min(6500, vocalEnd - start));
  let acc = 0;
  return tokens.map((text, i) => {
    const s0 = start + (acc / total) * span;
    acc += weights[i];
    const e0 = start + (acc / total) * span;
    return { text, start: s0, end: e0, parts: [{ len: text.length, start: s0, end: e0 }] };
  });
}

// Fraction of a word already sung at time t, syllable by syllable
function wordProgressAt(word, t) {
  if (t <= word.start) return 0;
  if (t >= word.end) return 1;
  const total = word.parts.reduce((a, p) => a + p.len, 0) || 1;
  let done = 0;
  for (const p of word.parts) {
    if (t >= p.end) { done += p.len; continue; }
    if (t > p.start) done += p.len * ((t - p.start) / Math.max(1, p.end - p.start));
    break;
  }
  return clamp01(done / total);
}

// Pre-process lyrics lines into a stable list with instrumental entries (zero DOM layout shifts)
function prepareLyricsLines(syncedLines) {
  if (!syncedLines || syncedLines.length === 0) return [];
  const processed = [];

  // Check intro instrumental (gap before first vocal >= 3.5s)
  if (syncedLines[0].time >= 3500) {
    processed.push({
      time: 0,
      endTime: syncedLines[0].time,
      vocalEndTime: syncedLines[0].time,
      isInstrumental: true,
      text: '•••'
    });
  }

  for (let i = 0; i < syncedLines.length; i++) {
    const cur = syncedLines[i];
    const next = syncedLines[i + 1];

    // Estimate natural vocal duration based on text length:
    // ~75ms per character clamped between 2000ms and 4800ms
    const textLen = (cur.text || '').length;
    const estDuration = Math.min(4800, Math.max(2000, textLen * 75));
    const gap = next ? (next.time - cur.time) : 5500;
    const vocalDuration = Math.min(gap, estDuration);
    const vocalEndTime = cur.time + vocalDuration;
    const lineEndTime = next ? next.time : (cur.time + 5500);

    const parsed = parseLyricLineText(cur.text);
    const real = cur.syllables?.length ? buildTimedWords(cur.syllables, lineEndTime) : null;
    let words;
    let effectiveVocalEnd = vocalEndTime;
    if (real && real.length > 0) {
      words = real;
      effectiveVocalEnd = real[real.length - 1].end;
    } else {
      words = estimateWordTimings(parsed.main || '', cur.time, vocalEndTime);
    }

    processed.push({
      ...cur,
      endTime: lineEndTime,
      vocalEndTime: effectiveVocalEnd,
      parsed,
      words,
      wordSynced: !!real,
      isInstrumental: false
    });

    // Check instrumental interlude between sections (gap >= 9 seconds and pause >= 4 seconds)
    if (next && gap >= 9000 && (gap - vocalDuration) >= 4000) {
      processed.push({
        time: vocalEndTime,
        endTime: next.time,
        vocalEndTime: next.time,
        isInstrumental: true,
        text: '•••'
      });
    }
  }

  return processed;
}

// Smoothstep helper (0..1)
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

// Word is "held" long enough to get the Apple Music per-letter glow/swell emphasis
const EMPHASIS_MIN_MS = 1000;
const EMPHASIS_MAX_LETTERS = 12;

// Karaoke words: soft-edged gradient fill, words float up as they are sung,
// long held words get a letter-by-letter swell + glow (Apple Music Sing / Cider style)
function LyricWords({ line, currentTimeMs, lineStatus }) {
  const words = line?.words;
  if (!words || words.length === 0) return null;

  const isActive = lineStatus === 'active';
  const isPast = lineStatus === 'prev' || lineStatus === 'past';

  return (
    <span className="lyrics-words-wrapper">
      {words.map((w, k) => {
        const word = w.text;
        const wordProgress = isActive ? wordProgressAt(w, currentTimeMs) : (isPast ? 1 : 0);
        const status = wordProgress >= 1 ? 'word-sung' : wordProgress > 0 ? 'word-singing' : 'word-waiting';

        // Feathered fill edge: map 0..1 to -12%..112% so the soft edge fully enters and exits the word
        const fill = (wordProgress * 124 - 12).toFixed(1);
        // Float: the word rises while it is being sung and stays slightly lifted afterwards
        const lift = isActive ? -2.5 * smooth(wordProgress * 1.4) : 0;

        const wordDurationMs = w.end - w.start;
        const letters = Array.from(word);
        const emphasize = isActive && wordDurationMs >= EMPHASIS_MIN_MS && letters.length <= EMPHASIS_MAX_LETTERS;

        return (
          <span key={k} className={`lyrics-word ${status}`}>
            {emphasize ? (
              <span className="word-emphasis" style={{ transform: `translateY(${lift.toFixed(2)}px)` }}>
                {letters.map((ch, li) => {
                  const lp = clamp01(wordProgress * letters.length - li);
                  // Bell curve: letter swells while it is being sung, then settles
                  const bell = Math.sin(Math.PI * clamp01(wordProgress * letters.length - li + 0.5) );
                  const swell = wordProgress > 0 && wordProgress < 1 ? bell : 0;
                  return (
                    <span
                      key={li}
                      className="word-fill-text word-letter"
                      style={{
                        '--word-fill': `${(lp * 124 - 12).toFixed(1)}%`,
                        '--glow': swell.toFixed(3),
                        transform: `translateY(${(-1.5 * swell).toFixed(2)}px) scale(${(1 + 0.07 * swell).toFixed(3)})`
                      }}
                    >
                      {ch}
                    </span>
                  );
                })}
              </span>
            ) : (
              <span
                className="word-fill-text"
                style={{ '--word-fill': `${fill}%`, transform: `translateY(${lift.toFixed(2)}px)` }}
              >
                {word}
              </span>
            )}
            {k < words.length - 1 && <span className="word-space"> </span>}
          </span>
        );
      })}
    </span>
  );
}

// Instrumental break: three dots fill one after another with the break progress,
// the group breathes, then shrinks away right before the vocals come back
function InstrumentalDots({ line, currentTimeMs, isActive }) {
  const span = Math.max(1, line.endTime - line.time);
  const p = isActive ? clamp01((currentTimeMs - line.time) / span) : 0;
  const breathe = isActive ? 1 + 0.06 * Math.sin((currentTimeMs / 1000) * Math.PI * 1.1) : 1;
  const exit = isActive ? 1 - smooth((p - 0.88) / 0.12) : 1;
  return (
    <div className="cider-dots-container" style={{ transform: `scale(${(breathe * exit).toFixed(3)})`, opacity: exit.toFixed(3) }}>
      {[0, 1, 2].map(d => (
        <span
          key={d}
          className="cider-dot"
          style={{ '--dot-fill': (isActive ? smooth(p * 3.3 - d) : 0).toFixed(3) }}
        />
      ))}
    </div>
  );
}

// Visual state of a line from its distance to the active one (Apple Music falloff)
// Distance-based look of a line (negative = already sung). Only the neighbourhood of the sung line
// stays readable: one faint line above, three fading lines below, everything else disappears.
const PAST_LOOK = [null, { opacity: 0.3, blur: 1.2 }, { opacity: 0.08, blur: 2.4 }];
const NEXT_LOOK = [null, { opacity: 0.55, blur: 0.5 }, { opacity: 0.32, blur: 1.4 }, { opacity: 0.15, blur: 2.4 }];
function lineVisual(distance, isUserScrolling) {
  if (distance === 0) return { opacity: 1, blur: 0, scale: 1 };
  if (isUserScrolling) return { opacity: 0.55, blur: 0, scale: 0.97 };
  const d = Math.abs(distance);
  const look = (distance < 0 ? PAST_LOOK : NEXT_LOOK)[d] || { opacity: 0, blur: 3.5 };
  return { ...look, scale: 0.96 };
}

// Lyrics display component (Cider / Apple Music Sing visual aesthetics & kinetics)
function LyricsView({ lyrics, currentTimeMs, onSeek, isLoading }) {
  const containerRef = useRef(null);
  const lineRefs = useRef([]);
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const offsetRef = useRef(0);
  const userScrollTimeoutRef = useRef(null);
  const touchYRef = useRef(null);

  // Stable pre-processed lines list
  const lines = useMemo(() => prepareLyricsLines(lyrics?.synced), [lyrics]);

  // Find index of currently active lyric line
  const activeIndex = useMemo(() => {
    if (!lines || lines.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time <= currentTimeMs) idx = i;
      else break;
    }
    return idx;
  }, [lines, currentTimeMs]);

  // Offset that centres the active line vertically, slightly above the middle like Apple Music
  // (layout positions ignore transforms)
  const computeAutoOffset = useCallback(() => {
    const container = containerRef.current;
    if (!container) return 0;
    const el = lineRefs.current[Math.max(0, activeIndex)];
    if (!el) return 0;
    return container.clientHeight * 0.45 - (el.offsetTop + el.offsetHeight / 2);
  }, [activeIndex]);

  // Lines read their position from a CSS variable: updating it never re-renders React
  const applyOffset = useCallback((value) => {
    offsetRef.current = value;
    containerRef.current?.style.setProperty('--lyrics-offset', `${value.toFixed(1)}px`);
  }, []);

  // Re-anchor on every line change and on resize (lines move with a staggered spring, no scrolling)
  useEffect(() => {
    if (isUserScrolling) return;
    applyOffset(computeAutoOffset());
  }, [computeAutoOffset, applyOffset, isUserScrolling, lines]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!isUserScrolling) applyOffset(computeAutoOffset());
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [computeAutoOffset, applyOffset, isUserScrolling]);

  useEffect(() => () => clearTimeout(userScrollTimeoutRef.current), []);

  const clampOffset = useCallback((value) => {
    const container = containerRef.current;
    const last = lineRefs.current[lines.length - 1];
    if (!container || !last) return value;
    const max = container.clientHeight * 0.45;
    const min = container.clientHeight * 0.45 - (last.offsetTop + last.offsetHeight);
    return Math.min(max, Math.max(min, value));
  }, [lines.length]);

  // Manual browsing: wheel / touch move all lines together, auto-sync resumes after 4.5s
  const startUserScroll = () => {
    setIsUserScrolling(true);
    clearTimeout(userScrollTimeoutRef.current);
    userScrollTimeoutRef.current = setTimeout(() => setIsUserScrolling(false), 4500);
  };

  const handleWheel = (e) => {
    startUserScroll();
    const delta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    applyOffset(clampOffset(offsetRef.current - delta));
  };

  const handleTouchStart = (e) => { touchYRef.current = e.touches[0].clientY; };
  const handleTouchMove = (e) => {
    if (touchYRef.current == null) return;
    const y = e.touches[0].clientY;
    const delta = touchYRef.current - y;
    touchYRef.current = y;
    startUserScroll();
    applyOffset(clampOffset(offsetRef.current - delta));
  };

  const handleManualResync = () => {
    clearTimeout(userScrollTimeoutRef.current);
    setIsUserScrolling(false);
  };

  if (isLoading) {
    return (
      <div className="lyrics-container lyrics-loading">
        <div className="lyrics-spinner" />
        <p>Recherche des paroles synchronisées...</p>
      </div>
    );
  }

  const hasNoLyrics = !lyrics || (!lyrics.plain && (!lyrics.synced || lyrics.synced.length === 0));

  if (hasNoLyrics) {
    return (
      <div className="lyrics-container lyrics-empty">
        <Mic size={48} opacity={0.25} />
        <p>Aucune parole disponible pour ce titre.</p>
      </div>
    );
  }

  // Synced lyrics view
  if (lines && lines.length > 0) {
    const isIntroActive = activeIndex === 0 && lines[0].isInstrumental;
    const anchor = Math.max(0, activeIndex);

    return (
      <div
        className={`lyrics-container lyrics-synced ${isUserScrolling ? 'is-user-scrolling' : ''}`}
        ref={containerRef}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
      >
        {lines.map((line, i) => {
          const distance = i - anchor;
          const isActive = i === activeIndex;
          const isPast = i < activeIndex;
          const vis = lineVisual(activeIndex < 0 ? i + 1 : distance, isUserScrolling);
          // Wave: lines above move first, lines below follow one after another
          const delay = isUserScrolling ? 0 : Math.min(520, Math.max(0, distance + 1) * 55);
          const frosted = isIntroActive && i > 0 && !isUserScrolling;

          const style = {
            transform: `translate3d(0, var(--lyrics-offset, 0px), 0) scale(${vis.scale})`,
            opacity: frosted ? 0.06 : vis.opacity,
            filter: vis.blur > 0 ? `blur(${(frosted ? 3 : vis.blur).toFixed(2)}px)` : 'none',
            transitionDelay: `${delay}ms, ${delay}ms, ${delay}ms`
          };

          if (line.isInstrumental) {
            return (
              <div
                key={`inst-${line.time}`}
                ref={el => { lineRefs.current[i] = el; }}
                className={`lyrics-line lyrics-instrumental-line ${isActive ? 'lyrics-active' : ''}`}
                style={style}
                onClick={() => onSeek && onSeek(Math.max(0, line.endTime - 600))}
                title="Cliquer pour avancer vers le chant"
              >
                <InstrumentalDots line={line} currentTimeMs={currentTimeMs} isActive={isActive} />
              </div>
            );
          }

          const lineStatus = isActive ? 'active' : isPast ? (i === activeIndex - 1 ? 'prev' : 'past') : 'future';
          const { isOnlyBacking, backing } = line.parsed || { backing: [] };

          return (
            <div
              key={`line-${line.time}`}
              ref={el => { lineRefs.current[i] = el; }}
              className={`lyrics-line ${isActive ? 'lyrics-active' : ''}`}
              style={style}
              onClick={() => onSeek && onSeek(line.time)}
              title="Cliquer pour écouter à partir d'ici"
            >
              <span className="lyrics-seek-hint">{formatTime(line.time)}</span>
              <div className="lyrics-text-wrapper">
                {isOnlyBacking ? (
                  <span className="lyrics-backing-solo">({backing[0]})</span>
                ) : (
                  <>
                    <div className="lyrics-main-line">
                      <LyricWords line={line} currentTimeMs={currentTimeMs} lineStatus={lineStatus} />
                    </div>
                    {backing && backing.length > 0 && (
                      <div className="lyrics-backing-sub">
                        {backing.map((b, bIdx) => (
                          <span key={bIdx} className="backing-pill">({b})</span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}

        {/* Floating Resync Pill button when manually scrolled */}
        {isUserScrolling && activeIndex >= 0 && (
          <button
            className="cider-resync-pill"
            onClick={handleManualResync}
            title="Revenir et synchroniser les paroles"
          >
            <Sparkles size={14} className="resync-icon" />
            <span>Reprendre la synchro</span>
          </button>
        )}
      </div>
    );
  }

  // Plain lyrics fallback (Atmospheric frosted glass layout)
  return (
    <div className="lyrics-container lyrics-plain">
      <div className="lyrics-padding-top" style={{ height: '14vh' }} />
      <div className="lyrics-plain-badge">Paroles textuelles (non synchronisées)</div>
      {(lyrics.plain || '').split('\n').map((line, i) => (
        <div key={i} className={`lyrics-line ${!line.trim() ? 'lyrics-blank' : ''}`}>
          {line || '\u00A0'}
        </div>
      ))}
      <div className="lyrics-padding-bottom" style={{ height: '14vh' }} />
    </div>
  );
}

export default function Player({ guildId, currentTrack, isPlaying, serverPosition, positionTimestamp, duration, volume, loop, setQueueState, onLyricsToggle, tracks, motionUrl }) {
  const [localProgress, setLocalProgress] = useState(serverPosition || 0);
  const [lastTrackUrl, setLastTrackUrl] = useState(currentTrack?.url);
  const [animateCover, setAnimateCover] = useState(false);

  // Fallback internal motion artwork fetcher if not provided from parent
  const [internalMotionUrl, setInternalMotionUrl] = useState(null);

  useEffect(() => {
    if (motionUrl !== undefined) {
      setInternalMotionUrl(motionUrl);
      return;
    }
    if (!currentTrack || !currentTrack.title) {
      setInternalMotionUrl(null);
      return;
    }
    let active = true;
    const title = currentTrack.title;
    const artist = currentTrack.artist || currentTrack.author || '';

    fetch(`${API_URL}/api/motion-artwork?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`)
      .then(res => res.json())
      .then(data => {
        if (active) setInternalMotionUrl(data?.motionUrl || null);
      })
      .catch(() => {
        if (active) setInternalMotionUrl(null);
      });

    return () => {
      active = false;
    };
  }, [motionUrl, currentTrack?.title, currentTrack?.artist, currentTrack?.url]);

  const effectiveMotionUrl = motionUrl !== undefined ? motionUrl : internalMotionUrl;

  // Sync Offset (Fine-tuning in milliseconds, saved per track)
  const [syncOffset, setSyncOffset] = useState(0);

  useEffect(() => {
    if (!currentTrack?.url && !currentTrack?.title) return;
    const key = `foxy_offset_${currentTrack.title || currentTrack.url}`;
    const saved = localStorage.getItem(key);
    if (saved !== null) {
      const parsed = parseInt(saved, 10);
      if (!isNaN(parsed)) setSyncOffset(parsed);
    } else {
      setSyncOffset(0);
    }
  }, [currentTrack?.url, currentTrack?.title]);

  const updateSyncOffset = (updater) => {
    setSyncOffset(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (currentTrack?.url || currentTrack?.title) {
        const key = `foxy_offset_${currentTrack.title || currentTrack.url}`;
        localStorage.setItem(key, String(next));
      }
      return next;
    });
  };

  // Delay between Lavalink's position and what is heard in Discord (voice buffers).
  // Calibrated once by the user ("pin" button) and applied to every track.
  const [audioLatency, setAudioLatency] = useState(() => Number(localStorage.getItem('foxy_audio_latency')) || 0);
  const pinOffsetAsDefault = () => {
    const next = audioLatency - syncOffset;
    setAudioLatency(next);
    localStorage.setItem('foxy_audio_latency', String(next));
    updateSyncOffset(0);
  };

  // TV mode / shortcuts help
  const [tvMode, setTvMode] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const closeTv = useCallback(() => setTvMode(false), []);

  // Lyrics state
  const [showLyrics, setShowLyrics] = useState(false);
  const [isClosingLyrics, setIsClosingLyrics] = useState(false);
  const closingTimerRef = useRef(null);
  const [lyrics, setLyrics] = useState(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsTrackUrl, setLyricsTrackUrl] = useState(null);

  // High precision client clock references (prevents setInterval drift & server update glitches)
  const clockRef = useRef({
    basePos: serverPosition || 0,
    baseTimestamp: performance.now(),
    isPlaying: isPlaying
  });

  // Expandable Search in Lyrics state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchInputRef = useRef(null);
  const volumeDebounceRef = useRef(null);
  const handleSearchSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!searchQuery.trim()) return;

    setSearchLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/guilds/${guildId}/play`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ query: searchQuery.trim() })
      });

      const data = await res.json();
      if (data.success) {
        setSearchQuery('');
        setSearchExpanded(false);
      } else {
        alert(data.error || 'Erreur lors de la recherche');
      }
    } catch (e) {
      console.error(e);
      alert('Erreur réseau');
    } finally {
      setSearchLoading(false);
    }
  };

  const toggleSearch = () => {
    if (searchExpanded) {
      if (searchQuery.trim()) {
        handleSearchSubmit();
      } else {
        setSearchExpanded(false);
      }
    } else {
      setSearchExpanded(true);
      setTimeout(() => {
        if (searchInputRef.current) searchInputRef.current.focus();
      }, 50);
    }
  };

  // Track change detection
  if (currentTrack?.url !== lastTrackUrl) {
    setLastTrackUrl(currentTrack?.url);
    setAnimateCover(true);
    clockRef.current.basePos = serverPosition || 0;
    clockRef.current.baseTimestamp = performance.now();
    setLocalProgress(serverPosition || 0);
    if (lyricsTrackUrl !== currentTrack?.url) {
      setLyrics(null);
      setLyricsTrackUrl(null);
    }
  }

  // Smooth calibration with serverPosition ticks without cumulative lag drift
  useEffect(() => {
    const isCurrentlyPlaying = isPlaying;
    clockRef.current.isPlaying = isCurrentlyPlaying;
    const now = performance.now();
    // Position reported by Lavalink, advanced by the time elapsed since it was measured
    const reported = typeof serverPosition === 'number' ? serverPosition : 0;
    const age = isCurrentlyPlaying && positionTimestamp ? Math.max(0, Math.min(10000, Date.now() - positionTimestamp)) : 0;
    const targetPos = reported + age;
    const elapsed = isCurrentlyPlaying ? (now - clockRef.current.baseTimestamp) : 0;
    const estimated = clockRef.current.basePos + elapsed;
    const delta = Math.abs(estimated - targetPos);

    if (delta > 600 || !isCurrentlyPlaying) {
      // Large jump (seek or initial start) -> immediate snap
      clockRef.current.basePos = targetPos;
      clockRef.current.baseTimestamp = now;
      setLocalProgress(targetPos);
    } else {
      // Gentle micro-correction to keep clock locked without sudden 150ms jump
      clockRef.current.basePos += (targetPos - estimated) * 0.35;
    }
  }, [serverPosition, positionTimestamp, isPlaying]);

  // Ultra-fluid 60fps clock using requestAnimationFrame (zero drift)
  useEffect(() => {
    if (!isPlaying || !currentTrack) return;

    let animId;
    let lastTickTime = performance.now();

    const tick = () => {
      const elapsed = performance.now() - clockRef.current.baseTimestamp;
      const current = clockRef.current.basePos + elapsed;
      const clamped = duration > 0 ? Math.min(current, duration) : Math.max(0, current);
      setLocalProgress(clamped);
      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying, currentTrack, duration]);

  // Reset cover transition animation
  useEffect(() => {
    if (animateCover) {
      const timer = setTimeout(() => setAnimateCover(false), 600);
      return () => clearTimeout(timer);
    }
  }, [animateCover]);

  // Load lyrics when lyrics mode is opened
  useEffect(() => {
    if ((showLyrics || tvMode) && currentTrack && lyricsTrackUrl !== currentTrack.url) {
      let active = true;

      Promise.resolve().then(() => {
        if (active) {
          setLyricsLoading(true);
          setLyrics(null);
        }
      });

      fetch(`${API_URL}/api/guilds/${guildId}/lyrics`)
        .then(res => res.json())
        .then(data => {
          if (active) {
            if (!data.error) {
              setLyrics(data);
            } else {
              setLyrics(null);
            }
            setLyricsTrackUrl(currentTrack.url);
          }
        })
        .catch(() => {
          if (active) setLyrics(null);
        })
        .finally(() => {
          if (active) setLyricsLoading(false);
        });

      return () => {
        active = false;
      };
    }
  }, [showLyrics, tvMode, currentTrack, guildId, lyricsTrackUrl]);

  // Clean up exit timer on unmount
  useEffect(() => {
    return () => {
      if (closingTimerRef.current) clearTimeout(closingTimerRef.current);
    };
  }, []);

  // Handle Escape key to close lyrics smoothly
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !tvMode && (showLyrics || isClosingLyrics)) {
        if (!isClosingLyrics) handleLyricsToggle();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showLyrics, isClosingLyrics, tvMode]);

  const handlePauseResume = async () => {
    if (!currentTrack) return;
    const nextPlaying = !isPlaying;
    setQueueState(prev => ({ ...prev, isPlaying: nextPlaying }));
    clockRef.current.isPlaying = nextPlaying;
    const action = nextPlaying ? 'resume' : 'pause';
    try {
      const res = await fetch(`${API_URL}/api/guilds/${guildId}/${action}`, { method: 'POST' });
      const data = await res.json();
      if (data && typeof data.isPlaying === 'boolean') {
        setQueueState(prev => ({ ...prev, isPlaying: data.isPlaying }));
        clockRef.current.isPlaying = data.isPlaying;
      }
    } catch (e) {
      console.error(e);
      setQueueState(prev => ({ ...prev, isPlaying: isPlaying }));
      clockRef.current.isPlaying = isPlaying;
    }
  };

  const handleSkip = async () => {
    if (!currentTrack) return;
    try {
      await fetch(`${API_URL}/api/guilds/${guildId}/skip`, { method: 'POST' });
    } catch (e) {
      console.error(e);
    }
  };

  const handleLoop = async () => {
    if (!currentTrack) return;
    try {
      const res = await fetch(`${API_URL}/api/guilds/${guildId}/loop`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setQueueState(prev => ({ ...prev, loop: data.loop }));
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleVolumeChange = (e) => {
    const newVol = parseInt(e.target.value);
    setQueueState(prev => ({ ...prev, volume: newVol }));
    
    if (volumeDebounceRef.current) {
      clearTimeout(volumeDebounceRef.current);
    }
    
    volumeDebounceRef.current = setTimeout(async () => {
      try {
        await fetch(`${API_URL}/api/guilds/${guildId}/volume`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ volume: newVol })
        });
      } catch (e) {
        console.error(e);
      }
    }, 250);
  };

  const handleSeek = useCallback(async (timeMs) => {
    clockRef.current.basePos = timeMs;
    clockRef.current.baseTimestamp = performance.now();
    setLocalProgress(timeMs);
    try {
      await fetch(`${API_URL}/api/guilds/${guildId}/seek`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: timeMs })
      });
    } catch (e) {
      console.error('[Seek]', e);
    }
  }, [guildId]);

  const handleLyricsToggle = () => {
    if (showLyrics && !isClosingLyrics) {
      setIsClosingLyrics(true);
      if (closingTimerRef.current) clearTimeout(closingTimerRef.current);
      closingTimerRef.current = setTimeout(() => {
        setShowLyrics(false);
        setIsClosingLyrics(false);
        if (onLyricsToggle) onLyricsToggle(false);
      }, 380);
    } else if (!showLyrics) {
      if (closingTimerRef.current) clearTimeout(closingTimerRef.current);
      setIsClosingLyrics(false);
      setShowLyrics(true);
      if (onLyricsToggle) onLyricsToggle(true);
    }
  };

  const setVolumeTo = (newVol) => {
    const v = Math.max(10, Math.min(200, Math.round(newVol / 10) * 10));
    handleVolumeChange({ target: { value: String(v) } });
  };
  const lastVolumeRef = useRef(100);
  const toggleMute = async () => {
    // Lavalink volume 0 = silence; the slider minimum stays 10
    const muted = volume === 0;
    const target = muted ? (lastVolumeRef.current || 100) : 0;
    if (!muted) lastVolumeRef.current = volume || 100;
    setQueueState(prev => ({ ...prev, volume: target }));
    try {
      await fetch(`${API_URL}/api/guilds/${guildId}/volume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ volume: target })
      });
    } catch (e) {
      console.error(e);
    }
  };

  const lyricsTimeMs = localProgress + syncOffset - audioLatency;
  const currentLyricText = useMemo(() => {
    const lines = lyrics?.synced;
    if (!lines?.length) return null;
    let text = null;
    for (const l of lines) {
      if (l.time <= lyricsTimeMs) text = l.text;
      else break;
    }
    return text;
  }, [lyrics, lyricsTimeMs]);

  const handleShare = async () => {
    if (!currentTrack) return;
    await shareNowPlaying({
      title: currentTrack.title,
      artist: currentTrack.artist,
      coverUrl: currentTrack.artworkUrl || getYoutubeThumbnail(currentTrack.url),
      lyric: (showLyrics || tvMode) ? currentLyricText : null
    }, API_URL);
  };

  // Keyboard shortcuts (latest handlers read through a ref, listener installed once)
  const actionsRef = useRef({});
  useEffect(() => {
    actionsRef.current = {
      playPause: handlePauseResume,
      seekBy: (d) => currentTrack && handleSeek(Math.max(0, Math.min(duration || Infinity, localProgress + d))),
      volumeBy: (d) => currentTrack && setVolumeTo((volume || 100) + d),
      mute: () => currentTrack && toggleMute(),
      skip: handleSkip,
      loop: handleLoop,
      lyrics: () => currentTrack && handleLyricsToggle(),
      tv: () => setTvMode(v => !v),
      closeTv: () => tvMode && setTvMode(false),
      share: handleShare,
      help: () => setShowHelp(v => !v)
    };
  });
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const a = actionsRef.current;
      const map = {
        ' ': () => a.playPause(), k: () => a.playPause(),
        ArrowLeft: () => a.seekBy(e.shiftKey ? -15000 : -5000),
        ArrowRight: () => a.seekBy(e.shiftKey ? 15000 : 5000),
        ArrowUp: () => a.volumeBy(10), ArrowDown: () => a.volumeBy(-10),
        m: () => a.mute(), n: () => a.skip(), r: () => a.loop(), l: () => a.lyrics(),
        f: () => a.tv(), s: () => a.share(), '?': () => a.help(),
        Escape: () => a.closeTv()
      };
      const fn = map[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!fn) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // "Now playing" browser notification on track change
  useEffect(() => {
    if (currentTrack) notifyNowPlaying(currentTrack);
  }, [currentTrack]);

  const thumbnail = currentTrack?.artworkUrl || getYoutubeThumbnail(currentTrack?.url);
  const progressPercent = duration > 0 ? Math.min(100, (localProgress / duration) * 100) : 0;
  const isLyricsVisible = showLyrics || isClosingLyrics;

  return (
    <div className={`player-container ${isLyricsVisible ? 'player-lyrics-mode' : ''} ${isClosingLyrics ? 'player-lyrics-closing' : ''}`}>
      {/* Left side: Player */}
      <div className="player-main">
        <div className="artwork-wrapper">
          {effectiveMotionUrl ? (
            <MotionArtwork
              url={effectiveMotionUrl}
              fallbackThumbnail={thumbnail}
              isPlaying={isPlaying}
              className={`artwork ${currentTrack ? '' : 'idle'} ${animateCover ? 'track-transition' : ''}`}
            />
          ) : thumbnail ? (
            <img src={thumbnail} alt="Cover" className={`artwork ${currentTrack ? '' : 'idle'} ${animateCover ? 'track-transition' : ''}`} />
          ) : (
            <div className={`artwork ${currentTrack ? '' : 'idle'} ${animateCover ? 'track-transition' : ''}`} style={{ background: 'linear-gradient(135deg, var(--primary), var(--secondary))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Music size={80} color="white" opacity={0.5} />
            </div>
          )}
        </div>

        <div className="track-info">
          <h2 className="track-title">{currentTrack ? currentTrack.title : 'Aucune musique'}</h2>
          <p className="track-artist">{currentTrack ? (currentTrack.artist || 'Foxy Music Bot') : 'En attente...'}</p>
        </div>

        <div className="progress-section" style={{ width: '100%', maxWidth: 'min(100%, 45vh)', marginTop: '12px' }}>
          <div
            className="progress-container"
            style={{ cursor: currentTrack ? 'pointer' : 'default' }}
            onClick={(e) => {
              if (!currentTrack || !duration) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const clickX = e.clientX - rect.left;
              const ratio = Math.max(0, Math.min(1, clickX / rect.width));
              handleSeek(Math.round(ratio * duration));
            }}
          >
            <div className="progress-bar" style={{ width: `${progressPercent}%` }}></div>
          </div>
          <div className="time-info">
            <span>{currentTrack ? formatTime(localProgress) : '0:00'}</span>
            <span>{currentTrack && duration > 0 ? formatTime(duration) : '0:00'}</span>
          </div>
        </div>

        <div className="controls">
          <button
            className={`control-btn loop-btn ${loop ? 'active-loop' : ''}`}
            onClick={handleLoop}
            disabled={!currentTrack}
            title={loop ? "Désactiver la boucle" : "Activer la boucle"}
          >
             <Repeat size={24} />
          </button>
          
          <button 
            className="control-btn" 
            onClick={() => handleSeek(0)} 
            disabled={!currentTrack}
            title="Recommencer au début"
          >
            <SkipBack size={28} fill="currentColor" />
          </button>

          <button className="control-btn play-pause-btn" onClick={handlePauseResume} disabled={!currentTrack}>
            {isPlaying ? <Pause size={32} fill="currentColor" /> : <Play size={32} fill="currentColor" style={{ marginLeft: '4px' }} />}
          </button>

          <button className="control-btn" onClick={handleSkip} disabled={!currentTrack}>
            <SkipForward size={28} fill="currentColor" />
          </button>

          <button
            className={`control-btn lyrics-btn ${showLyrics && !isClosingLyrics ? 'active-lyrics' : ''}`}
            onClick={handleLyricsToggle}
            disabled={!currentTrack}
            title={showLyrics ? "Masquer les paroles" : "Afficher les paroles"}
          >
            {showLyrics && !isClosingLyrics ? <MicOff size={22} /> : <Mic size={22} />}
          </button>
        </div>

        <div className="volume-control">
          <span style={{ fontSize: '12px', fontWeight: 'bold' }}>VOL</span>
          <input
            type="range"
            min="10"
            max="200"
            step="10"
            value={volume || 100}
            onChange={handleVolumeChange}
            className="volume-slider"
            disabled={!currentTrack}
          />
          <span style={{ fontSize: '12px', width: '30px' }}>{volume || 100}%</span>
        </div>

        <div className="player-extras">
          <button className="player-extra-btn" onClick={handleShare} disabled={!currentTrack} title="Partager le titre en image (S)">
            <Share2 size={16} /> <span>Partager</span>
          </button>
          <button className="player-extra-btn" onClick={() => setTvMode(true)} title="Mode TV plein écran (F)">
            <Maximize2 size={16} /> <span>Mode TV</span>
          </button>
          <button className="player-extra-btn icon-only" onClick={() => setShowHelp(true)} title="Raccourcis clavier (?)">
            <Keyboard size={16} />
          </button>
        </div>
      </div>

      {tvMode && (
        <TvMode
          track={currentTrack}
          thumbnail={currentTrack ? (currentTrack.artworkUrl || getYoutubeThumbnail(currentTrack.url)) : null}
          motionUrl={effectiveMotionUrl}
          isPlaying={isPlaying}
          loop={loop}
          volume={volume}
          progress={localProgress}
          duration={duration}
          onClose={closeTv}
          onPlayPause={handlePauseResume}
          onSkip={handleSkip}
          onRestart={() => handleSeek(0)}
          onLoop={handleLoop}
          onSeek={handleSeek}
          onToggleMute={toggleMute}
          onShare={handleShare}
          hasLyrics={!!(lyrics && ((lyrics.synced && lyrics.synced.length) || lyrics.plain)) || lyricsLoading}
          renderLyrics={() => (
            <LyricsView
              lyrics={lyrics}
              currentTimeMs={lyricsTimeMs}
              onSeek={handleSeek}
              isLoading={lyricsLoading}
            />
          )}
        />
      )}
      {showHelp && <ShortcutsHelp onClose={() => setShowHelp(false)} />}

      {/* Right side: Lyrics Panel */}
      {isLyricsVisible && (
        <div className={`lyrics-panel ${isClosingLyrics ? 'lyrics-panel-closing' : ''}`}>
          {/* Dynamic Cider Fluid Aurora Backdrop - Seamless across entire panel */}
          <div className="cider-aura-wrapper" aria-hidden="true">
            <div className="cider-aura-blob blob-1" style={thumbnail ? { backgroundImage: `url(${thumbnail})` } : undefined} />
            <div className="cider-aura-blob blob-2" style={thumbnail ? { backgroundImage: `url(${thumbnail})` } : undefined} />
            <div className="cider-aura-blob blob-3" />
            <div className="cider-aura-glass" />
          </div>

          <div className="lyrics-top-bar">
            {lyrics ? (
              <div className="lyrics-panel-header">
                <span className="lyrics-panel-track">{lyrics.title}</span>
                {lyrics.artist && <span className="lyrics-panel-artist">{lyrics.artist}</span>}
              </div>
            ) : (
              <div className="lyrics-panel-header-empty" />
            )}

            <div className="lyrics-top-controls">
              {/* Lyrics Offset Fine-tuning Widget */}
              {lyrics?.synced?.length > 0 && (
                <div className="lyrics-offset-bar" title="Ajuster la synchronisation des paroles en temps réel (sauvegardé pour ce morceau)">
                  <button
                    type="button"
                    className="offset-btn"
                    onClick={() => updateSyncOffset(o => o - 1000)}
                    title="Reculer les paroles (-1s)"
                  >
                    -1s
                  </button>
                  <button
                    type="button"
                    className="offset-btn"
                    onClick={() => updateSyncOffset(o => o - 250)}
                    title="Reculer les paroles (-0.25s)"
                  >
                    -0.25s
                  </button>
                  <span className={`offset-label ${syncOffset !== 0 ? 'offset-active' : ''}`}>
                    {syncOffset === 0 ? 'Synchro ✓' : `${syncOffset > 0 ? '+' : ''}${(syncOffset / 1000).toFixed(2)}s`}
                  </span>
                  <button
                    type="button"
                    className="offset-btn"
                    onClick={() => updateSyncOffset(o => o + 250)}
                    title="Avancer les paroles (+0.25s)"
                  >
                    +0.25s
                  </button>
                  <button
                    type="button"
                    className="offset-btn"
                    onClick={() => updateSyncOffset(o => o + 1000)}
                    title="Avancer les paroles (+1s)"
                  >
                    +1s
                  </button>
                  {syncOffset !== 0 && (
                    <button
                      type="button"
                      className="offset-btn offset-reset"
                      onClick={() => updateSyncOffset(0)}
                      title="Réinitialiser le décalage (0s)"
                    >
                      ↺
                    </button>
                  )}
                  {syncOffset !== 0 && (
                    <button
                      type="button"
                      className="offset-btn offset-reset"
                      onClick={pinOffsetAsDefault}
                      title="Appliquer ce décalage à tous les titres (latence audio Discord)"
                    >
                      📌
                    </button>
                  )}
                </div>
              )}

              <div className={`lyrics-search-wrapper ${searchExpanded ? 'expanded' : ''}`}>
                <form onSubmit={handleSearchSubmit} className="lyrics-search-form">
                  <input
                    type="text"
                    placeholder="Ex: Titre - Artiste..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    disabled={searchLoading}
                    className="lyrics-search-input"
                    ref={searchInputRef}
                  />
                  <button type="button" onClick={toggleSearch} className="lyrics-search-btn" disabled={searchLoading}>
                    {searchLoading ? <Loader2 size={18} className="search-spinner" /> : <Search size={18} />}
                  </button>
                </form>
              </div>

              {/* Next Track in Queue */}
              {tracks && tracks[0] && (
                <div className="lyrics-next-track" title={`Suivant : ${tracks[0].title}`}>
                  <span className="next-label">SUIVANT</span>
                  <span className="next-title">{tracks[0].title}</span>
                </div>
              )}

              {/* Explicit Close Button */}
              <button
                type="button"
                onClick={handleLyricsToggle}
                className="lyrics-close-btn"
                title="Fermer les paroles (Échap)"
              >
                <X size={18} />
              </button>
            </div>
          </div>
          <LyricsView
            lyrics={lyrics}
            currentTimeMs={lyricsTimeMs}
            onSeek={handleSeek}
            isLoading={lyricsLoading}
          />
        </div>
      )}
    </div>
  );
}
