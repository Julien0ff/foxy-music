// Resolves the Discord user behind a dashboard request (Authorization: Bearer <OAuth token>).
// Results are cached so Discord's API is hit at most once every 10 minutes per token.
const cache = new Map();
const TTL = 10 * 60 * 1000;

async function identify(req) {
    const header = req.headers?.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) return null;

    const hit = cache.get(token);
    if (hit && hit.expires > Date.now()) return hit.user;

    try {
        const res = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) {
            cache.set(token, { user: null, expires: Date.now() + 60 * 1000 });
            return null;
        }
        const u = await res.json();
        const user = {
            id: u.id,
            username: u.global_name || u.username,
            avatar: u.avatar
                ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64`
                : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(u.id) >> 22n) % 6}.png`
        };
        cache.set(token, { user, expires: Date.now() + TTL });
        if (cache.size > 500) cache.delete(cache.keys().next().value);
        return user;
    } catch {
        return null;
    }
}

function userFromDiscord(user) {
    if (!user) return null;
    return {
        id: user.id,
        username: user.globalName || user.username,
        avatar: user.displayAvatarURL ? user.displayAvatarURL({ size: 64, extension: 'png' }) : null
    };
}

module.exports = { identify, userFromDiscord };
