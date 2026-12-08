import {
  calculateSunPosition,
  convertTemp,
  escapeHtml,
  formatDateString,
  formatPressure,
  formatSpeed,
  formatTemp,
  formatTimeOnly,
  formatDayName,
  formatVisibility,
  getAqiDetails,
  getBeaufortName,
  getBeaufortScale,
  getIconPath,
  getMoonPhaseIcon,
  getSvgIcon,
  getUvRisk,
  getWeatherInfo,
  getWindDirection
} from './utils.js';

const THEME_CLASSES = [
  'theme-clear-day', 'theme-clear-night', 'theme-cloudy',
  'theme-cloudy-night', 'theme-fog', 'theme-rain',
  'theme-snow', 'theme-thunderstorm'
];

export function getCurrentHourIndex(weatherData) {
  const hourly = weatherData?.hourly;
  const currentLocalTime = weatherData?.current?.time;
  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) return 0;
  if (currentLocalTime && typeof currentLocalTime === 'string') {
    const curHour = currentLocalTime.slice(0, 13);
    const idx = hourly.time.findIndex(t => typeof t === 'string' && t.startsWith(curHour));
    if (idx !== -1) return idx;
  }
  return 0;
}

function setMetricIcon(imgEl, iconFileName, fallbackFileName) {
  if (!imgEl) return;
  delete imgEl.dataset.fallback;
  const targetSrc = getIconPath(iconFileName);
  const fallbackSrc = getIconPath(fallbackFileName);
  const ultimateFallbackSrc = getIconPath('not-available.svg');
  imgEl.onerror = () => {
    if (!imgEl.dataset.fallback) {
      imgEl.dataset.fallback = '1';
      imgEl.src = fallbackSrc;
    } else if (imgEl.dataset.fallback === '1') {
      imgEl.dataset.fallback = '2';
      imgEl.src = ultimateFallbackSrc;
    }
  };
  imgEl.src = targetSrc;
}

function setGauge(fillId, meterId, ratio, ariaValue) {
  const fill = document.getElementById(fillId);
  const meter = document.getElementById(meterId);
  if (fill) {
    fill.style.transform = `scaleX(${Math.min(1, Math.max(0, ratio)).toFixed(3)})`;
  }
  if (meter && ariaValue !== undefined) {
    meter.setAttribute('aria-valuenow', String(ariaValue));
  }
}

export function renderHeroCard(dom, currentLocation, weatherData, unit, { announceA11y, updateFavoriteButtonUI }) {
  const current = weatherData?.current;
  const daily = weatherData?.daily;
  if (!current) return;

  const weatherInfo = getWeatherInfo(current.weather_code, current.is_day);
  if (currentLocation) {
    const temp = formatTemp(current.temperature_2m, unit);
    const loc = currentLocation.name || 'Selected location';
    announceA11y(`Weather updated for ${loc}: ${temp}, ${weatherInfo.desc}.`);
  }

  dom.locationNameEl.textContent = currentLocation?.name || 'Location';
  const sub = [currentLocation?.admin1, currentLocation?.country].filter(Boolean).join(', ');
  dom.locationSubEl.textContent = sub || formatDateString(current.time);

  dom.heroTempEl.textContent = formatTemp(current.temperature_2m, unit);
  dom.heroConditionEl.textContent = weatherInfo.desc;
  dom.heroIconContainer.innerHTML = getSvgIcon(weatherInfo.iconKey, weatherInfo.isDay, 76);

  if (dom.heroStaleBadge) {
    if (weatherData?._stale) {
      const timeLabel = weatherData._cachedAt
        ? formatTimeOnly(weatherData._cachedAt)
        : formatTimeOnly(current.time);
      dom.heroStaleBadge.textContent = timeLabel && timeLabel !== '--'
        ? `Cached forecast · ${timeLabel}`
        : 'Cached forecast';
      dom.heroStaleBadge.style.display = 'inline-flex';
    } else {
      dom.heroStaleBadge.style.display = 'none';
    }
  }

  const maxTemp = daily?.temperature_2m_max?.[0];
  const minTemp = daily?.temperature_2m_min?.[0];
  dom.heroHighLowEl.textContent = `H: ${formatTemp(maxTemp, unit)} · L: ${formatTemp(minTemp, unit)}`;
  dom.heroFeelsEl.textContent = formatTemp(current.apparent_temperature, unit);
  dom.heroHumidityEl.textContent = typeof current.relative_humidity_2m === 'number' ? `${current.relative_humidity_2m}%` : '--%';
  dom.heroWindEl.textContent = formatSpeed(current.wind_speed_10m, unit);
  updateFavoriteButtonUI();

  if (typeof document !== 'undefined' && document.body && weatherInfo.theme) {
    document.body.classList.remove(...THEME_CLASSES);
    document.body.classList.add(weatherInfo.theme);
  }

  const heroCard = document.getElementById('hero-card');
  if (heroCard) {
    heroCard.classList.remove('hero-data-animate');
    void heroCard.offsetWidth;
    heroCard.classList.add('hero-data-animate');
  }
}

export function renderHourlyForecast(dom, weatherData, unit, updateScrollArrows) {
  const hourly = weatherData?.hourly;
  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) return;

  const startIndex = getCurrentHourIndex(weatherData);
  const next24Times = hourly.time.slice(startIndex, startIndex + 24);
  const next24Temps = (hourly.temperature_2m || []).slice(startIndex, startIndex + 24);
  const next24Precip = (hourly.precipitation_probability || []).slice(startIndex, startIndex + 24);
  const next24Codes = (hourly.weather_code || []).slice(startIndex, startIndex + 24);
  const next24IsDay = (hourly.is_day || []).slice(startIndex, startIndex + 24);
  const next24Winds = (hourly.wind_speed_10m || []).slice(startIndex, startIndex + 24);

  dom.hourlyStripEl.innerHTML = '';
  for (let i = 0; i < next24Times.length; i++) {
    const timeStr = i === 0 ? 'Now' : formatTimeOnly(next24Times[i]);
    const tempVal = formatTemp(next24Temps[i], unit);
    const rainChance = next24Precip[i] ?? 0;
    const info = getWeatherInfo(next24Codes[i], next24IsDay[i]);
    const windSpd = formatSpeed(next24Winds[i], unit);

    const item = document.createElement('div');
    item.className = `hourly-item ${i === 0 ? 'now' : ''}`;
    item.setAttribute('title', `${timeStr}: ${info.desc}, ${tempVal}`);
    item.innerHTML = `
      <span class="hourly-time">${timeStr}</span>
      <div class="hourly-icon">${getSvgIcon(info.iconKey, info.isDay, 36, 'lazy')}</div>
      <span class="hourly-temp">${tempVal}</span>
      <span class="hourly-condition-name" title="${escapeHtml(info.desc)}">${escapeHtml(info.desc)}</span>
      ${rainChance > 0 ? `<span class="hourly-rain"><img src="${getIconPath('raindrop.svg')}" data-fallback-src="${getIconPath('rain.svg')}" width="12" height="12" alt="" aria-hidden="true" style="width:12px; height:12px; display:inline-block; vertical-align:middle; margin-right:2px;" />${rainChance}%</span>` : `<span class="hourly-wind-sub">${windSpd}</span>`}
    `;
    dom.hourlyStripEl.appendChild(item);
  }

  updateScrollArrows();
  setTimeout(updateScrollArrows, 50);
}

export function renderDailyForecast(dom, weatherData, unit) {
  const daily = weatherData?.daily;
  if (!daily || !Array.isArray(daily.time) || daily.time.length === 0) return;

  dom.dailyListEl.innerHTML = '';
  const count = Math.min(8, daily.time.length);

  let weekMin = Infinity;
  let weekMax = -Infinity;
  for (let i = 0; i < count; i++) {
    const minC = daily.temperature_2m_min?.[i];
    const maxC = daily.temperature_2m_max?.[i];
    if (typeof minC === 'number') weekMin = Math.min(weekMin, convertTemp(minC, unit));
    if (typeof maxC === 'number') weekMax = Math.max(weekMax, convertTemp(maxC, unit));
  }
  if (weekMin === Infinity) weekMin = 0;
  if (weekMax === -Infinity) weekMax = 10;
  const weekSpan = Math.max(weekMax - weekMin, 1);

  for (let i = 0; i < count; i++) {
    const dayName = formatDayName(daily.time[i], i === 0);
    const dateStr = formatDateString(daily.time[i]).split(',')[1]?.trim() || '';
    const info = getWeatherInfo(daily.weather_code?.[i], 1);
    const minValNum = convertTemp(daily.temperature_2m_min?.[i], unit);
    const maxValNum = convertTemp(daily.temperature_2m_max?.[i], unit);
    const minVal = `${minValNum}°`;
    const maxVal = `${maxValNum}°`;
    const precipProb = daily.precipitation_probability_max?.[i] ?? 0;

    const barLeft = Math.max(0, Math.min(90, Math.round(((minValNum - weekMin) / weekSpan) * 100)));
    const barRight = Math.max(10, Math.min(100, Math.round(((maxValNum - weekMin) / weekSpan) * 100)));
    const barWidth = Math.max(10, Math.min(100 - barLeft, barRight - barLeft));

    const row = document.createElement('div');
    row.className = 'daily-row';
    row.setAttribute('title', `${dayName}: ${info.desc}, Low ${minVal}, High ${maxVal}${precipProb > 0 ? `, ${precipProb}% precip` : ''}`);
    row.innerHTML = `
      <div class="daily-day-group">
        <span class="daily-day-name">${dayName}</span>
        <span class="daily-date-sub">${dateStr}</span>
      </div>
      <div class="daily-icon-col" title="${escapeHtml(info.desc)}">
        ${getSvgIcon(info.iconKey, true, 28, 'lazy')}
        ${precipProb >= 15 ? `<span class="daily-precip-prob">${precipProb}%</span>` : ''}
      </div>
      <div class="temp-bar-container" aria-label="Low ${minVal}, High ${maxVal}">
        <span class="daily-min">${minVal}</span>
        <div class="temp-bar-track">
          <div class="temp-bar-fill" style="left: ${barLeft}%; width: ${barWidth}%;"></div>
        </div>
        <span class="daily-max">${maxVal}</span>
      </div>
    `;
    dom.dailyListEl.appendChild(row);
  }
}

export function renderMetricsGrid(dom, weatherData, airQualityData, unit) {
  const current = weatherData?.current || {};
  const daily = weatherData?.daily || {};
  const hourly = weatherData?.hourly || {};
  const hourIdx = getCurrentHourIndex(weatherData);

  // 1. UV Index
  const uvVal = current.uv_index ?? daily.uv_index_max?.[0] ?? 0;
  const uvRisk = getUvRisk(uvVal);
  dom.uvValEl.textContent = typeof uvVal === 'number' ? uvVal.toFixed(1) : '--';
  dom.uvStatusEl.textContent = uvRisk.text;
  dom.uvStatusEl.style.color = uvRisk.color;
  dom.uvAdviceEl.textContent = uvRisk.advice;
  if (dom.uvIconImg) {
    const uvFileName = (typeof uvVal === 'number' && uvVal < 0.5)
      ? 'uv-index.svg'
      : `uv-index-${Math.min(11, Math.max(1, Math.round(uvVal)))}.svg`;
    setMetricIcon(dom.uvIconImg, uvFileName, 'uv-index.svg');
  }
  if (typeof uvVal === 'number') {
    setGauge('uv-gauge-fill', 'uv-meter', uvVal / 11, uvVal.toFixed(1));
  }

  // 2. Wind & Beaufort Scale
  dom.windValEl.textContent = formatSpeed(current.wind_speed_10m, unit);
  const gusts = typeof current.wind_gusts_10m === 'number' ? formatSpeed(current.wind_gusts_10m, unit) : null;
  dom.windGustsEl.textContent = gusts ? `Peak gusts up to ${gusts}` : 'Steady atmospheric flow';
  dom.windDirectionEl.textContent = `${getWindDirection(current.wind_direction_10m)} ${current.wind_direction_10m ?? 0}°`;
  const beaufort = getBeaufortScale(current.wind_speed_10m);
  if (dom.windScaleNameEl) dom.windScaleNameEl.textContent = getBeaufortName(beaufort);
  if (dom.windIconImg) setMetricIcon(dom.windIconImg, `wind-beaufort-${beaufort}.svg`, 'wind.svg');
  setGauge('wind-gauge-fill', 'wind-meter', beaufort / 12, beaufort);

  // 3. Humidity & Moisture
  const humidity = current.relative_humidity_2m;
  dom.humidityValEl.textContent = typeof humidity === 'number' ? `${humidity}%` : '--%';
  dom.dewPointEl.textContent = `Dew point ${formatTemp(hourly?.dew_point_2m?.[hourIdx], unit)}`;
  if (typeof humidity !== 'number') {
    dom.humidityDescEl.textContent = 'Humidity data unavailable.';
  } else if (humidity < 35) {
    dom.humidityDescEl.textContent = 'Air feels dry and crisp.';
  } else if (humidity <= 65) {
    dom.humidityDescEl.textContent = 'Comfortable moisture levels.';
  } else {
    dom.humidityDescEl.textContent = 'High moisture, feels humid.';
  }
  if (typeof humidity === 'number') {
    setGauge('humidity-gauge-fill', 'humidity-meter', humidity / 100, humidity);
  }

  // 4. Pressure & Visibility
  const visibilityMeters = hourly?.visibility?.[hourIdx] ?? 10000;
  dom.visibilityValEl.textContent = formatVisibility(visibilityMeters, unit);
  const pressureVal = current.pressure_msl ?? current.surface_pressure;
  dom.pressureValEl.textContent = formatPressure(pressureVal, unit);
  if (dom.pressureIconImg) {
    const pressureFile = (typeof pressureVal === 'number' && pressureVal >= 1013) ? 'pressure-high.svg' : 'barometer.svg';
    setMetricIcon(dom.pressureIconImg, pressureFile, 'barometer.svg');
  }
  dom.visibilityDescEl.textContent = visibilityMeters >= 9000 ? 'Perfect clear view.' : 'Misty or hazy conditions.';
  if (typeof pressureVal === 'number') {
    setGauge('pressure-gauge-fill', 'pressure-meter', (pressureVal - 970) / 80, Math.round(pressureVal));
  }

  // 5. Solar Ephemeris
  const sunrise = daily?.sunrise?.[0];
  const sunset = daily?.sunset?.[0];
  dom.sunriseValEl.textContent = formatTimeOnly(sunrise);
  dom.sunsetValEl.textContent = formatTimeOnly(sunset);
  const isDay = current.is_day !== undefined ? current.is_day : null;
  const solarPos = calculateSunPosition(sunrise, sunset, current.time || null, isDay);
  dom.solarStatusEl.textContent = solarPos.isDaytime ? 'Daylight' : 'Night';
  if (dom.solarIconImg) {
    const solarFile = solarPos.isDaytime ? 'sunrise.svg' : getMoonPhaseIcon();
    setMetricIcon(dom.solarIconImg, solarFile, solarPos.isDaytime ? 'sunrise.svg' : 'clear-night.svg');
  }
  if (dom.solarDescEl) dom.solarDescEl.textContent = solarPos.label;
  const solarFill = document.getElementById('solar-gauge-fill');
  if (solarFill) solarFill.classList.toggle('night', !solarPos.isDaytime);
  setGauge('solar-gauge-fill', 'solar-meter', solarPos.percent / 100, Math.round(solarPos.percent));

  // 6. Air Quality
  const aqiVal = airQualityData?.current?.us_aqi ?? airQualityData?.current?.european_aqi ?? null;
  const aqiInfo = getAqiDetails(aqiVal);
  dom.aqiValEl.textContent = aqiVal !== null ? aqiVal : '--';
  dom.aqiStatusEl.textContent = aqiInfo.text;
  dom.aqiStatusEl.style.color = aqiInfo.color;
  if (dom.aqiIconImg) {
    setMetricIcon(dom.aqiIconImg, (typeof aqiVal === 'number' && aqiVal > 100) ? 'dust-wind.svg' : 'dust-day.svg', 'dust.svg');
  }
  dom.aqiDescEl.textContent = aqiInfo.description;
  if (typeof aqiVal === 'number') {
    setGauge('aqi-gauge-fill', 'aqi-meter', aqiVal / 300, Math.round(aqiVal));
  }
}
