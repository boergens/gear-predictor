// Display units. Inside the app everything is °F and mph; these convert at the edges.

export const tempOut = (f, units) => (units.temp === 'C' ? ((f - 32) * 5) / 9 : f);
export const tempIn = (v, units) => (units.temp === 'C' ? (v * 9) / 5 + 32 : v);
export const windOut = (mph, units) => (units.wind === 'kmh' ? mph * 1.609344 : mph);
export const windIn = (v, units) => (units.wind === 'kmh' ? v / 1.609344 : v);
export const windUnit = (units) => (units.wind === 'kmh' ? 'km/h' : 'mph');

export function fmtTemp(f, units, withUnit = false) {
  if (f == null || !Number.isFinite(f)) return '–';
  return `${Math.round(tempOut(f, units))}°${withUnit ? units.temp : ''}`;
}

export function fmtWind(mph, units) {
  if (mph == null || !Number.isFinite(mph)) return '–';
  return `${Math.round(windOut(mph, units))} ${windUnit(units)}`;
}

export function skyWord(weather) {
  if (!weather || weather.cloud == null) return weather?.isDay === 0 ? 'dark' : '';
  if (weather.isDay === 0) return 'dark';
  if (weather.cloud < 25) return 'sunny';
  if (weather.cloud < 60) return 'partly cloudy';
  if (weather.cloud < 85) return 'mostly cloudy';
  return 'overcast';
}

export function rainWord(wet) {
  if (wet == null) return '';
  if (wet >= 0.6) return 'rain';
  if (wet >= 0.2) return 'drizzle';
  return 'dry';
}

export function windWord(mph) {
  if (mph == null) return '';
  if (mph < 4) return 'calm';
  if (mph < 10) return 'light wind';
  if (mph < 18) return 'windy';
  return 'very windy';
}

const DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const DAY_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function fmtDay(ms) {
  const d = new Date(ms);
  return d.getFullYear() === new Date().getFullYear() ? DAY.format(d) : DAY_YEAR.format(d);
}
export const fmtTime = (ms) => TIME.format(new Date(ms));

export function fmtDuration(min) {
  if (!min) return '';
  if (min < 60) return `${min} min`;
  const h = min / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
}

// <input type="datetime-local"> speaks local time without a zone.
export function toLocalInput(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(value) {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}
