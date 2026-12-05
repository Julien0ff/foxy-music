import { useEffect, useRef, useState } from 'react';
import {
  Play, SkipBack, SkipForward, MicVocal, LayoutDashboard, SlidersHorizontal,
  ListMusic, Infinity as InfinityIcon, Gamepad2, Link2, Upload, ArrowRight, Plus,
  LogIn, Sparkles, AudioLines, Headphones
} from 'lucide-react';
import './Landing.css';

// Original placeholder lyrics for the live demo (not from a real song)
const DEMO_LYRICS = [
  'Neon rivers in the midnight air',
  'Every heartbeat turning into sound',
  'We light the room with just a song',
  'Turn it up and let the city hear',
  'Foxy, play the one we love'
];
const LINE_MS = 2800;

const SOURCES = ['YouTube', 'YouTube Music', 'Spotify', 'Apple Music', 'Deezer', 'SoundCloud', 'Fichiers audio', 'Radios & liens directs'];

const FEATURES = [
  { icon: MicVocal, title: 'Paroles synchronisées', text: 'Mot par mot, façon Apple Music : remplissage karaoké, notes tenues qui brillent et pauses instrumentales animées.', className: 'span-2 feature-lyrics' },
  { icon: LayoutDashboard, title: 'Dashboard en temps réel', text: 'Contrôle la lecture depuis ton navigateur : file d\'attente, volume, salons vocaux, tout se synchronise en direct.' },
  { icon: SlidersHorizontal, title: 'Filtres audio', text: 'Bassboost, Nightcore, Vaporwave, 8D, Karaoké… en une commande.', className: 'feature-filters' },
  { icon: Link2, title: 'Colle n\'importe quel lien', text: 'Spotify, Apple Music, Deezer : titres, albums et playlists sont convertis automatiquement.' },
  { icon: ListMusic, title: 'Playlists perso', text: 'Sauvegarde tes playlists et relance-les sur n\'importe quel serveur.' },
  { icon: InfinityIcon, title: '24/7 & Autoplay', text: 'Le bot reste en vocal et enchaîne des titres similaires quand la file est vide.' },
  { icon: Gamepad2, title: 'Activité Discord', text: 'Lance le lecteur directement dans Discord, avec tout ton salon.' },
  { icon: Upload, title: 'Tes propres fichiers', text: 'MP3, FLAC, WAV, OGG… envoie un fichier et il est joué.' }
];

const COMMANDS = [
  { cmd: '/play', arg: 'https://open.spotify.com/track/…', out: 'Lecture : titre trouvé sur YouTube Music' },
  { cmd: '/filter', arg: 'nightcore', out: 'Filtre Nightcore appliqué' },
  { cmd: '/lyrics', arg: '', out: 'Paroles synchronisées affichées' },
  { cmd: '/247', arg: '', out: 'Mode 24/7 activé, je reste en vocal' }
];

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Adds .is-visible to [data-reveal] elements when they enter the viewport
function useReveal(rootRef) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const els = root.querySelectorAll('[data-reveal]');
    if (prefersReducedMotion() || !('IntersectionObserver' in window)) {
      els.forEach(el => el.classList.add('is-visible'));
      return;
    }
    const io = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { root, threshold: 0.15, rootMargin: '0px 0px -8% 0px' });
    els.forEach(el => io.observe(el));
    return () => io.disconnect();
  }, [rootRef]);
}

function DemoPlayer({ cover }) {
  const [line, setLine] = useState(0);
  const cardRef = useRef(null);

  useEffect(() => {
    const id = setInterval(() => setLine(l => (l + 1) % DEMO_LYRICS.length), LINE_MS);
    return () => clearInterval(id);
  }, []);

  // Subtle 3D tilt following the pointer
  const handleMove = (e) => {
    const el = cardRef.current;
    if (!el || prefersReducedMotion()) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty('--tilt-x', `${(-y * 8).toFixed(2)}deg`);
    el.style.setProperty('--tilt-y', `${(x * 10).toFixed(2)}deg`);
  };
  const handleLeave = () => {
    cardRef.current?.style.setProperty('--tilt-x', '0deg');
    cardRef.current?.style.setProperty('--tilt-y', '0deg');
  };

  return (
    <div className="lp-player-wrap" onPointerMove={handleMove} onPointerLeave={handleLeave}>
      <div className="lp-player" ref={cardRef} style={{ '--line-ms': `${LINE_MS}ms` }}>
        <div className="lp-player-top">
          <div className="lp-cover">
            <img src={cover} alt="" />
            <span className="lp-cover-glow" style={{ backgroundImage: `url(${cover})` }} />
          </div>
          <div className="lp-meta">
            <span className="lp-now">En cours de lecture</span>
            <strong>Midnight Neon</strong>
            <span>Foxy Sessions</span>
          </div>
          <div className="lp-eq" aria-hidden="true">
            {Array.from({ length: 5 }).map((_, i) => <i key={i} style={{ '--i': i }} />)}
          </div>
        </div>

        <div className="lp-lyrics" aria-hidden="true">
          {DEMO_LYRICS.map((text, i) => {
            const d = i - line;
            const wrapped = d < -1 ? d + DEMO_LYRICS.length : d;
            return (
              <p
                key={i}
                className={`lp-lyric ${wrapped === 0 ? 'is-active' : ''}`}
                style={{ '--d': wrapped, '--ad': Math.abs(wrapped) }}
              >
                <span className="lp-lyric-base">{text}</span>
                {wrapped === 0 && <span className="lp-lyric-fill" key={`f-${line}`}>{text}</span>}
              </p>
            );
          })}
        </div>

        <div className="lp-progress"><span key={line} /></div>
        <div className="lp-controls" aria-hidden="true">
          <SkipBack size={18} />
          <span className="lp-play"><Play size={20} fill="currentColor" /></span>
          <SkipForward size={18} />
        </div>
      </div>
    </div>
  );
}

function CommandDemo() {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setIdx(i => (i + 1) % COMMANDS.length), 3400);
    return () => clearInterval(id);
  }, []);
  const c = COMMANDS[idx];
  return (
    <div className="lp-terminal" data-reveal>
      <div className="lp-terminal-bar"><i /><i /><i /><span># musique</span></div>
      <div className="lp-terminal-body" key={idx}>
        <div className="lp-cmd-line">
          <span className="lp-cmd">{c.cmd}</span>
          {c.arg && <span className="lp-arg">{c.arg}</span>}
          <span className="lp-caret" />
        </div>
        <div className="lp-cmd-out">
          <span className="lp-bot-dot" />
          {c.out}
        </div>
      </div>
      <div className="lp-cmd-tabs">
        {COMMANDS.map((x, i) => (
          <button key={x.cmd} className={i === idx ? 'active' : ''} onClick={() => setIdx(i)}>{x.cmd}</button>
        ))}
      </div>
    </div>
  );
}

export default function Landing({ botInfo, oauthUrl, inviteUrl }) {
  const rootRef = useRef(null);
  const heroRef = useRef(null);
  const [scrolled, setScrolled] = useState(false);
  useReveal(rootRef);

  const cover = botInfo?.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png';

  const handleScroll = (e) => setScrolled(e.currentTarget.scrollTop > 24);

  const handleHeroMove = (e) => {
    const el = heroRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  };

  const handleAnchor = (e) => {
    const target = document.querySelector(e.currentTarget.getAttribute('href'));
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  return (
    <div className="lp-root" ref={rootRef} onScroll={handleScroll}>
      <div className="lp-bg" aria-hidden="true">
        <div className="lp-orb o1" /><div className="lp-orb o2" /><div className="lp-orb o3" />
        <div className="lp-grain" />
      </div>

      <nav className={`lp-nav ${scrolled ? 'is-scrolled' : ''}`}>
        <a className="lp-brand" href="#top" onClick={handleAnchor}>
          <img src={cover} alt="" />
          <span>Foxy Music</span>
        </a>
        <div className="lp-nav-links">
          <a href="#features" onClick={handleAnchor}>Fonctionnalités</a>
          <a href="#sources" onClick={handleAnchor}>Sources</a>
          <a href="#commands" onClick={handleAnchor}>Commandes</a>
        </div>
        <a className="lp-btn lp-btn-small" href={oauthUrl} target="_blank" rel="noopener noreferrer">
          <LogIn size={16} /> Se connecter
        </a>
      </nav>

      <header className="lp-hero" id="top" ref={heroRef} onPointerMove={handleHeroMove}>
        <div className="lp-spotlight" aria-hidden="true" />
        <div className="lp-hero-text">
          <span className="lp-badge lp-in" style={{ '--delay': '0ms' }}>
            <Sparkles size={14} /> Bot musical pour Discord
          </span>
          <h1 className="lp-title">
            <span className="lp-in" style={{ '--delay': '80ms' }}>Ta musique.</span>
            <span className="lp-in" style={{ '--delay': '180ms' }}>Ton serveur.</span>
            <span className="lp-in lp-gradient-text" style={{ '--delay': '280ms' }}>En temps réel.</span>
          </h1>
          <p className="lp-lead lp-in" style={{ '--delay': '400ms' }}>
            Foxy Music joue tes titres en haute qualité dans tes salons vocaux, avec un dashboard web,
            des paroles synchronisées mot par mot et le support de tous tes liens.
          </p>
          <div className="lp-cta lp-in" style={{ '--delay': '520ms' }}>
            <a className="lp-btn" href={oauthUrl} target="_blank" rel="noopener noreferrer">
              Ouvrir le dashboard <ArrowRight size={18} />
            </a>
            <a className="lp-btn lp-btn-ghost" href={inviteUrl} target="_blank" rel="noopener noreferrer">
              <Plus size={18} /> Ajouter à Discord
            </a>
          </div>
          {botInfo?.servers > 0 && (
            <div className="lp-stats lp-in" style={{ '--delay': '640ms' }}>
              <div><strong>{botInfo.servers}</strong><span>serveurs</span></div>
              {botInfo.activePlayers > 0 && (
                <div><strong className="lp-live">{botInfo.activePlayers}</strong><span>en écoute maintenant</span></div>
              )}
            </div>
          )}
        </div>
        <div className="lp-in lp-hero-visual" style={{ '--delay': '300ms' }}>
          <DemoPlayer cover={cover} />
        </div>
        <a className="lp-scroll-hint" href="#sources" onClick={handleAnchor} aria-label="Défiler">
          <span />
        </a>
      </header>

      <section className="lp-marquee-section" id="sources">
        <p className="lp-kicker" data-reveal>Colle un lien, Foxy s'occupe du reste</p>
        <div className="lp-marquee" aria-label={SOURCES.join(', ')}>
          <div className="lp-marquee-track">
            {[...SOURCES, ...SOURCES].map((s, i) => (
              <span key={i} className="lp-source" aria-hidden={i >= SOURCES.length}>
                <AudioLines size={16} /> {s}
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section" id="features">
        <div className="lp-section-head" data-reveal>
          <span className="lp-kicker">Fonctionnalités</span>
          <h2>Tout ce qu'il faut pour écouter ensemble</h2>
        </div>
        <div className="lp-bento">
          {FEATURES.map(({ icon: Icon, title, text, className = '' }, i) => (
            <article key={title} className={`lp-card ${className}`} data-reveal style={{ '--stagger': `${(i % 4) * 80}ms` }}>
              <div className="lp-card-icon"><Icon size={22} /></div>
              <h3>{title}</h3>
              <p>{text}</p>
              {className.includes('feature-lyrics') && (
                <div className="lp-mini-lyrics" aria-hidden="true">
                  <span>Every heartbeat turning</span>
                  <span className="hot">into sound</span>
                  <span className="dots"><i /><i /><i /></span>
                </div>
              )}
              {className.includes('feature-filters') && (
                <div className="lp-mini-eq" aria-hidden="true">
                  {Array.from({ length: 14 }).map((_, j) => <i key={j} style={{ '--j': j }} />)}
                </div>
              )}
            </article>
          ))}
        </div>
      </section>

      <section className="lp-section lp-split" id="commands">
        <div className="lp-section-head left" data-reveal>
          <span className="lp-kicker">Commandes</span>
          <h2>Des slash commands simples</h2>
          <p>
            Tape <code>/play</code> avec un titre ou un lien et c'est parti. Filtres, paroles, playlists,
            mode 24/7 : tout est à une commande près, ou à un clic dans le dashboard.
          </p>
        </div>
        <CommandDemo />
      </section>

      <section className="lp-final" data-reveal>
        <Headphones size={40} className="lp-final-icon" />
        <h2>Prêt à lancer la musique ?</h2>
        <p>Connecte-toi avec Discord pour contrôler Foxy depuis ton navigateur.</p>
        <div className="lp-cta center">
          <a className="lp-btn" href={oauthUrl} target="_blank" rel="noopener noreferrer">
            <LogIn size={18} /> Se connecter avec Discord
          </a>
          <a className="lp-btn lp-btn-ghost" href="foxymusic://open">Ouvrir l'application</a>
        </div>
      </section>

      <footer className="lp-footer">
        <span>© {new Date().getFullYear()} Foxy Music</span>
        <div>
          <a href="#/terms-of-service">Conditions d'utilisation</a>
          <a href="#/privacy-policy">Politique de confidentialité</a>
        </div>
      </footer>
    </div>
  );
}
