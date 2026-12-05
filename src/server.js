const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const { getGuildConfig, updateGuildConfig } = require('./utils/db');
const { updatePanel, buildQueueState, emitQueue } = require('./utils/panelUpdater');
const { fetchLyrics, cleanTitle } = require('./utils/lyrics');
const PlaylistParser = require('./utils/playlistParser');
const {
    getQueue,
    ensureVoiceConnection,
    setupPlayerListeners: attachPlayerListeners,
    safePlayTrack,
    playNext
} = require('./commands/play');
const { isExternalMusicUrl, resolveExternalLink, trackToSearch } = require('./utils/externalLinks');
const { identify } = require('./utils/discordAuth');

function startServer(client) {
    const app = express();

    // Support SSL directly in Node.js
    const https = require('https');
    const fs = require('fs');
    const path = require('path');

    // HTTPS natif optionnel. Derrière le Cloudflare Tunnel, laisser API_HTTPS=false :
    // Cloudflare termine le TLS et le bot parle en HTTP sur le réseau local.
    let server;
    const keyPath = process.env.SSL_KEY_PATH || path.join(__dirname, '../server.key');
    const certPath = process.env.SSL_CERT_PATH || path.join(__dirname, '../server.cert');
    const httpsWanted = process.env.API_HTTPS !== 'false';
    const hasSSL = httpsWanted && fs.existsSync(keyPath) && fs.existsSync(certPath);

    if (hasSSL) {
        try {
            const crypto = require('crypto');
            const privateKey = fs.readFileSync(keyPath, 'utf8');
            const certificate = fs.readFileSync(certPath, 'utf8');
            const x509 = new crypto.X509Certificate(certificate);
            if (!x509.checkPrivateKey(crypto.createPrivateKey(privateKey))) {
                throw new Error('la clé privée ne correspond pas au certificat');
            }
            const expires = new Date(x509.validTo);
            console.log(`🔒 Certificat : ${x509.subject.replace(/\n/g, ', ')} | SAN : ${x509.subjectAltName || '-'} | expire le ${expires.toISOString()}`);
            if (expires < new Date()) {
                console.warn('⚠️ Le certificat HTTPS est EXPIRÉ : les navigateurs refuseront la connexion.');
            }
            server = https.createServer({ key: privateKey, cert: certificate }, app);
            console.log('🔒 HTTPS activé avec les certificats locaux.');
        } catch (err) {
            console.error('❌ Certificat HTTPS invalide, repli sur HTTP :', err.message);
            server = http.createServer(app);
        }
    } else {
        server = http.createServer(app);
        console.log(httpsWanted
            ? '🔓 HTTP simple activé (aucun certificat server.key / server.cert trouvé).'
            : '🔓 HTTP simple activé (API_HTTPS=false, TLS géré par le proxy).');
    }

    // Derrière Cloudflare : req.protocol / req.ip reflètent le client réel (utile pour l'OAuth)
    app.set('trust proxy', true);

    // CORS : liste d'origines séparées par des virgules dans CORS_ORIGINS, sinon tout est autorisé
    const corsOrigins = (process.env.CORS_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean);
    const corsOrigin = corsOrigins.length ? corsOrigins : '*';

    const io = new Server(server, {
        cors: {
            origin: corsOrigin,
            methods: ['GET', 'POST']
        }
    });

    // We make io globally available to emit events from play.js later
    global.io = io;

    app.use(cors({ origin: corsOrigin }));
    app.use(express.json({ limit: '10mb' }));

    // Every /api/guilds/:id route controls or reads a server: the caller must be logged in with Discord
    // and be a member of that server. Changing the server settings also needs "Manage Server".
    const membershipCache = new Map();
    async function memberOf(guildId, userId) {
        const key = `${guildId}:${userId}`;
        const hit = membershipCache.get(key);
        if (hit && hit.expires > Date.now()) return hit.member;
        const guild = client.guilds.cache.get(guildId);
        const member = guild ? await guild.members.fetch(userId).catch(() => null) : null;
        membershipCache.set(key, { member, expires: Date.now() + 5 * 60 * 1000 });
        if (membershipCache.size > 2000) membershipCache.delete(membershipCache.keys().next().value);
        return member;
    }

    app.use('/api/guilds', async (req, res, next) => {
        if (req.method === 'OPTIONS') return next();
        const guildId = req.path.split('/')[1];
        if (!/^\d{5,25}$/.test(guildId || '')) return res.status(400).json({ error: 'Serveur invalide' });

        const user = await identify(req);
        if (!user) return res.status(401).json({ error: 'Connexion Discord requise' });

        const member = await memberOf(guildId, user.id);
        if (!member) return res.status(403).json({ error: 'Tu dois être membre de ce serveur' });

        const isConfigWrite = req.method === 'POST' && /^\/\d+\/config\/?$/.test(req.path);
        if (isConfigWrite && !member.permissions.has('ManageGuild')) {
            return res.status(403).json({ error: 'Permission « Gérer le serveur » requise' });
        }
        req.discordUser = user;
        next();
    });

    // Configuration for file uploads (play-file) with graceful zero-dependency fallback
    const uploadsDir = path.join(__dirname, '../uploads');
    if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
    }

    let multerUpload = null;
    try {
        const multer = require('multer');
        const storage = multer.diskStorage({
            destination: function (req, file, cb) {
                cb(null, uploadsDir);
            },
            filename: function (req, file, cb) {
                const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
                const ext = path.extname(file.originalname);
                cb(null, `${uniqueSuffix}${ext}`);
            }
        });

        const multerInstance = multer({
            storage: storage,
            limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
            fileFilter: (req, file, cb) => {
                const supported = ['.mp3', '.m4a', '.wav', '.flac', '.ogg', '.oga', '.aac', '.opus', '.webm', '.wma'];
                const ext = path.extname(file.originalname || '').toLowerCase();
                if (supported.includes(ext) || (file.mimetype && file.mimetype.startsWith('audio/'))) {
                    cb(null, true);
                } else {
                    cb(new Error('Format de fichier non supporté. Seuls les fichiers audio sont acceptés (.mp3, .m4a, .wav, .flac, .ogg, .aac).'));
                }
            }
        });
        multerUpload = multerInstance.single('file');
        console.log('📦 Module Multer chargé avec succès pour les uploads audio.');
    } catch (_) {
        console.warn('ℹ️ Module "multer" non installé sur l\'hébergeur. Utilisation du parseur audio natif Node.js.');
    }

    // Pure Node.js multipart fallback parser (zero external dependency)
    function nativeMultipartUpload(req, res, next) {
        const contentType = req.headers['content-type'] || '';
        if (!contentType.includes('multipart/form-data')) {
            return next();
        }

        const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
        if (!boundaryMatch) {
            return res.status(400).json({ error: 'Boundary multipart manquant.' });
        }
        const boundary = (boundaryMatch[1] || boundaryMatch[2]).trim();

        const chunks = [];
        let totalSize = 0;
        const maxSize = 50 * 1024 * 1024; // 50MB

        req.on('data', chunk => {
            totalSize += chunk.length;
            if (totalSize > maxSize) {
                req.destroy(new Error('Fichier trop volumineux (max 50 Mo)'));
            } else {
                chunks.push(chunk);
            }
        });

        req.on('error', err => {
            if (!res.headersSent) res.status(400).json({ error: err.message });
        });

        req.on('end', () => {
            try {
                const body = Buffer.concat(chunks);
                const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'));
                if (headerEnd === -1) {
                    return res.status(400).json({ error: 'Format multipart invalide.' });
                }

                const headerStr = body.slice(0, headerEnd).toString('utf8');
                const filenameMatch = headerStr.match(/filename="([^"]+)"/i);
                if (!filenameMatch) {
                    return res.status(400).json({ error: 'Aucun fichier détecté dans la requête.' });
                }

                const originalname = filenameMatch[1];
                const mimeMatch = headerStr.match(/Content-Type:\s*([^\r\n]+)/i);
                const mimetype = mimeMatch ? mimeMatch[1].trim() : 'audio/mpeg';

                const supportedExts = ['.mp3', '.m4a', '.wav', '.flac', '.ogg', '.oga', '.aac', '.opus', '.webm', '.wma'];
                const ext = path.extname(originalname).toLowerCase();
                if (!supportedExts.includes(ext) && !mimetype.startsWith('audio/')) {
                    return res.status(400).json({ error: 'Format de fichier non supporté. Seuls les fichiers audio sont acceptés.' });
                }

                const dataStart = headerEnd + 4;
                const closingBoundary = Buffer.from(`\r\n--${boundary}`);
                const dataEnd = body.indexOf(closingBoundary, dataStart);
                if (dataEnd === -1) {
                    return res.status(400).json({ error: 'Fin de fichier non trouvée.' });
                }

                const fileData = body.slice(dataStart, dataEnd);
                const uniqueFilename = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
                const filePath = path.join(uploadsDir, uniqueFilename);

                fs.writeFileSync(filePath, fileData);

                req.file = {
                    fieldname: 'file',
                    originalname: originalname,
                    filename: uniqueFilename,
                    path: filePath,
                    size: fileData.length,
                    mimetype: mimetype
                };

                next();
            } catch (err) {
                console.error('[Native Upload Parse Error]', err);
                if (!res.headersSent) {
                    res.status(500).json({ error: 'Erreur lors de la lecture du fichier: ' + err.message });
                }
            }
        });
    }

    const uploadFileMiddleware = (req, res, next) => {
        if (multerUpload) {
            multerUpload(req, res, (err) => {
                if (err) {
                    console.error('[Multer Error]', err.message);
                    return res.status(400).json({ error: err.message || 'Erreur lors de l\'upload du fichier' });
                }
                next();
            });
        } else {
            nativeMultipartUpload(req, res, next);
        }
    };

    app.use('/uploads', express.static(uploadsDir));

    // Helper: récupérer un node Lavalink connecté (en ligne)
    function getIdealNode(clientInstance) {
        if (!clientInstance?.shoukaku?.nodes) return null;
        const onlineNodes = Array.from(clientInstance.shoukaku.nodes.values()).filter(n => n.state === 1);
        if (onlineNodes.length === 0) return null;
        if (typeof clientInstance.shoukaku.options?.nodeResolver === 'function') {
            try {
                const resolved = clientInstance.shoukaku.options.nodeResolver(clientInstance.shoukaku.nodes);
                if (resolved && resolved.state === 1) return resolved;
            } catch (_) {}
        }
        return onlineNodes[0];
    }

    // Helper: configurer les écouteurs sur le player Shoukaku
    function setupPlayerListeners(playerInstance, queueInstance, gId, clientInstance) {
        attachPlayerListeners(playerInstance, queueInstance, gId, clientInstance);
    }

    app.get('/', (req, res) => {
        res.send({ status: 'API Online', bot: client.user?.tag });
    });

    // Get current queue for a specific guild
    app.get('/api/bot/info', (req, res) => {
        if (!client.user) return res.status(503).json({ error: 'Bot not ready' });
        const avatarHash = client.user.avatar;
        const avatarUrl = avatarHash
            ? `https://cdn.discordapp.com/avatars/${client.user.id}/${avatarHash}.png?size=256`
            : `https://cdn.discordapp.com/embed/avatars/0.png`;
        res.json({
            id: client.user.id,
            username: client.user.username,
            avatar: avatarUrl,
            servers: client.guilds.cache.size,
            activePlayers: global.queues
                ? [...global.queues.values()].filter(q => q.currentTrack).length
                : 0
        });
    });

    app.get('/api/guilds/:id/queue', (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        res.json(buildQueueState(queue));
    });

    // Get server configuration
    app.get('/api/guilds/:id/config', (req, res) => {
        const guildId = req.params.id;
        const config = getGuildConfig(guildId);
        res.json(config);
    });

    // Update server configuration from dashboard
    app.post('/api/guilds/:id/config', (req, res) => {
        const guildId = req.params.id;
        const updates = req.body;

        // Only allow safe fields to be updated
        const allowedFields = ['twentyFourSeven', 'djRoleId', 'defaultVolume', 'autoplay'];
        const safeUpdates = {};
        for (const key of allowedFields) {
            if (updates[key] !== undefined) {
                safeUpdates[key] = updates[key];
            }
        }

        const config = updateGuildConfig(guildId, safeUpdates);

        // Apply autoplay to active queue if present
        if (safeUpdates.autoplay !== undefined && global.queues && global.queues.has(guildId)) {
            global.queues.get(guildId).autoplay = safeUpdates.autoplay;
        }

        res.json({ success: true, config });
    });

    // Get available roles for DJ selector
    app.get('/api/guilds/:id/roles', (req, res) => {
        const guild = client.guilds.cache.get(req.params.id);
        if (!guild) return res.status(404).json({ error: 'Guild not found' });

        const roles = guild.roles.cache
            .filter(r => r.id !== guild.id && !r.managed) // Exclude @everyone and bot-managed roles
            .sort((a, b) => b.position - a.position)
            .map(r => ({
                id: r.id,
                name: r.name,
                color: r.hexColor
            }));

        res.json(roles);
    });

    // --- New API for Multi-session and Voice states ---
    app.post('/api/user/guilds', (req, res) => {
        const userGuilds = req.body.guilds || [];
        const sharedGuilds = userGuilds.filter(g => client.guilds.cache.has(g.id)).map(g => {
            const botGuild = client.guilds.cache.get(g.id);
            return {
                id: g.id,
                name: botGuild.name,
                icon: botGuild.iconURL({ extension: 'png' })
            };
        });
        res.json(sharedGuilds);
    });

    app.get('/api/guilds/:id/voice', (req, res) => {
        const guild = client.guilds.cache.get(req.params.id);
        if (!guild) return res.status(404).json({ error: 'Guild not found' });

        const voiceChannels = guild.channels.cache.filter(c => c.isVoiceBased());
        const channelsData = voiceChannels.map(c => {
            return {
                id: c.id,
                name: c.name,
                position: c.position,
                rawPosition: c.rawPosition,
                parentPosition: c.parent ? c.parent.position : -1,
                parentName: c.parent ? c.parent.name : null,
                members: c.members.map(m => ({
                    id: m.id,
                    name: m.user.globalName || m.user.username,
                    avatar: m.user.displayAvatarURL({ extension: 'png' })
                }))
            };
        });

        // Sort channels like Discord: by parent category position, then by channel position within category
        channelsData.sort((a, b) => {
            if (a.parentPosition !== b.parentPosition) return a.parentPosition - b.parentPosition;
            return a.position - b.position;
        });

        const botVoiceChannel = guild.members.me?.voice?.channelId || null;
        res.json({ channels: channelsData, botVoiceChannel });
    });

    app.post('/api/guilds/:id/connect', async (req, res) => {
        const guildId = req.params.id;
        const { channelId } = req.body;

        if (!channelId) {
            return res.status(400).json({ error: 'Identifiant du salon vocal manquant.' });
        }

        const guild = client.guilds.cache.get(guildId);
        if (!guild) {
            return res.status(404).json({ error: 'Serveur Discord non trouvé.' });
        }

        const channel = guild.channels.cache.get(channelId);
        if (!channel || !channel.isVoiceBased()) {
            return res.status(400).json({ error: 'Salon vocal invalide ou introuvable.' });
        }

        // Vérifier si au moins un serveur Lavalink est en ligne
        const onlineNodes = Array.from(client.shoukaku?.nodes?.values() || []).filter(n => n.state === 1);
        if (onlineNodes.length === 0) {
            console.error(`[API /connect] Impossible de se connecter : aucun serveur Lavalink n'est connecté.`);
            return res.status(503).json({ error: 'Aucun serveur Lavalink n\'est en ligne pour le moment. Veuillez patienter ou vérifier la configuration.' });
        }

        try {
            const existingConn = client.shoukaku.connections.get(guildId);
            const currentChannelId = existingConn?.channelId || guild.members.me?.voice?.channelId || null;
            const existingPlayer = client.shoukaku.players.get(guildId);

            if (existingConn && existingConn.state === 1 && existingPlayer && currentChannelId === channelId) {
                const queue = getQueue(guildId);
                queue.player = existingPlayer;
                return res.json({ success: true, alreadyConnected: true, channelId });
            }

            await ensureVoiceConnection(client, guildId, channelId);
            res.json({ success: true, channelId });
        } catch (e) {
            console.error(`[API /connect] Erreur lors de la connexion au salon vocal ${channelId} (${guildId}):`, e);
            res.status(500).json({ error: e.message || 'Échec de la connexion au salon vocal' });
        }
    });

    app.post('/api/guilds/:id/loop', (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        if (queue) {
            queue.loop = !queue.loop;
            emitQueue(req.params.id);
            return res.json({ success: true, loop: queue.loop });
        }
        res.status(400).json({ error: 'No active player' });
    });

    // --- Web Controls ---
    app.post('/api/guilds/:id/pause', async (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        if (queue && queue.player) {
            try {
                await queue.player.setPaused(true);
            } catch (err) {
                console.error('[Pause Error]', err);
            }
            queue.player.paused = true;
            emitQueue(req.params.id);
            if (global.io) {
                global.io.to(`queue_${req.params.id}`).emit('player_position', {
                    position: queue.player.position,
                    isPlaying: false,
                    timestamp: Date.now()
                });
            }
            return res.json({ success: true, isPlaying: false });
        }
        res.status(400).json({ error: 'No active player' });
    });

    app.post('/api/guilds/:id/resume', async (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        if (queue && queue.player) {
            try {
                await queue.player.setPaused(false);
            } catch (err) {
                console.error('[Resume Error]', err);
            }
            queue.player.paused = false;
            emitQueue(req.params.id);
            if (global.io) {
                global.io.to(`queue_${req.params.id}`).emit('player_position', {
                    position: queue.player.position,
                    isPlaying: true,
                    timestamp: Date.now()
                });
            }
            return res.json({ success: true, isPlaying: true });
        }
        res.status(400).json({ error: 'No active player' });
    });

    app.post('/api/guilds/:id/skip', (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        if (queue && queue.player) {
            queue.isSkipping = true;
            queue.player.stopTrack();
            return res.json({ success: true });
        }
        res.status(400).json({ error: 'No active player' });
    });

    // Cover proxy for the dashboard's share image (canvas needs CORS). Only known artwork CDNs.
    const IMAGE_HOSTS = /(^|\.)(ytimg\.com|ggpht\.com|googleusercontent\.com|scdn\.co|spotifycdn\.com|mzstatic\.com|dzcdn\.net|sndcdn\.com|discordapp\.com|discordapp\.net)$/i;
    app.get('/api/image-proxy', async (req, res) => {
        let target;
        try {
            target = new URL(String(req.query.url || ''));
        } catch {
            return res.status(400).end();
        }
        if (target.protocol !== 'https:' || !IMAGE_HOSTS.test(target.hostname)) return res.status(403).end();
        try {
            const upstream = await fetch(target, { redirect: 'error' });
            const type = upstream.headers.get('content-type') || '';
            if (!upstream.ok || !type.startsWith('image/')) return res.status(502).end();
            const buf = Buffer.from(await upstream.arrayBuffer());
            if (buf.length > 8 * 1024 * 1024) return res.status(413).end();
            res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*' });
            res.send(buf);
        } catch {
            res.status(502).end();
        }
    });

    // Reorder the queue (drag & drop in the dashboard)
    app.post('/api/guilds/:id/queue/move', (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        const from = Number(req.body?.from);
        const to = Number(req.body?.to);
        if (!queue || !Number.isInteger(from) || !Number.isInteger(to)
            || from < 0 || to < 0 || from >= queue.tracks.length || to >= queue.tracks.length) {
            return res.status(400).json({ error: 'Position invalide' });
        }
        const [moved] = queue.tracks.splice(from, 1);
        queue.tracks.splice(to, 0, moved);
        emitQueue(guildId);
        res.json({ success: true });
    });

    // Vote to skip: the track is skipped once more than half of the listeners voted
    app.post('/api/guilds/:id/skip-vote', async (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        if (!queue || !queue.player || !queue.currentTrack) return res.status(400).json({ error: 'Aucune lecture en cours' });

        const user = await identify(req);
        if (!user) return res.status(401).json({ error: 'Connexion Discord requise pour voter' });

        const guild = client.guilds.cache.get(guildId);
        const botChannelId = client.shoukaku.connections.get(guildId)?.channelId || guild?.members?.me?.voice?.channelId;
        const channel = botChannelId ? guild?.channels.cache.get(botChannelId) : null;
        const listeners = channel ? [...channel.members.values()].filter(m => !m.user.bot) : [];
        if (!listeners.some(m => m.id === user.id)) {
            return res.status(403).json({ error: 'Rejoins le salon vocal du bot pour voter' });
        }

        if (!queue.skipVotes || queue.skipVotes.trackUrl !== queue.currentTrack.url) {
            queue.skipVotes = { trackUrl: queue.currentTrack.url, voters: new Set() };
        }
        const votes = queue.skipVotes;
        if (votes.voters.has(user.id)) votes.voters.delete(user.id);
        else votes.voters.add(user.id);
        votes.needed = Math.floor(listeners.length / 2) + 1;

        if (votes.voters.size >= votes.needed) {
            queue.skipVotes = null;
            queue.isSkipping = true;
            queue.player.stopTrack();
            return res.json({ success: true, skipped: true });
        }
        emitQueue(guildId);
        res.json({ success: true, skipped: false, count: votes.voters.size, needed: votes.needed });
    });

    // Replay a track from the history (appended to the queue, or played next with { next: true })
    app.post('/api/guilds/:id/history/replay', async (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        const index = Number(req.body?.index);
        const history = queue ? (queue.history || []).slice(-15).reverse() : [];
        const item = history[index];
        if (!item) return res.status(400).json({ error: 'Titre introuvable dans l\'historique' });

        const requestedBy = await identify(req);
        const { encoded, nodeName, ...rest } = item;
        const copy = { ...rest, encoded, nodeName, requestedBy: requestedBy || item.requestedBy || null };
        if (req.body?.next) queue.tracks.unshift(copy);
        else queue.tracks.push(copy);

        if (!queue.currentTrack && queue.player) await playNext(guildId, client);
        else emitQueue(guildId);
        res.json({ success: true });
    });

    app.post('/api/guilds/:id/play', async (req, res) => {
        const guildId = req.params.id;
        const { query } = req.body;
        if (!query) return res.status(400).json({ error: 'Missing query' });
        const requestedBy = await identify(req);

        const nodes = Array.from(client.shoukaku?.nodes?.values() || []).filter(n => n.state === 1);
        if (nodes.length === 0) return res.status(503).json({ error: 'Aucun serveur Lavalink disponible pour le moment' });

        try {
            let queue = getQueue(guildId);

            // Connect to voice channel BEFORE resolving the track so we prioritize the player's own node
            if (!queue.player) {
                try {
                    await ensureVoiceConnection(client, guildId);
                } catch (err) {
                    console.error('Failed to auto-connect voice channel:', err);
                }
            }

            if (!queue.player) {
                return res.status(400).json({ error: 'Le bot doit d\'abord être connecté à un salon vocal.' });
            }

            let finalQuery = query;
            let shouldForceFinalQuery = false;
            let externalTrack = null;

            if (!query.startsWith('http')) {
                finalQuery = `ytmsearch:${query}`;
                shouldForceFinalQuery = true;
            } else if (isExternalMusicUrl(query)) {
                // Spotify / Apple Music / Deezer -> search query (or track list) playable on every node
                const external = await resolveExternalLink(query);
                if (external?.list) {
                    const { name, tracks } = external.list;
                    if (!tracks?.length) return res.status(404).json({ error: 'No tracks in playlist' });
                    queue.tracks.push(...tracks.map(t => ({ ...t, isImported: true, requestedBy })));
                    if (!queue.currentTrack) await playNext(guildId, client);
                    else emitQueue(guildId);
                    return res.json({ success: true, playlist: { name, count: tracks.length } });
                }
                if (external?.track) {
                    externalTrack = external.track;
                    finalQuery = `ytmsearch:${trackToSearch(externalTrack)}`;
                    shouldForceFinalQuery = true;
                }
            }

            const playerNode = queue.player?.node;
            const orderedNodes = playerNode
                ? [playerNode, ...nodes.filter(n => n.name !== playerNode.name)]
                : nodes;

            let result = null;
            let resolvedNode = null;
            for (const node of orderedNodes) {
                try {
                    if (shouldForceFinalQuery) {
                        result = await node.rest.resolve(finalQuery);
                    } else {
                        let tempResult = await node.rest.resolve(query);
                        if (!tempResult || tempResult.loadType === 'empty' || tempResult.loadType === 'error') {
                            if (finalQuery !== query) {
                                tempResult = await node.rest.resolve(finalQuery);
                            }
                        }
                        result = tempResult;
                    }
                    if (result && result.loadType !== 'empty' && result.loadType !== 'error') {
                        resolvedNode = node;
                        break;
                    }
                } catch (e) {
                    console.log(`[Web Play Error] Node ${node.name} failed:`, e.message);
                }
            }

            if (!result || result.loadType === 'empty' || result.loadType === 'error') {
                return res.status(404).json({ error: 'No results found' });
            }

            let track;
            if (result.loadType === 'playlist') track = result.data.tracks[0];
            else if (result.loadType === 'track') track = result.data;
            else if (result.loadType === 'search') track = result.data[0];

            if (!track) return res.status(404).json({ error: 'No tracks in result' });

            // Normalize track object
            const trackObj = {
                title: track.info.title,
                artist: track.info.author || '',
                url: track.info.uri,
                encoded: track.encoded,
                duration: track.info.length,
                artworkUrl: externalTrack?.artworkUrl || track.info.artworkUrl || null,
                nodeName: resolvedNode?.name,
                requestedBy
            };

            queue.tracks.push(trackObj);

            // If not playing, play next immediately
            if (!queue.currentTrack) {
                const trackToPlay = queue.tracks.shift();
                queue.currentTrack = trackToPlay;

                try {
                    if (queue.player) {
                        await safePlayTrack(queue.player, trackToPlay, client, guildId);
                    }
                } catch (e) {
                    console.error('Web Play Error:', e);
                }
            }

            emitQueue(guildId);

            return res.json({ success: true, track: trackObj });
        } catch (e) {
            console.error('Lavalink search error:', e);
            return res.status(500).json({ error: 'Search failed' });
        }
    });

    app.post('/api/guilds/:id/play-file', uploadFileMiddleware, async (req, res) => {
        const guildId = req.params.id;
        if (!req.file) {
            return res.status(400).json({ error: 'Aucun fichier fourni' });
        }

        const nodes = Array.from(client.shoukaku?.nodes?.values() || []).filter(n => n.state === 1);
        if (nodes.length === 0) {
            return res.status(503).json({ error: 'Aucun serveur Lavalink disponible pour le moment' });
        }

        const guild = client.guilds.cache.get(guildId);
        if (!guild) {
            return res.status(404).json({ error: 'Serveur Discord non trouvé' });
        }

        const queue = getQueue(guildId);

        if (!queue.player) {
            try {
                await ensureVoiceConnection(client, guildId);
            } catch (err) {
                console.error('Failed to auto-connect voice channel for file play:', err);
            }
        }

        if (!queue.player) {
            return res.status(400).json({ error: 'Le bot doit d\'abord être connecté à un salon vocal.' });
        }

        try {
            let playableUrl = null;

            // Strategy 1: Relay to Discord channel to get a globally accessible CDN URL (accessible by remote Lavalink nodes)
            try {
                const textChannel = guild.channels.cache.find(c => 
                    c.isTextBased() && 
                    !c.isThread() && 
                    c.permissionsFor(guild.members.me)?.has(['ViewChannel', 'SendMessages', 'AttachFiles'])
                );

                if (textChannel) {
                    const sent = await textChannel.send({
                        content: `📁 **Fichier audio uploadé depuis le Dashboard** : \`${req.file.originalname}\``,
                        files: [{
                            attachment: req.file.path,
                            name: req.file.originalname
                        }]
                    });
                    const discordAttachment = sent.attachments.first();
                    if (discordAttachment?.url) {
                        playableUrl = discordAttachment.url;
                        console.log('[PlayFile Web] Relayed to Discord CDN successfully:', playableUrl);
                    }
                }
            } catch (discordErr) {
                console.warn('[PlayFile Web] Discord relay failed, falling back to local server URL:', discordErr.message);
            }

            // Strategy 2: Fallback to Express public/local URL
            if (!playableUrl) {
                const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
                const host = req.headers['x-forwarded-host'] || req.get('host');
                const baseUrl = process.env.PUBLIC_URL || `${protocol}://${host}`;
                playableUrl = `${baseUrl}/uploads/${path.basename(req.file.path)}`;
                console.log('[PlayFile Web] Using Express static URL:', playableUrl);
            }

            // Prioritize the player's own node
            const playerNode = queue.player?.node;
            const orderedNodes = playerNode
                ? [playerNode, ...nodes.filter(n => n.name !== playerNode.name)]
                : nodes;

            let result = null;
            let resolvedNode = null;
            for (const node of orderedNodes) {
                try {
                    const res = await node.rest.resolve(playableUrl);
                    if (res && res.loadType !== 'empty' && res.loadType !== 'error' && res.data) {
                        result = res;
                        resolvedNode = node;
                        break;
                    }
                } catch (e) {
                    console.log(`[PlayFile Web] Node ${node.name} failed to resolve:`, e.message);
                }
            }

            if (!result || !result.data) {
                return res.status(400).json({ error: 'Lavalink n\'a pas pu décoder ce fichier audio.' });
            }

            let trackToPlay = null;
            if (result.loadType === 'track') {
                trackToPlay = result.data;
            } else if (result.loadType === 'search' && Array.isArray(result.data) && result.data.length > 0) {
                trackToPlay = result.data[0];
            } else if (result.loadType === 'playlist' && result.data.tracks?.length > 0) {
                trackToPlay = result.data.tracks[0];
            }

            if (!trackToPlay) {
                return res.status(400).json({ error: 'Aucun flux audio extrait du fichier.' });
            }

            // Format clean title
            const rawName = req.file.originalname || 'Fichier audio';
            const lastDot = rawName.lastIndexOf('.');
            const baseName = lastDot > 0 ? rawName.substring(0, lastDot) : rawName;
            const cleanTitle = baseName.replace(/[_]/g, ' ').trim();

            const finalTitle = (trackToPlay.info?.title && 
                                trackToPlay.info.title !== 'Unknown title' && 
                                !trackToPlay.info.title.startsWith('http')) 
                                ? trackToPlay.info.title 
                                : cleanTitle;

            const trackObj = {
                title: finalTitle,
                artist: (trackToPlay.info?.author && trackToPlay.info.author !== 'Unknown author')
                    ? trackToPlay.info.author
                    : 'Fichier Dashboard',
                url: playableUrl,
                encoded: trackToPlay.encoded,
                duration: trackToPlay.info?.length || 0,
                artworkUrl: trackToPlay.info?.artworkUrl || null,
                nodeName: resolvedNode?.name,
                isFile: true
            };

            queue.tracks.push(trackObj);

            // If not playing, play next immediately
            if (!queue.currentTrack) {
                const toPlay = queue.tracks.shift();
                queue.currentTrack = toPlay;

                try {
                    if (queue.player) {
                        await safePlayTrack(queue.player, toPlay, client, guildId);
                    }
                } catch (e) {
                    console.error('[PlayFile Web] Play Error:', e);
                }
            }

            emitQueue(guildId);

            return res.json({ success: true, track: trackObj });
        } catch (err) {
            console.error('[PlayFile Web API Error]', err);
            return res.status(500).json({ error: 'Erreur lors du traitement du fichier: ' + err.message });
        }
    });

    app.post('/api/guilds/:id/volume', (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        const volume = req.body.volume;
        if (queue && queue.player && volume !== undefined) {
            queue.volume = Math.max(0, Math.min(200, Number(volume) || 0)); // 0 = mute (dashboard M key)
            queue.player.setGlobalVolume(queue.volume);

            emitQueue(req.params.id);
            return res.json({ success: true, volume: queue.volume });
        }
        res.status(400).json({ error: 'No active player or invalid volume' });
    });

    app.post('/api/guilds/:id/queue/remove', (req, res) => {
        const guildId = req.params.id;
        const { index } = req.body;
        const queue = global.queues ? global.queues.get(guildId) : null;
        if (!queue || index === undefined || index < 0 || index >= queue.tracks.length) {
            return res.status(400).json({ error: 'Index invalide ou file d\'attente introuvable' });
        }
        const removed = queue.tracks.splice(index, 1)[0];

        emitQueue(guildId);
        updatePanel(client, guildId);
        return res.json({ success: true, removed });
    });

    app.post('/api/guilds/:id/queue/clear', (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        if (!queue) return res.status(400).json({ error: 'File d\'attente active introuvable' });

        queue.tracks = [];

        emitQueue(guildId);
        updatePanel(client, guildId);
        return res.json({ success: true });
    });

    app.post('/api/guilds/:id/queue/shuffle', (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        if (!queue || queue.tracks.length === 0) {
            return res.status(400).json({ error: 'La file d\'attente est vide' });
        }

        // Fisher-Yates Shuffle
        for (let i = queue.tracks.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [queue.tracks[i], queue.tracks[j]] = [queue.tracks[j], queue.tracks[i]];
        }

        emitQueue(guildId);
        updatePanel(client, guildId);
        return res.json({ success: true });
    });

    app.post('/api/guilds/:id/filter', async (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        if (!queue || !queue.player) {
            return res.status(400).json({ error: 'Aucune musique en cours' });
        }

        const { filter } = req.body; // 'bassboost', 'nightcore', 'vaporwave', '8d', 'karaoke', 'clear'

        try {
            if (filter === 'clear') {
                await queue.player.clearFilters();
            } else if (filter === 'bassboost') {
                await queue.player.setFilters({
                    equalizer: [
                        { band: 0, gain: 0.65 }, { band: 1, gain: 0.45 }, { band: 2, gain: -0.45 },
                        { band: 3, gain: -0.65 }, { band: 4, gain: -0.35 }, { band: 5, gain: 0.45 },
                        { band: 6, gain: 0.55 }, { band: 7, gain: 0.6 }, { band: 8, gain: 0.6 },
                        { band: 9, gain: 0.6 }
                    ]
                });
            } else if (filter === 'nightcore') {
                await queue.player.setFilters({ timescale: { speed: 1.2, pitch: 1.2, rate: 1.0 } });
            } else if (filter === 'vaporwave') {
                await queue.player.setFilters({
                    timescale: { speed: 0.8, pitch: 0.8, rate: 1.0 },
                    tremolo: { depth: 0.3, frequency: 14.0 }
                });
            } else if (filter === '8d') {
                await queue.player.setFilters({ rotation: { rotationHz: 0.2 } });
            } else if (filter === 'karaoke') {
                await queue.player.setFilters({ karaoke: { level: 1.0, monoLevel: 1.0, filterBand: 220.0, filterWidth: 100.0 } });
            }
            return res.json({ success: true });
        } catch (err) {
            console.error(err);
            return res.status(500).json({ error: 'Erreur filtre' });
        }
    });

    // --- Lyrics ---
    app.get('/api/guilds/:id/lyrics', async (req, res) => {
        const guildId = req.params.id;
        const queue = global.queues ? global.queues.get(guildId) : null;
        if (!queue || !queue.currentTrack) {
            return res.status(404).json({ error: 'No track playing' });
        }
        const lyrics = await fetchLyrics(
            queue.currentTrack.title,
            queue.currentTrack.author || queue.currentTrack.artist || '',
            queue.currentTrack.length || queue.currentTrack.duration || 0
        );
        if (!lyrics) {
            return res.status(404).json({ error: 'Lyrics not found' });
        }
        return res.json(lyrics);
    });

    // --- Apple Music Motion Artwork (Animated Album Covers) ---
    const motionArtworkCache = new Map();

    app.get('/api/motion-artwork', async (req, res) => {
        const title = (req.query.title || '').trim();
        const artist = (req.query.artist || '').trim();
        if (!title) {
            return res.json({ motionUrl: null });
        }

        const cacheKey = `${artist.toLowerCase()}___${title.toLowerCase()}`;
        if (motionArtworkCache.has(cacheKey)) {
            const cached = motionArtworkCache.get(cacheKey);
            if (Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) {
                return res.json({ motionUrl: cached.motionUrl });
            }
        }

        try {
            const cleanedTitle = cleanTitle ? cleanTitle(title) : title;
            const query = [cleanedTitle, artist].filter(Boolean).join(' ');
            const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=3`;
            
            const itunesRes = await fetch(itunesUrl, { signal: AbortSignal.timeout(5000) });
            if (!itunesRes.ok) {
                motionArtworkCache.set(cacheKey, { motionUrl: null, timestamp: Date.now() });
                return res.json({ motionUrl: null });
            }
            const data = await itunesRes.json();
            const track = data.results?.[0];
            if (!track || !track.collectionId) {
                motionArtworkCache.set(cacheKey, { motionUrl: null, timestamp: Date.now() });
                return res.json({ motionUrl: null });
            }

            const albumUrl = `https://music.apple.com/us/album/${track.collectionId}`;
            const pageRes = await fetch(albumUrl, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
                },
                signal: AbortSignal.timeout(5000)
            });
            if (!pageRes.ok) {
                motionArtworkCache.set(cacheKey, { motionUrl: null, timestamp: Date.now() });
                return res.json({ motionUrl: null });
            }
            const html = await pageRes.text();
            const match = html.match(/"motionDetailSquare":\{.*?"video":"(https:\/\/[^"]+\.m3u8)"/);
            const motionUrl = match ? match[1] : null;

            motionArtworkCache.set(cacheKey, { motionUrl, timestamp: Date.now() });
            return res.json({ motionUrl });
        } catch (err) {
            console.error('[Motion Artwork Error]', err.message);
            motionArtworkCache.set(cacheKey, { motionUrl: null, timestamp: Date.now() });
            return res.json({ motionUrl: null });
        }
    });

    // --- Seek ---
    app.post('/api/guilds/:id/seek', async (req, res) => {
        const queue = global.queues ? global.queues.get(req.params.id) : null;
        const position = parseInt(req.body.position);
        if (!queue || !queue.player || isNaN(position)) {
            return res.status(400).json({ error: 'No active player or invalid position' });
        }
        try {
            await queue.player.seekTo(position);
            queue.player.position = position;
            if (global.io) {
                global.io.to(`queue_${req.params.id}`).emit('player_position', {
                    position,
                    isPlaying: !queue.player.paused,
                    timestamp: Date.now()
                });
            }
            return res.json({ success: true, position });
        } catch (e) {
            console.error('[Seek Error]', e);
            return res.status(500).json({ error: 'Seek failed' });
        }
    });

    // --- Playlist Import ---
    app.post('/api/guilds/:id/playlist-import', async (req, res) => {
        const guildId = req.params.id;
        const { url, channelId } = req.body;
        if (!url) return res.status(400).json({ error: 'Missing playlist URL' });

        // Emit progress events via socket
        const emitProgress = (data) => {
            if (global.io) {
                global.io.to(`queue_${guildId}`).emit('import_progress', data);
            }
        };

        try {
            emitProgress({ status: 'parsing', message: 'Analyse de la playlist...' });

            emitProgress({ status: 'parsing', message: 'Analyse de la playlist via Lavalink...' });

            const onlineNodes = Array.from(client.shoukaku?.nodes?.values() || []).filter(n => n.state === 1);
            if (onlineNodes.length === 0) throw new Error('Aucun nœud Lavalink disponible pour le moment.');

            let lavalinkResult = null;
            for (const n of onlineNodes) {
                try {
                    const res = await n.rest.resolve(url);
                    const lt = res?.loadType?.toLowerCase();
                    if (res && lt && lt !== 'empty' && lt !== 'error') {
                        lavalinkResult = res;
                        break;
                    }
                } catch (_) {}
            }

            const loadType = lavalinkResult?.loadType?.toLowerCase();

            if (!lavalinkResult || loadType === 'empty' || loadType === 'error') {
                throw new Error('Impossible de charger ce lien. Assure-toi que c\'est un lien valide (Spotify, Apple Music, etc.).');
            }

            // Handle both playlist (data.tracks) and single track (data) or search array (data)
            let rawTracks = [];
            let playlistName = 'Importation';

            if (loadType === 'playlist') {
                rawTracks = lavalinkResult.data.tracks || [];
                playlistName = lavalinkResult.data.info?.name || 'Playlist Importée';
            } else if (Array.isArray(lavalinkResult.data)) {
                rawTracks = lavalinkResult.data;
            } else if (lavalinkResult.data && lavalinkResult.data.info) {
                rawTracks = [lavalinkResult.data];
                playlistName = lavalinkResult.data.info.title || 'Titre Importé';
            }

            let result = {
                name: playlistName,
                tracks: rawTracks.map(t => ({
                    title: t.info?.title || 'Unknown',
                    artist: t.info?.author || 'Unknown',
                    duration: t.info?.length || 0,
                    artworkUrl: t.info?.artworkUrl || null,
                    url: t.info?.uri || null,
                    encoded: t.encoded || null,
                    isImported: true // Mark as imported to skip further search
                }))
            };

            if (!result || !result.tracks || result.tracks.length === 0) {
                throw new Error('Aucune piste trouvée dans cette playlist.');
            }

            emitProgress({ status: 'parsed', message: `${result.tracks.length} pistes trouvées`, total: result.tracks.length, name: result.name });

            const queue = getQueue(guildId);

            // Ensure player is connected
            if (!queue.player) {
                try {
                    await ensureVoiceConnection(client, guildId, channelId || null);
                } catch (err) {
                    console.error('Failed to auto-connect voice channel:', err);
                }
            }

            if (!queue.player) {
                return res.status(400).json({ error: 'Le bot doit d\'abord être connecté à un salon vocal.' });
            }

            const isAlreadyPlaying = !!queue.currentTrack;

            // Map imported playlist tracks to queue items
            const tracksToAdd = result.tracks.map(t => ({
                title: t.title,
                artist: t.artist,
                url: t.url || null,
                encoded: t.encoded || null,
                query: `${t.title} ${t.artist}`,
                artworkUrl: t.artworkUrl,
                duration: t.duration,
                isImported: true
            }));

            queue.tracks.push(...tracksToAdd);

            emitProgress({ status: 'done', message: `${tracksToAdd.length} pistes ajoutées à la file`, total: tracksToAdd.length, name: result.name });

            res.json({ success: true, name: result.name, count: tracksToAdd.length });

            // Start playing immediately if nothing is currently playing
            if (!isAlreadyPlaying) {
                const command = client.commands.get('play');
                if (command && command.playNext) {
                    await command.playNext(guildId, client);
                }
            } else {
                updatePanel(client, guildId);
            }

        } catch (e) {
            console.error('[Playlist Import Error]', e);
            emitProgress({ status: 'error', message: e.message || 'Import échoué' });
            return res.status(500).json({ error: e.message || 'Playlist import failed' });
        }
    });

    // --- Desktop API: Auth & Deep Linking ---
    app.get('/api/auth/discord', (req, res) => {
        // Redirect to Discord OAuth
        const clientId = process.env.CLIENT_ID;
        const redirectUri = encodeURIComponent(`${req.protocol}://${req.get('host')}/api/auth/discord/callback`);
        res.redirect(`https://discord.com/api/oauth2/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&response_type=token&scope=identify%20guilds`);
    });

    app.get('/api/auth/discord/callback', (req, res) => {
        // Note: With response_type=token, the token is in the URL hash, which the server doesn't see.
        // We serve a simple HTML page that extracts the hash and redirects to the desktop app.
        res.send(`
            <html>
                <script>
                    const hash = window.location.hash.substring(1);
                    const params = new URLSearchParams(hash);
                    const token = params.get('access_token');
                    if (token) {
                        window.location.href = 'foxymusic://auth?token=' + token;
                        // Fallback message
                        setTimeout(() => {
                            document.body.innerHTML = '<h2>Authentification réussie. Vous pouvez fermer cette fenêtre.</h2><p>Si l\\'application ne s\\'est pas ouverte, <a href="foxymusic://auth?token=' + token + '">cliquez ici</a>.</p>';
                        }, 1000);
                    } else {
                        document.body.innerHTML = '<h2>Erreur d\\'authentification</h2>';
                    }
                </script>
            </html>
        `);
    });

    // --- Desktop API: Artists ---
    const { getUserProfile, updateUserProfile } = require('./utils/db');

    app.post('/api/users/:id/artist/apply', (req, res) => {
        const userId = req.params.id;
        const profile = getUserProfile(userId);
        updateUserProfile(userId, { isArtist: true });
        res.json({ success: true, message: 'Demande soumise' });
    });

    app.get('/api/artists', (req, res) => {
        const db = require('./utils/db').readDB ? require('./utils/db').readDB() : { users: {} };
        const artists = Object.values(db.users).filter(u => u.isVerifiedArtist).map(u => u.artistProfile);
        res.json(artists);
    });

    // --- Desktop API: User Library & Imports ---
    app.get('/api/users/:id/library', (req, res) => {
        const profile = getUserProfile(req.params.id);
        res.json({
            playlists: profile.playlists,
            importedPlaylists: profile.importedPlaylists
        });
    });

    app.post('/api/users/:id/import/spotify', async (req, res) => {
        const { url } = req.body;
        const userId = req.params.id;
        if (!url) return res.status(400).json({ error: 'Missing URL' });

        try {
            const node = getIdealNode(client);
            if (!node) throw new Error('Aucun nœud Lavalink disponible pour le moment');

            const result = await node.rest.resolve(url);
            if (!result || result.loadType === 'empty' || result.loadType === 'error') {
                throw new Error('Playlist introuvable');
            }

            let rawTracks = [];
            let playlistName = 'Import Spotify';
            if (result.loadType === 'playlist') {
                rawTracks = result.data.tracks || [];
                playlistName = result.data.info?.name || playlistName;
            } else if (Array.isArray(result.data)) {
                rawTracks = result.data;
            }

            const tracksToAdd = rawTracks.map(t => ({
                title: t.info?.title,
                artist: t.info?.author,
                url: t.info?.uri,
                duration: t.info?.length,
                artworkUrl: t.info?.artworkUrl
            }));

            const profile = getUserProfile(userId);
            const updatedImports = { ...profile.importedPlaylists };
            updatedImports.spotify = updatedImports.spotify || [];
            updatedImports.spotify.push({ name: playlistName, tracks: tracksToAdd });

            updateUserProfile(userId, { importedPlaylists: updatedImports });

            res.json({ success: true, name: playlistName, count: tracksToAdd.length });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    app.post('/api/users/:id/import/apple-music', async (req, res) => {
        // Similar to Spotify import, uses the same Lavalink resolution process
        const { url } = req.body;
        const userId = req.params.id;
        if (!url) return res.status(400).json({ error: 'Missing URL' });

        try {
            const node = getIdealNode(client);
            if (!node) throw new Error('Aucun nœud Lavalink disponible pour le moment');

            const result = await node.rest.resolve(url);
            if (!result || result.loadType === 'empty' || result.loadType === 'error') {
                throw new Error('Playlist introuvable');
            }

            let rawTracks = [];
            let playlistName = 'Import Apple Music';
            if (result.loadType === 'playlist') {
                rawTracks = result.data.tracks || [];
                playlistName = result.data.info?.name || playlistName;
            } else if (Array.isArray(result.data)) {
                rawTracks = result.data;
            }

            const tracksToAdd = rawTracks.map(t => ({
                title: t.info?.title,
                artist: t.info?.author,
                url: t.info?.uri,
                duration: t.info?.length,
                artworkUrl: t.info?.artworkUrl
            }));

            const profile = getUserProfile(userId);
            const updatedImports = { ...profile.importedPlaylists };
            updatedImports.appleMusic = updatedImports.appleMusic || [];
            updatedImports.appleMusic.push({ name: playlistName, tracks: tracksToAdd });

            updateUserProfile(userId, { importedPlaylists: updatedImports });

            res.json({ success: true, name: playlistName, count: tracksToAdd.length });
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    });

    // --- Desktop API: Search & Streaming (Phase 4) ---
    app.get('/api/search', async (req, res) => {
        const { q } = req.query;
        if (!q) return res.status(400).json({ error: 'Missing query (q)' });

        try {
            const https = require('https');
            const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=15`;

            https.get(url, (response) => {
                let data = '';
                response.on('data', (chunk) => data += chunk);
                response.on('end', () => {
                    try {
                        const json = JSON.parse(data);
                        const tracks = (json.results || []).map(t => ({
                            title: t.trackName,
                            artist: t.artistName,
                            url: t.previewUrl, // Direct audio stream!
                            duration: t.trackTimeMillis || 30000,
                            artworkUrl: t.artworkUrl100 ? t.artworkUrl100.replace('100x100', '600x600') : null
                        })).filter(t => t.url);
                        res.json(tracks);
                    } catch (e) {
                        res.status(500).json({ error: 'Parse error' });
                    }
                });
            }).on('error', (e) => {
                res.status(500).json({ error: e.message });
            });
        } catch (e) {
            console.error('[API Search Error]', e);
            res.status(500).json({ error: e.message });
        }
    });

    app.get('/api/stream', async (req, res) => {
        const { q, fallback } = req.query;
        if (!q) return res.status(400).send('Missing q parameter');
        
        try {
            const play = require('play-dl');
            
            // 1. Try SoundCloud search for full song
            const searched = await play.search(q, { source: { soundcloud: 'tracks' }, limit: 1 });
            
            if (searched && searched.length > 0) {
                const stream = await play.stream(searched[0].url);
                res.setHeader('Content-Type', 'audio/mpeg');
                res.setHeader('Transfer-Encoding', 'chunked');
                stream.stream.pipe(res);
                
                stream.stream.on('error', () => {
                    if (!res.headersSent && fallback) res.redirect(fallback);
                });
                return;
            }
            
            // 2. If not found, use fallback (iTunes preview)
            if (fallback) {
                return res.redirect(fallback);
            }
            
            res.status(404).send('Not found');
        } catch (e) {
            console.error('[Stream Error]', e.message);
            if (fallback && !res.headersSent) {
                return res.redirect(fallback);
            }
            if (!res.headersSent) {
                res.status(500).send('Server Error');
            }
        }
    });

    io.on('connection', (socket) => {
        console.log('[Web] Nouveau client connecté:', socket.id);

        // Client joins a room for a specific server to get real-time queue updates
        socket.on('subscribe_queue', (guildId) => {
            socket.join(`queue_${guildId}`);
            console.log(`[Web] Client ${socket.id} abonné à queue_${guildId}`);
        });

        // Clock sync: lets the dashboard convert server timestamps into its own clock
        socket.on('clock_sync', (clientTime, ack) => {
            if (typeof ack === 'function') ack(Date.now());
        });

        socket.on('disconnect', () => {
            console.log('[Web] Client déconnecté:', socket.id);
        });
    });

    const PORT = process.env.PORT || process.env.SERVER_PORT || 3001;
    const HOST = process.env.HOST || '0.0.0.0';
    server.listen(PORT, HOST, () => {
        console.log(`🚀 Serveur Web (API/Sockets) démarré sur ${HOST}:${PORT}`);
    }).on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.warn(`⚠️ [WARNING] Le port ${PORT} est déjà utilisé par un processus fantôme sur l'hébergeur.`);
            console.warn(`Le bot Discord va quand même démarrer, mais l'API et le dashboard web seront inactifs tant que l'ancien processus n'est pas éteint.`);
        } else {
            console.error('❌ Erreur du serveur web:', err);
        }
    });

    return { app, server, io };
}

module.exports = { startServer };
