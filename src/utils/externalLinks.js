// Converts Spotify / Apple Music / Deezer links into plain search queries or track lists,
// so they can be played from YouTube Music / SoundCloud on any Lavalink node
// (the self-hosted node has no LavaSrc plugin).
const PlaylistParser = require('./playlistParser');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function isSpotify(url) { return /open\.spotify\.com|spotify\.link/.test(url); }
function isAppleMusic(url) { return /music\.apple\.com/.test(url); }
function isDeezer(url) { return /deezer\.com|deezer\.page\.link|link\.deezer\.com/.test(url); }

function isExternalMusicUrl(url) {
    return isSpotify(url) || isAppleMusic(url) || isDeezer(url);
}

async function followRedirect(url) {
    try {
        const res = await fetch(url, { method: 'GET', redirect: 'follow', headers: { 'User-Agent': UA } });
        return res.url || url;
    } catch {
        return url;
    }
}

async function getJson(url) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${url}`);
    return res.json();
}

// ---------- Spotify ----------

async function spotifyTrack(url) {
    // Official API (when SPOTIFY_CLIENT_ID/SECRET are set) returns "Title - Artist"
    const viaApi = await PlaylistParser.getSpotifyTrackName(url).catch(() => null);
    const id = (url.match(/\/track\/([a-zA-Z0-9]+)/) || [])[1];
    if (!id) return viaApi ? { query: viaApi } : null;

    // Embed page exposes the title and the artists without any credentials
    try {
        const res = await fetch(`https://open.spotify.com/embed/track/${id}`, { headers: { 'User-Agent': UA } });
        if (res.ok) {
            const html = await res.text();
            const title = (html.match(/"type":"track","name":"((?:[^"\\]|\\.)*)"/) || html.match(/<title>([^<]+?)(?: \| Spotify)?<\/title>/) || [])[1];
            const artistsBlock = (html.match(/"artists":\[([^\]]*)\]/) || [])[1] || '';
            const artists = [...artistsBlock.matchAll(/"name":"((?:[^"\\]|\\.)*)"/g)].map(m => JSON.parse(`"${m[1]}"`));
            const cover = (html.match(/"url":"(https:\/\/image-cdn[^"]+)"/) || [])[1] || null;
            if (title) {
                const cleanTitle = JSON.parse(`"${title.replace(/"/g, '\\"')}"`);
                return { title: cleanTitle, artist: artists.join(', '), artworkUrl: cover };
            }
        }
    } catch (e) {
        console.warn('[ExternalLinks] Spotify embed lookup failed:', e.message);
    }
    return viaApi ? { query: viaApi } : null;
}

// Albums and playlists: the embed page ships the full track list as JSON (no credentials)
async function spotifyEmbedList(type, url) {
    const id = (url.match(new RegExp(`/${type}/([a-zA-Z0-9]+)`)) || [])[1];
    if (!id) return null;
    const res = await fetch(`https://open.spotify.com/embed/${type}/${id}`, { headers: { 'User-Agent': UA } });
    if (!res.ok) return null;
    const html = await res.text();
    const json = (html.match(/<script id="__NEXT_DATA__" type="application\/json">(.+?)<\/script>/s) || [])[1];
    if (!json) return null;
    const entity = JSON.parse(json)?.props?.pageProps?.state?.data?.entity;
    if (!entity?.trackList?.length) return null;
    const images = entity.visualIdentity?.image || [];
    const cover = images.reduce((best, img) => (!best || (img.maxWidth || 0) > (best.maxWidth || 0) ? img : best), null)?.url || null;
    return {
        name: entity.name || entity.title || 'Spotify',
        tracks: entity.trackList.map(t => ({
            title: t.title,
            artist: t.subtitle || '',
            duration: t.duration || 0,
            artworkUrl: type === 'album' ? cover : null,
            isImported: true
        }))
    };
}

// ---------- Apple Music ----------

async function appleLookup(id, entity) {
    const data = await getJson(`https://itunes.apple.com/lookup?id=${id}${entity ? `&entity=${entity}&limit=200` : ''}`);
    return data.results || [];
}

function appleArtwork(r) {
    return r.artworkUrl100 ? r.artworkUrl100.replace('100x100bb', '600x600bb') : null;
}

function appleToTrack(r) {
    return {
        title: r.trackName,
        artist: r.artistName,
        duration: r.trackTimeMillis || 0,
        artworkUrl: appleArtwork(r),
        isImported: true
    };
}

async function appleTrack(url) {
    const u = new URL(url);
    const songId = u.searchParams.get('i') || (u.pathname.match(/\/song\/(?:[^/]+\/)?(\d+)/) || [])[1];
    if (!songId) return null;
    const [r] = await appleLookup(songId);
    if (!r || !r.trackName) return null;
    return { title: r.trackName, artist: r.artistName, artworkUrl: appleArtwork(r) };
}

async function appleAlbum(url) {
    const albumId = (new URL(url).pathname.match(/\/album\/(?:[^/]+\/)?(\d+)/) || [])[1];
    if (!albumId) return null;
    const results = await appleLookup(albumId, 'song');
    const album = results.find(r => r.wrapperType === 'collection');
    const tracks = results.filter(r => r.wrapperType === 'track').map(appleToTrack);
    return tracks.length ? { name: album?.collectionName || 'Album Apple Music', tracks } : null;
}

// ---------- Deezer ----------

function deezerToTrack(t, fallbackCover) {
    return {
        title: t.title,
        artist: t.artist?.name || '',
        duration: (t.duration || 0) * 1000,
        artworkUrl: t.album?.cover_xl || fallbackCover || null,
        isImported: true
    };
}

async function deezer(url) {
    if (/deezer\.page\.link|link\.deezer\.com/.test(url)) url = await followRedirect(url);
    const m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(track|album|playlist)\/(\d+)/);
    if (!m) return null;
    const [, type, id] = m;
    const data = await getJson(`https://api.deezer.com/${type}/${id}`);
    if (data.error) throw new Error(data.error.message || 'Deezer API error');
    if (type === 'track') {
        return { track: { title: data.title, artist: data.artist?.name || '', artworkUrl: data.album?.cover_xl || null } };
    }
    const cover = data.cover_xl || data.picture_xl;
    const tracks = (data.tracks?.data || []).map(t => deezerToTrack(t, cover));
    return { list: { name: data.title || 'Deezer', tracks } };
}

/**
 * Resolve an external music link.
 * @returns {Promise<null | { track: {title, artist, artworkUrl?} | {query} } | { list: {name, tracks[]} }>}
 *   null when the link is not handled (let Lavalink try the raw URL).
 */
async function resolveExternalLink(url) {
    try {
        if (isSpotify(url)) {
            if (url.includes('spotify.link')) url = await followRedirect(url);
            if (/\/track\//.test(url)) {
                const track = await spotifyTrack(url);
                return track ? { track } : null;
            }
            if (/\/album\//.test(url)) {
                const list = await spotifyEmbedList('album', url);
                return list ? { list } : null;
            }
            if (/\/playlist\//.test(url)) {
                const parsed = await PlaylistParser.parseSpotify(url).catch(() => null);
                if (parsed?.tracks?.length) return { list: parsed };
                const list = await spotifyEmbedList('playlist', url);
                return list ? { list } : null;
            }
            return null; // artists: let a node with LavaSrc try
        }
        if (isAppleMusic(url)) {
            if (/[?&]i=\d+/.test(url) || /\/song\//.test(url)) {
                const track = await appleTrack(url);
                return track ? { track } : null;
            }
            if (/\/playlist\//.test(url)) return { list: await PlaylistParser.parseAppleMusic(url) };
            if (/\/album\//.test(url)) {
                const list = await appleAlbum(url);
                return list ? { list } : null;
            }
            return null;
        }
        if (isDeezer(url)) return await deezer(url);
    } catch (e) {
        console.warn('[ExternalLinks] Resolution failed:', e.message);
    }
    return null;
}

function trackToSearch(track) {
    if (track.query) return track.query;
    return `${track.title} ${track.artist || ''}`.trim();
}

module.exports = { isExternalMusicUrl, resolveExternalLink, trackToSearch };
