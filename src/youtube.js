// "Play Arijit Singh songs on YouTube": search YouTube, take the top video, and open it in the
// browser as a YouTube Mix (so it keeps playing similar songs and "next" works).
// The search is a normal YouTube page request from this PC; nothing else is sent anywhere.
import { runPs } from './desktop.js';

const OPEN = `Start-Process $env:ULTRON_ARG_URL; "opened"`;

export function searchUrl(query) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

// Finds the first real video (not an ad or a channel) in a YouTube results page.
export function firstVideo(html) {
  const m = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/.exec(html);
  if (!m) return null;
  const after = html.slice(m.index, m.index + 4000);
  const t = /"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(after);
  let title = null;
  if (t) {
    try { title = JSON.parse(`"${t[1]}"`); } catch { title = t[1]; }
  }
  return { id: m[1], title };
}

export function watchUrl(id, mix = true) {
  return `https://www.youtube.com/watch?v=${id}${mix ? `&list=RD${id}` : ''}`;
}

export function makeYouTubeTools({ ps = runPs, fetchImpl = fetch } = {}) {
  return {
    play_youtube: {
      check(a) {
        if (typeof a.query !== 'string' || !a.query.trim() || a.query.length > 150) {
          throw new Error('play_youtube needs {"query": "what to play"}');
        }
      },
      describe: a => `Search YouTube for "${a.query.trim()}" and play the top video${a.mix === false ? '' : ', then similar songs'}`,
      async run(a) {
        const query = a.query.trim();
        let video = null;
        try {
          const res = await fetchImpl(searchUrl(query), {
            headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36', 'accept-language': 'en' },
            signal: AbortSignal.timeout(15_000),
          });
          if (res.ok) video = firstVideo(await res.text());
        } catch {}
        if (!video) {
          // Couldn't read the results: open the search page so the user can pick.
          const r = await ps(OPEN, { ULTRON_ARG_URL: searchUrl(query) });
          return { ...r, ok: r.ok !== false, note: 'Could not pick a video automatically, so the YouTube search page is open instead.' };
        }
        const r = await ps(OPEN, { ULTRON_ARG_URL: watchUrl(video.id, a.mix !== false) });
        return { ...r, ok: r.ok !== false, playing: video.title || video.id };
      },
    },
  };
}
