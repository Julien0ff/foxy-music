// Saves active queues to disk so a bot restart (update, crash, Pelican reboot) resumes playback
// where it stopped: same voice channel, same track, same position, same upcoming tracks.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'data', 'queues.json');
const MAX_AGE_MS = 30 * 60 * 1000; // older snapshots are ignored on restore

let clientRef = null;
let saveTimer = null;
let frozen = false; // set on shutdown: leaving voice must not overwrite the final snapshot

function snapshot() {
    const out = {};
    if (!global.queues || !clientRef?.shoukaku) return out;
    for (const [guildId, q] of global.queues.entries()) {
        if (!q.currentTrack && (!q.tracks || q.tracks.length === 0)) continue;
        const channelId = clientRef.shoukaku.connections.get(guildId)?.channelId
            || clientRef.guilds.cache.get(guildId)?.members?.me?.voice?.channelId;
        if (!channelId) continue;
        out[guildId] = {
            channelId,
            currentTrack: q.currentTrack || null,
            position: q.player ? q.player.position || 0 : 0,
            paused: !!q.player?.paused,
            tracks: q.tracks || [],
            history: (q.history || []).slice(-15),
            volume: q.volume ?? 100,
            loop: !!q.loop,
            autoplay: !!q.autoplay
        };
    }
    return out;
}

function saveNow(final = false) {
    if (frozen) return;
    if (final) frozen = true;
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify({ savedAt: Date.now(), guilds: snapshot() }));
    } catch (e) {
        console.error('[Persistence] Save failed:', e.message);
    }
}

function scheduleSave() {
    if (saveTimer || frozen) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveNow();
    }, 2000);
}

function init(client) {
    clientRef = client;
    global.onQueueChanged = scheduleSave;
    // Positions move continuously: refresh the snapshot regularly while something plays
    setInterval(() => {
        if (global.queues && [...global.queues.values()].some(q => q.currentTrack)) saveNow();
    }, 15000).unref();
}

async function restore(client) {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
    } catch {
        return;
    }
    if (!data?.guilds || Date.now() - (data.savedAt || 0) > MAX_AGE_MS) return;

    const { getQueue, ensureVoiceConnection, playNext } = require('../commands/play');
    const { getGuildConfig } = require('./db');

    for (const [guildId, saved] of Object.entries(data.guilds)) {
        try {
            const guild = client.guilds.cache.get(guildId);
            const channel = guild?.channels.cache.get(saved.channelId);
            if (!channel) continue;
            const hasListeners = channel.members.some(m => !m.user.bot);
            if (!hasListeners && !getGuildConfig(guildId).twentyFourSeven) continue;

            const queue = getQueue(guildId);
            queue.tracks = [saved.currentTrack, ...(saved.tracks || [])].filter(Boolean);
            queue.history = saved.history || [];
            queue.volume = saved.volume ?? 100;
            queue.loop = saved.loop;
            queue.autoplay = saved.autoplay;
            queue.currentTrack = null;

            await ensureVoiceConnection(client, guildId, saved.channelId);
            const track = await playNext(guildId, client);
            if (track && saved.position > 5000 && queue.player) {
                setTimeout(() => {
                    queue.player?.seekTo(saved.position).catch(() => {});
                    if (saved.paused) queue.player?.setPaused(true).catch(() => {});
                }, 1500);
            }
            console.log(`[Persistence] Restored queue for ${guild.name} (${queue.tracks.length + 1} tracks)`);
        } catch (e) {
            console.error(`[Persistence] Could not restore guild ${guildId}:`, e.message);
        }
    }
}

module.exports = { init, restore, saveNow };
