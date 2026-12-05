/**
 * Utilitaire de récupération de paroles via LrcLib.net (API gratuite, sans clé)
 * Supporte les paroles synchronisées (LRC) et plain-text.
 */

/**
 * Nettoie le titre d'une musique YouTube pour améliorer la recherche
 * Ex: "SOLEIL - Charlie Winston (Official Video)" -> "SOLEIL Charlie Winston"
 */
function cleanTitle(title) {
    if (!title) return '';
    let cleaned = title
        .replace(/\(.*?\)/g, '')           // Retire les parenthèses
        .replace(/\[.*?\]/g, '')           // Retire les crochets
        .replace(/【.*?】/g, '')           // Retire les crochets japonais
        .replace(/official\s*(music|lyric)?\s*(video|audio)?/gi, '')
        .replace(/lyrics?/gi, '')
        .replace(/audio/gi, '')
        .replace(/hq|hd|4k|8k/gi, '')
        .replace(/ft\.|feat\./gi, '')
        .replace(/[-_|]/g, ' ')            // Remplace les séparateurs par des espaces
        .replace(/\s{2,}/g, ' ')           // Normalise les espaces multiples
        .trim();
    return cleaned;
}

function extractArtistAndTitle(rawTitle) {
    // Essaie d'extraire "Artiste - Titre" ou "Titre - Artiste"
    const match = rawTitle.match(/^(.+?)\s*[-|–—]\s*(.+)$/);
    if (match) {
        return { artist: cleanTitle(match[1]), track: cleanTitle(match[2]) };
    }
    return { artist: '', track: cleanTitle(rawTitle) };
}

function tagToMs(min, sec, frac) {
    let ms = 0;
    if (frac) {
        if (frac.length === 1) ms = parseInt(frac, 10) * 100;
        else if (frac.length === 2) ms = parseInt(frac, 10) * 10;
        else ms = parseInt(frac.slice(0, 3), 10);
    }
    return (parseInt(min, 10) * 60 + parseInt(sec, 10)) * 1000 + ms;
}

/**
 * Enhanced LRC (A2 extension): "<mm:ss.xx>Word <mm:ss.xx>word" inside a line gives
 * the real start of every word or syllable. Returns { text, syllables } or null.
 * Each syllable keeps its trailing space so the dashboard can rebuild the words.
 */
function parseWordTags(text, globalOffset) {
    const tagRegex = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
    const tags = [];
    let m;
    while ((m = tagRegex.exec(text)) !== null) {
        tags.push({ time: tagToMs(m[1], m[2], m[3]) + globalOffset, index: m.index, end: m.index + m[0].length });
    }
    if (tags.length === 0) return null;

    const syllables = [];
    for (let i = 0; i < tags.length; i++) {
        const segment = text.slice(tags[i].end, tags[i + 1] ? tags[i + 1].index : text.length);
        if (!segment.trim()) continue; // a trailing tag only marks the end of the previous word
        syllables.push({
            text: segment,
            start: tags[i].time,
            end: tags[i + 1] ? tags[i + 1].time : null
        });
    }
    if (syllables.length === 0) return null;
    return { text: syllables.map(s => s.text).join('').replace(/\s+/g, ' ').trim(), syllables };
}

/**
 * Parse le format LRC en un tableau d'objets { time (ms), text }
 * Format LRC : [mm:ss.xx] Texte de la ligne
 */
function parseLrc(lrcText) {
    if (!lrcText) return [];
    const lines = [];
    let globalOffset = 0;

    // Check for [offset:+/-ms] tag
    const offsetMatch = lrcText.match(/\[offset:\s*([+-]?\d+)\]/i);
    if (offsetMatch) {
        globalOffset = parseInt(offsetMatch[1], 10) || 0;
    }

    const timestampRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

    for (const rawLine of lrcText.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;

        // Skip metadata tags like [ti:], [ar:], [al:], [by:], [offset:], [length:], etc.
        if (/^\[(ti|ar|al|by|offset|length|re|ve):/i.test(trimmed)) {
            continue;
        }

        const timestamps = [];
        let match;
        // Collect all timestamps on this line (supports repeated lines like [00:10.50][00:20.50]Chorus)
        while ((match = timestampRegex.exec(trimmed)) !== null) {
            const minutes = parseInt(match[1], 10);
            const seconds = parseInt(match[2], 10);
            let ms = 0;
            if (match[3]) {
                if (match[3].length === 1) ms = parseInt(match[3], 10) * 100;
                else if (match[3].length === 2) ms = parseInt(match[3], 10) * 10;
                else ms = parseInt(match[3].slice(0, 3), 10);
            }
            const time = (minutes * 60 + seconds) * 1000 + ms + globalOffset;
            timestamps.push(time);
        }
        timestampRegex.lastIndex = 0;

        const rawText = trimmed.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim();
        const wordSync = timestamps.length === 1 ? parseWordTags(rawText, globalOffset) : null;
        const text = wordSync ? wordSync.text : rawText.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();

        if (text && timestamps.length > 0) {
            for (const t of timestamps) {
                if (t >= 0) {
                    lines.push(wordSync ? { time: t, text, syllables: wordSync.syllables } : { time: t, text });
                }
            }
        }
    }

    return lines.sort((a, b) => a.time - b.time);
}

/**
 * Recherche des paroles pour un titre donné.
 * Retourne un objet { title, artist, plain, synced }
 * - plain: string de paroles brutes (non synchronisées)
 * - synced: tableau [{ time: ms, text: string }] (vide si non dispo)
 */
async function fetchLrclib(trackTitle, artistName = '', durationMs = 0) {
    let finalArtist = artistName;
    let finalTrack = trackTitle;

    if (!finalArtist) {
        const extracted = extractArtistAndTitle(trackTitle);
        if (extracted.artist) {
            finalArtist = extracted.artist;
            finalTrack = extracted.track;
        } else {
            finalTrack = cleanTitle(trackTitle);
        }
    } else {
        finalTrack = cleanTitle(trackTitle);
        finalArtist = cleanTitle(artistName);
    }

    const query = finalArtist ? `${finalTrack} ${finalArtist}` : finalTrack;
    
    // Timeout function to avoid hanging requests
    const fetchWithTimeout = (url, options, timeout = 3000) => {
        return Promise.race([
            fetch(url, options),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), timeout))
        ]);
    };

    const headers = { 'User-Agent': 'Foxy Music Bot/2.1 (https://github.com/Julien0ff/foxy-music)' };

    try {
        let best = null;

        // 1. Essayer /api/get si on a l'artiste et le titre pour un match exact très rapide
        if (finalArtist && finalTrack) {
            // Try both orders: Artist - Track and Track - Artist
            for (const [a, t] of [[finalArtist, finalTrack], [finalTrack, finalArtist]]) {
                let getUrl = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(a)}&track_name=${encodeURIComponent(t)}`;
                if (durationMs > 0) getUrl += `&duration=${Math.round(durationMs / 1000)}`;
                try {
                    const getRes = await fetchWithTimeout(getUrl, { headers }, 1500);
                    if (getRes.ok) {
                        best = await getRes.json();
                        break;
                    }
                } catch (err) {}
            }
        }

        // 2. Si pas de match exact, utiliser la recherche libre
        if (!best) {
            const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
            const searchRes = await fetchWithTimeout(searchUrl, { headers }, 3000);
            
            if (searchRes.ok) {
                const results = await searchRes.json();
                if (results && results.length > 0) {
                    const targetSec = durationMs > 0 ? Math.round(durationMs / 1000) : 0;
                    const syncedResults = results.filter(r => !!r.syncedLyrics);

                    if (syncedResults.length > 0) {
                        if (targetSec > 0) {
                            syncedResults.sort((a, b) => Math.abs((a.duration || 0) - targetSec) - Math.abs((b.duration || 0) - targetSec));
                        }
                        const nameMatches = r => r.trackName && r.trackName.toLowerCase().includes(finalTrack.toLowerCase());
                        const durationOk = r => !targetSec || Math.abs((r.duration || 0) - targetSec) <= 3;
                        // Prefer word-timed (enhanced LRC) versions when one matches as well
                        best = syncedResults.find(r => nameMatches(r) && durationOk(r) && /<\d{1,3}:\d{2}/.test(r.syncedLyrics))
                            || syncedResults.find(nameMatches)
                            || syncedResults[0];
                    } else {
                        best = results.find(r => r.plainLyrics) || results[0];
                    }
                }
            }
        }

        if (!best) return null;

        const synced = best.syncedLyrics ? parseLrc(best.syncedLyrics) : [];
        return {
            title: best.trackName || finalTrack,
            artist: best.artistName || '',
            album: best.albumName || '',
            duration: best.duration || 0,
            plain: best.plainLyrics || null,
            synced,
            wordSynced: synced.some(l => l.syllables),
            source: 'lrclib'
        };

    } catch (e) {
        console.error('[Lyrics] Erreur lors de la récupération des paroles:', e.message);
        return null;
    }
}

// ---------- NetEase Cloud Music (word-timed "YRC" lyrics, unofficial public API) ----------

const NETEASE_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
    Referer: 'https://music.163.com'
};

function normalize(str) {
    return (str || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\(.*?\)|\[.*?\]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function looselyEqual(a, b) {
    const x = normalize(a);
    const y = normalize(b);
    return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

// Credit lines NetEase adds to its lyrics (lyricist, composer, producer...)
const CREDIT_LINE = /^(作词|作曲|编曲|制作人|制作|混音|母带|录音|和声|吉他|贝斯|鼓|键盘|弦乐|监制|出品|发行|OP|SP|Lyricist|Composer|Producer|Written by|Lyrics by|Music by|Arranged by|Mixed by|Mastered by)\s*[:：]/i;

/**
 * YRC: "[lineStart,lineDur](wordStart,wordDur,0)word(wordStart,wordDur,0)word ..."
 * Returns lines in the same shape as parseLrc with word timings: { time, text, syllables[] }.
 */
function parseYrc(yrc) {
    const lines = [];
    for (const raw of (yrc || '').split(/\r?\n/)) {
        const head = raw.match(/^\[(\d+),(\d+)\]/);
        if (!head) continue; // JSON metadata lines start with "{"
        const syllables = [];
        const wordRegex = /\((\d+),(\d+),\d+\)([^(]*)/g;
        let m;
        while ((m = wordRegex.exec(raw.slice(head[0].length))) !== null) {
            if (!m[3]) continue;
            const start = parseInt(m[1], 10);
            syllables.push({ text: m[3], start, end: start + parseInt(m[2], 10) });
        }
        const text = syllables.map(x => x.text).join('').replace(/\s+/g, ' ').trim();
        if (!text || CREDIT_LINE.test(text)) continue;
        lines.push({ time: parseInt(head[1], 10), text, syllables });
    }
    return lines.sort((a, b) => a.time - b.time);
}

async function fetchNeteaseWordSynced(track, artist, durationMs) {
    if (!track) return null;
    const timeout = (ms) => AbortSignal.timeout(ms);
    const q = encodeURIComponent(`${track} ${artist || ''}`.trim());
    const search = await (await fetch(`https://music.163.com/api/search/get?s=${q}&type=1&limit=10`, { headers: NETEASE_HEADERS, signal: timeout(3000) })).json();
    const songs = search?.result?.songs || [];

    // Strict match: same title and one matching artist, no remix/live/instrumental version unless asked,
    // closest duration first (within 8s). The first candidates that actually have YRC lyrics win.
    const variant = /instrumental|remix|karaoke|acoustic|live|cover|sped up|slowed|nightcore/i;
    const wantsVariant = variant.test(track);
    const gap = (sg) => (durationMs && sg.duration ? Math.abs(sg.duration - durationMs) : 0);
    const candidates = songs
        .filter(sg => looselyEqual(sg.name, track)
            && (wantsVariant || !variant.test(sg.name))
            && (!artist || (sg.artists || []).some(a => looselyEqual(a.name, artist)))
            && gap(sg) <= 8000)
        .sort((a, b) => gap(a) - gap(b))
        .slice(0, 3);

    for (const song of candidates) {
        const data = await (await fetch(`https://music.163.com/api/song/lyric/v1?id=${song.id}&lv=1&yv=1&tv=-1`, { headers: NETEASE_HEADERS, signal: timeout(3000) })).json();
        const lines = parseYrc(data?.yrc?.lyric);
        if (lines.length >= 4) {
            return { title: song.name, artist: (song.artists || []).map(a => a.name).join(', '), synced: lines };
        }
    }
    return null;
}

// ---------- Combined lookup ----------

const cache = new Map();
const CACHE_TTL = 6 * 60 * 60 * 1000;

/**
 * LRCLIB first (line-synced, sometimes word-synced), NetEase in parallel for real word timings.
 * Returns { title, artist, album, duration, plain, synced, wordSynced, source }.
 */
async function fetchLyrics(trackTitle, artistName = '', durationMs = 0) {
    const key = `${trackTitle}|${artistName}|${Math.round((durationMs || 0) / 2000)}`;
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;

    let track = cleanTitle(trackTitle);
    let artist = artistName ? cleanTitle(artistName) : '';
    if (!artist) {
        const extracted = extractArtistAndTitle(trackTitle);
        if (extracted.artist) {
            artist = extracted.artist;
            track = extracted.track;
        }
    }
    // YouTube channels often end with " - Topic" or "VEVO"
    artist = artist.replace(/\s*-?\s*topic$/i, '').replace(/vevo$/i, '').trim();

    const [lrclib, netease] = await Promise.all([
        fetchLrclib(trackTitle, artistName, durationMs).catch(() => null),
        fetchNeteaseWordSynced(track, artist, durationMs).catch((e) => {
            console.warn('[Lyrics] NetEase lookup failed:', e.message);
            return null;
        })
    ]);

    let value = lrclib;
    if (netease && !lrclib?.wordSynced) {
        value = {
            title: lrclib?.title || netease.title,
            artist: lrclib?.artist || netease.artist,
            album: lrclib?.album || '',
            duration: lrclib?.duration || Math.round((durationMs || 0) / 1000),
            plain: lrclib?.plain || netease.synced.map(l => l.text).join('\n'),
            synced: netease.synced,
            wordSynced: true,
            source: 'netease'
        };
    }

    cache.set(key, { value, expires: Date.now() + (value ? CACHE_TTL : 10 * 60 * 1000) });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return value;
}

module.exports = { fetchLyrics, parseLrc, parseYrc, cleanTitle, extractArtistAndTitle };
