// Warns the bot owner when YouTube playback starts failing repeatedly
// (plugin outdated, cipher down, OAuth token revoked...).
// Destination: ALERT_WEBHOOK_URL (Discord webhook) if set, otherwise a DM to the application owner.
const WINDOW_MS = 10 * 60 * 1000;
const THRESHOLD = 3;
const COOLDOWN_MS = 60 * 60 * 1000;

const failures = [];
let lastAlert = 0;
let clientRef = null;

function init(client) {
    clientRef = client;
}

function isYouTube(track) {
    const url = track?.url || '';
    return /youtube\.com|youtu\.be/.test(url);
}

async function send(content) {
    const webhook = process.env.ALERT_WEBHOOK_URL;
    try {
        if (webhook) {
            await fetch(webhook, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'Foxy Music · Alertes', content })
            });
            return;
        }
        if (!clientRef?.application) return;
        const app = await clientRef.application.fetch();
        const owner = app.owner?.owner?.user || app.owner; // Team or User
        if (owner?.send) await owner.send(content);
    } catch (e) {
        console.error('[Alerts] Could not deliver alert:', e.message);
    }
}

function recordPlaybackFailure(track, reason) {
    if (!isYouTube(track)) return;
    const now = Date.now();
    failures.push({ at: now, title: track.title, reason: String(reason || 'inconnu').slice(0, 200) });
    while (failures.length && now - failures[0].at > WINDOW_MS) failures.shift();

    if (failures.length >= THRESHOLD && now - lastAlert > COOLDOWN_MS) {
        lastAlert = now;
        const lines = failures.slice(-5).map(f => `• **${f.title}** : ${f.reason}`).join('\n');
        send(
            `⚠️ **YouTube échoue en boucle** (${failures.length} échecs en 10 min).\n${lines}\n\n` +
            'Pistes : mettre à jour le plugin youtube-source, vérifier le remoteCipher et le jeton OAuth dans les logs Lavalink.'
        );
    }
}

module.exports = { init, recordPlaybackFailure };
