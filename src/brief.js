// Phase 4: the morning brief ("good morning"): date and time, today's reminders, messages from
// your contacts since the last brief, and the weather if you turned it on.
// Weather is the one part that uses the internet: it asks Open-Meteo (free, no account) for the
// city you set with set_weather_city. Nothing about you is sent besides the city name.
// Calendar is not included: reading Google or Outlook calendars needs an account sign-in.
import { readNotifications, defaultDbPath } from './notifications.js';
import { matchContact } from './messages.js';

const WEATHER = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'light showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'snow showers',
  95: 'thunderstorms', 96: 'thunderstorms with hail', 99: 'thunderstorms with hail',
};

export async function fetchWeather(city, fetchImpl = fetch) {
  const get = async url => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`weather service returned HTTP ${res.status}`);
    return res.json();
  };
  const geo = await get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`);
  const place = geo.results?.[0];
  if (!place) throw new Error(`couldn't find the city "${city}"`);
  const f = await get(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}`
    + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code'
    + '&timezone=auto&forecast_days=1');
  return {
    place: [place.name, place.admin1].filter(Boolean).join(', '),
    now: `${Math.round(f.current.temperature_2m)}°C, ${WEATHER[f.current.weather_code] || 'unknown conditions'}`,
    today: `${WEATHER[f.daily.weather_code[0]] || 'mixed'}, ${Math.round(f.daily.temperature_2m_min[0])} to ${Math.round(f.daily.temperature_2m_max[0])}°C`,
    rainChance: f.daily.precipitation_probability_max?.[0] != null ? `${f.daily.precipitation_probability_max[0]}%` : 'unknown',
  };
}

export function makeBrief({ settings, reminders, dbPath = defaultDbPath(), read = readNotifications, fetchImpl = fetch }) {
  return {
    morning_brief: {
      describe: () => 'Give your morning brief: date, today\'s reminders, overnight messages from your contacts, and the weather if it is on',
      async run() {
        const now = new Date();
        const s = await settings.load();
        const out = {
          ok: true,
          date: now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }),
          time: now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
          reminders: (await reminders.today(now)) ?? [],
        };
        if (!out.reminders.length) out.reminders = 'No reminders for today.';

        // Messages since the last brief, or the last 12 hours, from the contacts you chose.
        const since = new Date(Math.max(now - 12 * 3600e3, s.lastBrief ? new Date(s.lastBrief).getTime() : 0));
        try {
          const notes = await read({ dbPath, since });
          const mine = s.readAloud.everyone ? notes : notes.filter(n => matchContact(n, s.readAloud.contacts));
          const byChat = {};
          for (const n of mine) byChat[n.title] = (byChat[n.title] || 0) + 1;
          out.messages = mine.length
            ? { total: mine.length, fromChats: byChat, latest: mine.slice(-5).map(n => `${n.title}: ${(n.text || '').slice(0, 150)}`) }
            : (s.readAloud.contacts.length || s.readAloud.everyone ? 'No new WhatsApp messages from your contacts.' : 'No contacts chosen for messages yet (use set_read_aloud).');
          if (notes.length > mine.length) out.otherMessages = notes.length - mine.length;
        } catch {
          out.messages = "Couldn't read Windows notifications on this PC.";
        }

        if (s.weatherCity) {
          try { out.weather = await fetchWeather(s.weatherCity, fetchImpl); } catch (err) { out.weather = `Weather unavailable: ${err.message}.`; }
        } else {
          out.weather = 'Weather is off (the user can turn it on by telling you their city).';
        }
        await settings.update(x => { x.lastBrief = now.toISOString(); });
        out.note = 'Say this as a short, friendly spoken brief: greeting, date, weather, reminders, then messages. Only use these facts.';
        return out;
      },
    },
    set_weather_city: {
      check(a) {
        if (a.city !== null && (typeof a.city !== 'string' || !a.city.trim() || a.city.length > 60)) throw new Error('set_weather_city needs {"city": "Hyderabad"} or {"city": null} to turn weather off');
      },
      describe: a => (a.city
        ? `Turn on weather in the morning brief for ${a.city.trim()}. Ultron will ask the Open-Meteo weather service for this city's forecast (only the city name is sent)`
        : 'Turn off weather in the morning brief'),
      async run(a) {
        if (a.city) {
          try { await fetchWeather(a.city.trim(), fetchImpl); } catch (err) { return { ok: false, error: `Couldn't get weather for "${a.city}": ${err.message}` }; }
        }
        await settings.update(s => { s.weatherCity = a.city ? a.city.trim() : null; });
        return { ok: true, weatherCity: a.city ? a.city.trim() : 'off' };
      },
    },
  };
}
