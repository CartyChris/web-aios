/* Weather from Open-Meteo (no key, CC BY 4.0): the addresses, and what comes back. PURE. */

export type Sky = "clear" | "partly" | "cloud" | "fog" | "drizzle" | "rain" | "snow" | "storm";
export interface Place { name: string; region: string; lat: number; lon: number }
export interface Hour { t: string; temp: number; rain: number; sky: Sky }
export interface Day { date: string; hi: number; lo: number; rain: number; sky: Sky; sunrise: string; sunset: string }
export interface Forecast { temp: number; feels: number; humidity: number; wind: number; gust: number; dir: number; pressure: number; uv: number; isDay: boolean; sky: Sky; words: string; time: string; hours: Hour[]; days: Day[] }

const WORDS: Record<number, string> = { 0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Freezing fog", 51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains", 80: "Light showers", 81: "Showers", 82: "Heavy showers", 85: "Snow showers", 86: "Heavy snow showers", 95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with hail" };
export const wordsFor = (code: number) => WORDS[code] ?? "Unknown";
export const skyFor = (c: number): Sky => (c <= 1 ? "clear" : c === 2 ? "partly" : c === 3 ? "cloud" : c <= 48 ? "fog" : c <= 57 ? "drizzle" : c <= 67 || (c >= 80 && c <= 82) ? "rain" : c <= 77 || c === 85 || c === 86 ? "snow" : c >= 95 ? "storm" : "cloud");

export const searchUrl = (q: string) => `https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=${encodeURIComponent(q)}`;
export function forecastUrl(lat: number, lon: number, metric: boolean): string {
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&timezone=auto&forecast_days=8` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m,surface_pressure,weather_code,is_day,uv_index" +
    "&hourly=temperature_2m,precipitation_probability,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset" +
    (metric ? "" : "&temperature_unit=fahrenheit&wind_speed_unit=mph");
}

type Json = Record<string, unknown>;
const obj = (x: unknown): Json => (x && typeof x === "object" ? (x as Json) : {});
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const list = (x: unknown) => (Array.isArray(x) ? x : []);
export function readPlaces(body: unknown): Place[] {
  return list(obj(body).results).map(obj).filter((r) => typeof r.latitude === "number" && typeof r.longitude === "number" && typeof r.name === "string")
    .map((r) => ({ name: String(r.name), region: [r.admin1, r.country].filter((x) => typeof x === "string" && x !== r.name).join(", "), lat: num(r.latitude), lon: num(r.longitude) }));
}
/** Throws when the answer has no temperature: a blank is better than a made-up zero. */
export function readForecast(body: unknown): Forecast {
  const b = obj(body), c = obj(b.current), h = obj(b.hourly), d = obj(b.daily);
  if (typeof c.temperature_2m !== "number") throw new Error("The weather service sent an answer without a temperature.");
  const now = String(c.time ?? ""), times = list(h.time).map(String), from = Math.max(0, times.findIndex((t) => t.slice(0, 13) === now.slice(0, 13)));
  return {
    temp: num(c.temperature_2m), feels: num(c.apparent_temperature), humidity: num(c.relative_humidity_2m), wind: num(c.wind_speed_10m), gust: num(c.wind_gusts_10m), dir: num(c.wind_direction_10m), pressure: num(c.surface_pressure), uv: num(c.uv_index),
    isDay: c.is_day !== 0, sky: skyFor(num(c.weather_code)), words: wordsFor(num(c.weather_code)), time: now,
    hours: times.slice(from, from + 25).map((t, i) => ({ t, temp: num(list(h.temperature_2m)[from + i]), rain: num(list(h.precipitation_probability)[from + i]), sky: skyFor(num(list(h.weather_code)[from + i])) })),
    days: list(d.time).map((t, i) => ({ date: String(t), hi: num(list(d.temperature_2m_max)[i]), lo: num(list(d.temperature_2m_min)[i]), rain: num(list(d.precipitation_probability_max)[i]), sky: skyFor(num(list(d.weather_code)[i])), sunrise: String(list(d.sunrise)[i] ?? ""), sunset: String(list(d.sunset)[i] ?? "") })),
  };
}
/** Whether the sun is up at a place's local time, by that day's sunrise and sunset. */
export function sunUp(t: string, days: Day[]): boolean {
  const d = days.find((x) => x.date === t.slice(0, 10)), hour = Number(t.slice(11, 13));
  // Near the poles a day can have no sunrise: then go by the hour.
  return d && d.sunrise < d.sunset ? t >= d.sunrise && t < d.sunset : hour > 5 && hour < 19;
}
export const compass = (deg: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(deg / 45) % 8];
