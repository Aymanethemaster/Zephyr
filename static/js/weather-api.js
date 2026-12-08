/**
 * Weather API Client: tries local Flask proxy endpoints first,
 * falling back to direct public APIs for static deployments.
 */
export class WeatherApi {
  static get _sharedParams() {
    return this._paramsCache || (this._paramsCache = this._loadParams());
  }

  static async _loadParams() {
    const fallback = {
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index',
      hourly: 'temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,pressure_msl,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index,is_day',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,uv_index_max,precipitation_sum,precipitation_hours,precipitation_probability_max,wind_speed_10m_max',
      forecast_days: 8
    };
    try {
      const resp = await fetch('/static/js/weather-params.json');
      if (resp.ok) {
        const data = await resp.json();
        return {
          current: (data.current || []).join(','),
          hourly: (data.hourly || []).join(','),
          daily: (data.daily || []).join(','),
          forecast_days: data.forecast_days || 8
        };
      }
    } catch {}
    return fallback;
  }

  static resetParamsCache() {
    this._paramsCache = null;
  }

  static _createAbortError(message = 'The operation was aborted') {
    if (typeof DOMException !== 'undefined') {
      return new DOMException(message, 'AbortError');
    }
    const err = new Error(message);
    err.name = 'AbortError';
    return err;
  }

  static _rethrowIfAborted(err, signal) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      throw err?.name === 'AbortError' ? err : this._createAbortError();
    }
  }

  static _assertNotAborted(signal) {
    if (signal?.aborted) {
      throw this._createAbortError();
    }
  }

  static async _fetchWithTimeout(url, timeoutMs = 8000, signal = null) {
    this._assertNotAborted(signal);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      return await fetch(url, { signal: controller.signal });
    } catch (err) {
      if (err.name === 'AbortError') {
        if (signal?.aborted) throw err;
        if (controller.signal.aborted) {
          const timeoutErr = new Error('Request timed out. Please check your network connection.');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        }
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  static async _tryJson(url, timeoutMs, signal, requireJsonContentType = false) {
    try {
      const resp = await this._fetchWithTimeout(url, timeoutMs, signal);
      if (!resp.ok) return null;
      if (requireJsonContentType) {
        const contentType = resp.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) return null;
      }
      const data = await resp.json();
      if (data && typeof data === 'object' && resp.headers?.get?.('X-Zephyr-Stale') === '1') {
        data._stale = true;
        data._cachedAt = resp.headers.get('Date') || null;
      }
      return data;
    } catch (err) {
      this._rethrowIfAborted(err, signal);
      return null;
    }
  }

  static async searchLocations(query, signal = null) {
    if (!query || typeof query !== 'string') return [];
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    this._assertNotAborted(signal);

    const proxyData = await this._tryJson(
      `/api/geocoding?q=${encodeURIComponent(trimmed)}`,
      4000,
      signal,
      true
    );
    if (proxyData && Array.isArray(proxyData.results)) {
      return proxyData.results;
    }
    this._assertNotAborted(signal);

    const omData = await this._tryJson(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=8&language=en&format=json`,
      5000,
      signal
    );
    if (omData && Array.isArray(omData.results) && omData.results.length > 0) {
      return omData.results.map(r => ({
        name: r.name,
        country: r.country || '',
        admin1: r.admin1 || '',
        latitude: r.latitude,
        longitude: r.longitude,
        timezone: r.timezone || 'auto'
      }));
    }
    this._assertNotAborted(signal);

    const pData = await this._tryJson(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=8&lang=en`,
      5000,
      signal
    );
    if (pData && Array.isArray(pData.features)) {
      const nonGeoKeys = new Set(['amenity', 'craft', 'shop', 'tourism', 'leisure']);
      const nonGeoVals = new Set(['brewery', 'bar', 'cafe', 'pub', 'restaurant', 'hotel', 'hostel', 'nightclub', 'supermarket']);
      return pData.features
        .filter(f => {
          const p = f.properties || {};
          return !(nonGeoKeys.has(p.osm_key) && nonGeoVals.has(p.osm_value));
        })
        .map(f => {
          const p = f.properties || {};
          const coords = (f.geometry && f.geometry.coordinates) || [0, 0];
          return {
            name: p.name || p.city || '',
            country: p.country || '',
            admin1: p.state || '',
            latitude: coords[1],
            longitude: coords[0],
            timezone: 'auto'
          };
        })
        .filter(r => r.name);
    }

    return [];
  }

  static async getIpLocation(signal = null) {
    this._assertNotAborted(signal);

    const proxyData = await this._tryJson('/api/ip-location', 3500, signal, true);
    if (proxyData && typeof proxyData.latitude === 'number' && typeof proxyData.longitude === 'number') {
      return proxyData;
    }
    this._assertNotAborted(signal);

    const bdc = await this._tryJson(
      'https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en',
      4000,
      signal
    );
    if (bdc && bdc.latitude !== undefined && bdc.longitude !== undefined) {
      const city = bdc.city || bdc.locality || bdc.principalSubdivision || bdc.countryName || 'Current Location';
      return {
        name: city,
        admin1: bdc.principalSubdivision && bdc.principalSubdivision !== city ? bdc.principalSubdivision : '',
        country: bdc.countryName || '',
        country_code: (bdc.countryCode || '').toUpperCase(),
        latitude: parseFloat(bdc.latitude),
        longitude: parseFloat(bdc.longitude),
        timezone: 'auto'
      };
    }
    this._assertNotAborted(signal);

    const geo = await this._tryJson('https://get.geojs.io/v1/ip/geo.json', 3500, signal);
    if (geo && geo.latitude != null && geo.longitude != null) {
      const city = geo.city || geo.region || geo.country || 'Current Location';
      return {
        name: city,
        admin1: geo.region && geo.region !== city ? geo.region : '',
        country: geo.country || '',
        country_code: (geo.country_code || '').toUpperCase(),
        latitude: parseFloat(geo.latitude),
        longitude: parseFloat(geo.longitude),
        timezone: geo.timezone || 'auto'
      };
    }

    return null;
  }

  static async reverseGeocode(lat, lon, signal = null) {
    const latNum = parseFloat(lat);
    const lonNum = parseFloat(lon);
    if (isNaN(latNum) || isNaN(lonNum)) {
      throw new Error('Invalid geographic coordinates');
    }
    this._assertNotAborted(signal);

    const proxyData = await this._tryJson(
      `/api/reverse-geocode?lat=${latNum}&lon=${lonNum}`,
      4000,
      signal,
      true
    );
    if (proxyData) return proxyData;
    this._assertNotAborted(signal);

    const bdc = await this._tryJson(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latNum}&longitude=${lonNum}&localityLanguage=en`,
      5000,
      signal
    );
    if (bdc) {
      const city = bdc.city || bdc.locality || bdc.principalSubdivision || bdc.countryName || `${latNum.toFixed(2)}°, ${lonNum.toFixed(2)}°`;
      return {
        name: city,
        country: bdc.countryName || '',
        country_code: (bdc.countryCode || '').toUpperCase(),
        admin1: bdc.principalSubdivision && bdc.principalSubdivision !== city ? bdc.principalSubdivision : '',
        latitude: latNum,
        longitude: lonNum
      };
    }

    return {
      name: `${latNum.toFixed(2)}°, ${lonNum.toFixed(2)}°`,
      country: '',
      country_code: '',
      admin1: '',
      latitude: latNum,
      longitude: lonNum
    };
  }

  static async getWeather(lat, lon, timezone = 'auto', signal = null) {
    const latNum = parseFloat(lat);
    const lonNum = parseFloat(lon);
    if (isNaN(latNum) || isNaN(lonNum)) {
      throw new Error('Invalid coordinates provided for weather forecast');
    }
    this._assertNotAborted(signal);

    const proxyData = await this._tryJson(
      `/api/weather?lat=${latNum}&lon=${lonNum}&timezone=${encodeURIComponent(timezone)}`,
      5000,
      signal,
      true
    );
    if (proxyData) return proxyData;
    this._assertNotAborted(signal);

    const params = await WeatherApi._sharedParams;
    const omUrl = `https://api.open-meteo.com/v1/forecast?latitude=${latNum}&longitude=${lonNum}` +
      `&current=${params.current}&hourly=${params.hourly}&daily=${params.daily}` +
      `&forecast_days=${params.forecast_days}&timezone=${encodeURIComponent(timezone)}`;
    const resp = await this._fetchWithTimeout(omUrl, 9000, signal);
    if (!resp.ok) {
      throw new Error(`Weather fetch failed (HTTP ${resp.status})`);
    }
    return await resp.json();
  }

  static async getAirQuality(lat, lon, signal = null) {
    const latNum = parseFloat(lat);
    const lonNum = parseFloat(lon);
    if (isNaN(latNum) || isNaN(lonNum)) return null;
    this._assertNotAborted(signal);

    const proxyData = await this._tryJson(
      `/api/air-quality?lat=${latNum}&lon=${lonNum}`,
      4000,
      signal,
      true
    );
    if (proxyData) return proxyData;
    this._assertNotAborted(signal);

    const directData = await this._tryJson(
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${latNum}&longitude=${lonNum}&current=european_aqi,us_aqi,pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone`,
      5000,
      signal
    );
    return directData || { current: { us_aqi: null } };
  }
}
