"use strict";

// city and weather API 
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

// data stale time (30 mins)
const CACHE_TTL_MS = 30 * 60 * 1000;
// recent cities limit
const MAX_RECENT = 5;

// localStorage keys
const UNIT_KEY = "weather:unit";
const RECENT_KEY = "weather:recent";
const CACHE_PREFIX = "weather:forecast:";

const MSG_EMPTY = "لطفاً نام یک شهر را وارد کنید.";
const MSG_NOT_FOUND = "شهری با این نام پیدا نشد.";
const MSG_NETWORK = "ارتباط با سرویس هواشناسی برقرار نشد. اتصال اینترنت خود را بررسی کنید و دوباره تلاش کنید.";
const MSG_STALE = "دریافت اطلاعات جدید ناموفق بود؛ آخرین داده‌ی ذخیره‌شده‌ی این شهر نمایش داده می‌شود.";

const WEATHER_CODES = [
  { codes: [0], text: "صاف", icon: "☀️" }, { codes: [1, 2], text: "کمی ابری", icon: "🌤️" },
  { codes: [3], text: "ابری", icon: "☁️" }, { codes: [45, 48], text: "مه", icon: "🌫️" },
  { codes: [51, 53, 55, 56, 57], text: "نم‌نم باران", icon: "🌦️" }, { codes: [61, 63, 65, 66, 67], text: "باران", icon: "🌧️" },
  { codes: [71, 73, 75, 77], text: "برف", icon: "❄️" }, { codes: [80, 81, 82], text: "رگبار باران", icon: "☔" },
  { codes: [85, 86], text: "رگبار برف", icon: "🌨️" }, { codes: [95, 96, 99], text: "رعد و برق", icon: "⛈️" },
];
const UNKNOWN_WEATHER = { text: "نامشخص", icon: "❓" }; //uknown code

const data = {
  form: document.getElementById("search-form"),
  input: document.getElementById("city-input"),
  searchButton: document.getElementById("search-button"),
  unitButton: document.getElementById("unit-button"),
  recent: document.getElementById("recent"),
  recentList: document.getElementById("recent-list"),
  message: document.getElementById("message"),
  results: document.getElementById("results"),
  resultsList: document.getElementById("results-list"),
  weather: document.getElementById("weather"),
  cacheNote: document.getElementById("cache-note"),
  currentCard: document.getElementById("current-card"),
  currentCity: document.getElementById("current-city"),
  currentIcon: document.getElementById("current-icon"),
  currentTemp: document.getElementById("current-temp"),
  currentDesc: document.getElementById("current-desc"),
  currentApparent: document.getElementById("current-apparent"),
  currentHumidity: document.getElementById("current-humidity"),
  currentWind: document.getElementById("current-wind"),
  forecast: document.getElementById("forecast"),
};

// stats
let isBusy = false;
let unit = "C";
let lastView = null;

function sGet(key) { //searches for exisitng key 
  try {
    return localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function sSet(key, value) { //writes value
  try {
    localStorage.setItem(key, value);
  } catch (error) {
  }
}

function sGetJson(key) {
  const raw = sGet(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

// persian number (0.1)
function formatNumber(value, maxFractionDigits = 1) {
  const factor = 10 ** maxFractionDigits;
  const rounded = Math.round(value * factor) / factor || 0;
  return new Intl.NumberFormat("fa-IR", { maximumFractionDigits: maxFractionDigits }).format(rounded);
}

function formatTemp(celsius) {
  if (unit === "F") return `${formatNumber((celsius * 9) / 5 + 32)} °F`;
  return `${formatNumber(celsius)} °C`;
}

function formatWindUnit(apiUnit) {
  const names = { "km/h": "کیلومتر بر ساعت", "m/s": "متر بر ثانیه", mph: "مایل بر ساعت", kn: "گره" };
  return names[apiUnit] || apiUnit;
}

function describeWeather(code) {
  const entry = WEATHER_CODES.find((item) => item.codes.includes(Number(code)));
  return entry || UNKNOWN_WEATHER;
}

function weekdayName(dateString, index) {
  if (index === 0) return "امروز";
  return new Date(dateString).toLocaleDateString("fa-IR", { weekday: "long", timeZone: "UTC" });
}

function formatAge(ageMs) {
  const minutes = Math.floor(ageMs / 60000);
  if (minutes < 1) return "کمتر از یک دقیقه پیش";
  return `${formatNumber(minutes, 0)} دقیقه پیش`;
}

function placeLabel(place) {
  return [place.name, place.admin1, place.country].filter(Boolean).join("، ");
}

// shows msg
function showMessage(text, type = "error") {
  data.message.textContent = text;
  data.message.className = `message ${type}`;
  data.message.hidden = false;
}

function clearMessage() {
  data.message.textContent = "";
  data.message.hidden = true;
}

function hideResults() {
  data.results.hidden = true;
  data.resultsList.replaceChildren();
}

function hideWeather() {
  data.weather.hidden = true;
  lastView = null;
}

function setLoading(loading) {
  isBusy = loading;
  data.searchButton.disabled = loading;
  data.searchButton.textContent = loading ? "در حال جستجو…" : "جستجو";
}

async function runWithLoading(task) {
  if (isBusy) return;
  setLoading(true);
  clearMessage();
  try {
    await task();
  } finally {
    setLoading(false);
  }
}


// get json + network err
async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function buildForecastUrl(latitude, longitude) {
  return (
    `${FORECAST_URL}?latitude=${latitude}&longitude=${longitude}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    "&timezone=auto&forecast_days=7"
  );
}

function isValidForecast(data) {
  return Boolean(
    data &&
      data.current &&
      data.daily &&
      Array.isArray(data.daily.time) &&
      Array.isArray(data.daily.weather_code) &&
      Array.isArray(data.daily.temperature_2m_max) &&
      Array.isArray(data.daily.temperature_2m_min) &&
      Array.isArray(data.daily.precipitation_probability_max)
  );
}

async function fetchForecast(place) {
  const data = await fetchJson(buildForecastUrl(place.latitude, place.longitude));
  if (!isValidForecast(data)) throw new Error("Unexpected forecast response");
  return data;
}

// temp storage 
function cacheKey(place) {
  return `${CACHE_PREFIX}${place.latitude}:${place.longitude}`;
}

function readCache(place) {
  const entry = sGetJson(cacheKey(place));
  if (!entry || typeof entry.fetchedAt !== "number" || !isValidForecast(entry.data)) return null;
  return entry;
}

function writeCache(place, data) {
  sSet(cacheKey(place), JSON.stringify({ fetchedAt: Date.now(), data }));
}

// bonus
// recent cities form local storage
function readRecent() {
  const list = sGetJson(RECENT_KEY);
  if (!Array.isArray(list)) return [];
  return list.filter((p) => p && typeof p.latitude === "number" && typeof p.longitude === "number");
}

function addRecent(place) {
  const others = readRecent().filter(
    (p) => !(p.latitude === place.latitude && p.longitude === place.longitude)
  );
  const updated = [place, ...others].slice(0, MAX_RECENT);
  sSet(RECENT_KEY, JSON.stringify(updated));
  renderRecent();
}

function renderRecent() {
  const list = readRecent();
  data.recentList.replaceChildren();
  data.recent.hidden = list.length === 0;

  list.forEach((place) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = place.name;
    button.title = placeLabel(place);
    button.addEventListener("click", () => selectPlace(place));
    data.recentList.appendChild(button);
  });
}

function renderCurrent(place, weather) {
  const current = weather.current;
  const units = weather.current_units || {};
  const info = describeWeather(current.weather_code);
  data.currentCity.textContent = [place.name, place.country].filter(Boolean).join("، ");
  data.currentIcon.textContent = info.icon;
  data.currentIcon.setAttribute("aria-label", info.text);
  data.currentDesc.textContent = info.text;
  data.currentTemp.textContent = formatTemp(current.temperature_2m);
  data.currentApparent.textContent = formatTemp(current.apparent_temperature);
  data.currentHumidity.textContent = `${formatNumber(current.relative_humidity_2m, 0)} ${units.relative_humidity_2m || "%"}`;
  data.currentWind.textContent = `${formatNumber(current.wind_speed_10m)} ${formatWindUnit(units.wind_speed_10m || "km/h")}`;
  data.currentCard.classList.toggle("night", current.is_day === 0);
}

// یک بلوک «برچسب + مقدار» برای کارت روز می‌سازد
function createStat(label, value) {
  const stat = document.createElement("div");
  stat.className = "stat";

  const labelEl = document.createElement("span");
  labelEl.className = "stat-label";
  labelEl.textContent = label;

  const valueEl = document.createElement("span");
  valueEl.className = "stat-value ltr";
  valueEl.textContent = value;

  stat.append(labelEl, valueEl);
  return stat;
}

// forcsat cards
function renderForecast(weather) {
  const daily = weather.daily;
  const units = weather.daily_units || {};
  const probabilityUnit = units.precipitation_probability_max || "%";
  data.forecast.replaceChildren();

  daily.time.forEach((dateString, i) => {
    const info = describeWeather(daily.weather_code[i]);

    const card = document.createElement("article");
    card.className = "day-card";

    const name = document.createElement("p");
    name.className = "day-name";
    name.textContent = weekdayName(dateString, i);

    const icon = document.createElement("span");
    icon.className = "day-icon";
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", info.text);
    icon.title = info.text;
    icon.textContent = info.icon;

    const stats = document.createElement("div");
    stats.className = "day-stats";
    stats.append(
      createStat("بیشترین دما", formatTemp(daily.temperature_2m_max[i])),
      createStat("کمترین دما", formatTemp(daily.temperature_2m_min[i])),
      createStat("احتمال بارش", `${formatNumber(daily.precipitation_probability_max[i], 0)} ${probabilityUnit}`)
    );
    card.append(name, icon, stats);
    data.forecast.appendChild(card);
  });
}

function drawWeather() {
  if (!lastView) return;
  const { place, data: weather, note } = lastView;

  renderCurrent(place, weather);
  renderForecast(weather);

  data.cacheNote.textContent = note || "";
  data.cacheNote.hidden = !note;
  data.weather.hidden = false;
}

function showWeather(place, data, note) {
  lastView = { place, data, note };
  hideResults();
  drawWeather();
  addRecent(place);
}

// weather (temp then network)
async function loadWeather(place) {
  const cached = readCache(place);
  const ageMs = cached ? Math.max(0, Date.now() - cached.fetchedAt) : null;
  if (cached && ageMs < CACHE_TTL_MS) {
    showWeather(place, cached.data, `داده از حافظه‌ی موقت آمده و ${formatAge(ageMs)} گرفته شده است.`);
    return;
  }
  try {
    const data = await fetchForecast(place);
    writeCache(place, data);
    showWeather(place, data, "");
  } catch (error) {
    if (cached) {
      showWeather(place, cached.data, `داده‌ی قدیمی: این اطلاعات ${formatAge(ageMs)} گرفته شده است.`);
      showMessage(MSG_STALE, "error");
    } else {
      hideWeather();
      showMessage(MSG_NETWORK, "error");
    }
  }
}

// chosen city
function selectPlace(place) { return runWithLoading(() => loadWeather(place)) }

function normalizePlace(raw) {
  return {
    name: raw.name,
    admin1: raw.admin1 || "",
    country: raw.country || "",
    latitude: raw.latitude,
    longitude: raw.longitude,
  };
}

function renderResults(places) {
  data.resultsList.replaceChildren();

  places.forEach((place) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";

    const nameEl = document.createElement("span");
    nameEl.className = "result-name";
    nameEl.textContent = place.name;

    const detailEl = document.createElement("span");
    detailEl.className = "result-detail";
    detailEl.textContent = [place.admin1, place.country].filter(Boolean).join("، ");

    button.append(nameEl, detailEl);
    button.addEventListener("click", () => selectPlace(place));
    item.appendChild(button);
    data.resultsList.appendChild(item);
  });

  data.results.hidden = false;
}

async function searchCity(name) {
  hideResults();
  hideWeather();
  let info;
  try {
    const url = `${GEOCODING_URL}?name=${encodeURIComponent(name)}&count=5&language=fa`;
    info = await fetchJson(url);
  } catch (error) {
    hideWeather();
    showMessage(MSG_NETWORK, "error");
    return;
  }

  // اگر شهری پیدا نشود، پاسخ با کد 200 می‌آید ولی فیلد results ندارد
  const places = Array.isArray(info.results) ? info.results.map(normalizePlace) : [];

  if (places.length === 0) {
    hideWeather();
    showMessage(MSG_NOT_FOUND, "error");
  } else if (places.length === 1) {
    await loadWeather(places[0]);
  } else {
    hideWeather();
    renderResults(places);
  }
}

function handleSubmit(event) {
  event.preventDefault();
  const name = data.input.value.trim();
  if (!name) {
    showMessage(MSG_EMPTY, "error");
    data.input.focus();
    return;
  }
  runWithLoading(() => searchCity(name));
}

function updateUnitButton() {
  data.unitButton.textContent = unit === "C" ? "نمایش با فارنهایت (°F)" : "نمایش با سلسیوس (°C)";
}
function toggleUnit() {
  unit = unit === "C" ? "F" : "C";
  sSet(UNIT_KEY, unit);
  updateUnitButton();
  drawWeather();
}

function init() {
  unit = sGet(UNIT_KEY) === "F" ? "F" : "C";
  updateUnitButton();
  renderRecent();
  data.form.addEventListener("submit", handleSubmit);
  data.unitButton.addEventListener("click", toggleUnit);
}

init();