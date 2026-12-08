import { WeatherApi } from './weather-api.js';
import { escapeHtml, getIconPath } from './utils.js';
import { LocationStore, SafeStorage } from './storage.js';
import {
  renderDailyForecast,
  renderHeroCard,
  renderHourlyForecast,
  renderMetricsGrid
} from './renderers.js';

class WeatherApp {
  constructor() {
    const savedUnit = SafeStorage.getString('weather_unit', 'C').replace(/["']/g, '').trim().toUpperCase();
    this.unit = savedUnit === 'F' ? 'F' : 'C';

    this.currentLocation = null;
    this.weatherData = null;
    this.airQualityData = null;

    this.searchDebounceTimer = null;
    this.searchAbortController = null;
    this.weatherAbortController = null;
    this.autocompleteResults = [];
    this.selectedIndex = -1;
    this.isLoading = false;
    this.lastFetchAt = 0;

    this.initDOMElements();
    this.bindEvents();
    this.initNetworkListeners();
    this.initUserLocation();
  }

  initDOMElements() {
    this.searchInput = document.getElementById('search-input');
    this.searchSpinner = document.getElementById('search-spinner');
    this.searchClearBtn = document.getElementById('search-clear');
    this.autocompleteDropdown = document.getElementById('autocomplete-dropdown');
    this.gpsBtn = document.getElementById('gps-btn');
    this.unitToggleBtns = document.querySelectorAll('.unit-btn');
    this.updateUnitToggleUI();
    this.toast = document.getElementById('toast');
    this.toastMsg = document.getElementById('toast-msg');
    this.a11yAnnouncer = document.getElementById('a11y-announcer') || document.getElementById('a11y-status');

    this.locationNameEl = document.getElementById('hero-location-name');
    this.locationSubEl = document.getElementById('hero-location-sub');
    this.heroTempEl = document.getElementById('hero-temp');
    this.heroConditionEl = document.getElementById('hero-condition');
    this.heroIconContainer = document.getElementById('hero-icon-container');
    this.heroHighLowEl = document.getElementById('hero-high-low');
    this.heroFeelsEl = document.getElementById('hero-feels');
    this.heroHumidityEl = document.getElementById('hero-humidity');
    this.heroWindEl = document.getElementById('hero-wind');
    this.heroFavoriteBtn = document.getElementById('hero-favorite-btn');
    this.heroStaleBadge = document.getElementById('hero-stale-badge');
    this.heroErrorState = document.getElementById('hero-error-state');
    this.heroErrorTitle = document.getElementById('hero-error-title');
    this.heroErrorDesc = document.getElementById('hero-error-desc');
    this.heroRetryBtn = document.getElementById('hero-retry-btn');
    this.heroVisual = document.querySelector('.hero-visual');
    this.heroFooterStats = document.querySelector('.hero-footer-stats');

    this.hourlyStripEl = document.getElementById('hourly-strip');
    this.hourlyStripContainer = document.getElementById('hourly-strip-container');
    this.hourlyScrollLeftBtn = document.getElementById('hourly-scroll-left');
    this.hourlyScrollRightBtn = document.getElementById('hourly-scroll-right');
    this.dailyListEl = document.getElementById('daily-list');

    this.uvValEl = document.getElementById('uv-val');
    this.uvStatusEl = document.getElementById('uv-status');
    this.uvIconImg = document.getElementById('uv-icon-img');
    this.uvAdviceEl = document.getElementById('uv-advice');

    this.windValEl = document.getElementById('wind-val');
    this.windGustsEl = document.getElementById('wind-gusts');
    this.windDirectionEl = document.getElementById('wind-direction');
    this.windScaleNameEl = document.getElementById('wind-scale-name');
    this.windIconImg = document.getElementById('wind-icon-img');

    this.humidityValEl = document.getElementById('humidity-val');
    this.dewPointEl = document.getElementById('dew-point');
    this.humidityDescEl = document.getElementById('humidity-desc');

    this.visibilityValEl = document.getElementById('visibility-val');
    this.pressureValEl = document.getElementById('pressure-val');
    this.pressureIconImg = document.getElementById('pressure-icon-img');
    this.visibilityDescEl = document.getElementById('visibility-desc');

    this.sunriseValEl = document.getElementById('sunrise-val');
    this.sunsetValEl = document.getElementById('sunset-val');
    this.solarStatusEl = document.getElementById('solar-status');
    this.solarIconImg = document.getElementById('solar-icon-img');
    this.solarDescEl = document.getElementById('solar-desc');

    this.aqiValEl = document.getElementById('aqi-val');
    this.aqiStatusEl = document.getElementById('aqi-status');
    this.aqiIconImg = document.getElementById('aqi-icon-img');
    this.aqiDescEl = document.getElementById('aqi-desc');
  }

  announceA11y(message) {
    const el = this.a11yAnnouncer || document.getElementById('a11y-announcer');
    if (!el) return;
    el.textContent = '';
    setTimeout(() => { el.textContent = message; }, 50);
  }

  bindEvents() {
    this.searchInput.addEventListener('input', (e) => this.handleSearchInput(e.target.value));
    this.searchInput.addEventListener('focus', () => this.handleSearchFocus());
    this.searchInput.addEventListener('keydown', (e) => this.handleSearchKeydown(e));
    this.searchClearBtn.addEventListener('click', () => {
      this.searchInput.value = '';
      this.searchClearBtn.classList.remove('visible');
      this.abortSearch();
      this.handleSearchFocus();
      this.searchInput.focus();
    });

    document.addEventListener('click', (e) => {
      if (!this.searchInput.contains(e.target) && !this.autocompleteDropdown.contains(e.target)) {
        this.closeAutocomplete();
      }
    });

    if (this.heroFavoriteBtn) {
      this.heroFavoriteBtn.addEventListener('click', () => this.handleFavoriteToggle());
    }
    if (this.hourlyScrollLeftBtn) {
      this.hourlyScrollLeftBtn.addEventListener('click', () => this.scrollHourly(-320));
    }
    if (this.hourlyScrollRightBtn) {
      this.hourlyScrollRightBtn.addEventListener('click', () => this.scrollHourly(320));
    }
    if (this.hourlyStripContainer) {
      this.hourlyStripContainer.addEventListener('scroll', () => this.updateHourlyScrollArrows(), { passive: true });
      window.addEventListener('resize', () => this.updateHourlyScrollArrows(), { passive: true });
    }
    if (this.heroRetryBtn) {
      this.heroRetryBtn.addEventListener('click', () => {
        if (this.currentLocation) this.loadLocationWeather(this.currentLocation);
      });
    }

    this.gpsBtn.addEventListener('click', () => this.handleGeolocation());

    if (this.unitToggleBtns) {
      this.unitToggleBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          const targetUnit = (btn.dataset.unit || (btn.id === 'unit-f' ? 'F' : 'C')).toUpperCase();
          this.setUnit(targetUnit);
          this.showToast(`Switched units to °${this.unit}`);
        });
      });
    }

    document.addEventListener('keydown', (e) => {
      const activeTag = document.activeElement?.tagName;
      const isInputActive = document.activeElement === this.searchInput || activeTag === 'INPUT' || activeTag === 'TEXTAREA';

      if (!isInputActive) {
        if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
          e.preventDefault();
          this.searchInput.focus();
          this.searchInput.select();
        } else if (e.key === 'u' || e.key === 'U') {
          e.preventDefault();
          this.setUnit(this.unit === 'C' ? 'F' : 'C');
          this.showToast(`Switched units to °${this.unit}`);
        }
      } else if (e.key === 'Escape' && document.activeElement === this.searchInput) {
        this.closeAutocomplete();
      }
    });
  }

  initNetworkListeners() {
    window.addEventListener('online', () => {
      WeatherApi.resetParamsCache();
      this.showToast('Internet connection restored. Refreshing weather data...');
      if (this.currentLocation) this.loadLocationWeather(this.currentLocation);
    });
    window.addEventListener('offline', () => {
      this.showToast('You are currently offline. Showing cached weather observations.');
    });
    document.addEventListener('visibilitychange', () => {
      if (
        document.visibilityState === 'visible' &&
        this.currentLocation &&
        !this.isLoading &&
        this.lastFetchAt > 0 &&
        Date.now() - this.lastFetchAt > 10 * 60 * 1000
      ) {
        this.loadLocationWeather(this.currentLocation);
      }
    });
  }

  showToast(message) {
    if (!this.toast || !this.toastMsg) return;
    this.toastMsg.textContent = message;
    this.toast.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.classList.remove('show'), 3800);
  }

  updateUnitToggleUI() {
    if (!this.unitToggleBtns) return;
    this.unitToggleBtns.forEach(b => {
      const unitVal = (b.dataset.unit || (b.id === 'unit-f' ? 'F' : 'C')).toUpperCase();
      const isActive = unitVal === this.unit;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  setUnit(newUnit) {
    const normalized = String(newUnit).replace(/["']/g, '').trim().toUpperCase();
    this.unit = normalized === 'F' ? 'F' : 'C';
    SafeStorage.setString('weather_unit', this.unit);
    this.updateUnitToggleUI();
    if (this.weatherData) this.renderAll();
  }

  async initUserLocation() {
    const hasShownLocation = await this.tryIpLocation();

    let permissionState = 'unavailable';
    if (navigator.geolocation) {
      if (navigator.permissions?.query) {
        try {
          permissionState = (await navigator.permissions.query({ name: 'geolocation' })).state;
        } catch {
          permissionState = 'prompt';
        }
      } else {
        permissionState = 'prompt';
      }
    }

    if (permissionState === 'granted') {
      this.trySilentGpsRefresh();
      return;
    }

    if (permissionState === 'prompt' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          await this.applyGpsPosition(pos);
          this.showToast(`Located: ${this.currentLocation.name} 📍`);
        },
        async () => {
          if (!hasShownLocation) await this.fallbackToIpLocation();
        },
        { timeout: 12000, enableHighAccuracy: false, maximumAge: 60000 }
      );
      return;
    }

    if (!hasShownLocation) {
      await this.fallbackToIpLocation();
    }
  }

  async tryIpLocation() {
    try {
      const ipLoc = await WeatherApi.getIpLocation();
      if (ipLoc && typeof ipLoc.latitude === 'number' && typeof ipLoc.longitude === 'number') {
        this.currentLocation = ipLoc;
        this.loadLocationWeather(this.currentLocation);
        return true;
      }
    } catch (e) {
      console.warn('IP geolocation lookup warning:', e);
    }
    return false;
  }

  async applyGpsPosition(pos) {
    const { latitude, longitude } = pos.coords;
    try {
      const locInfo = await WeatherApi.reverseGeocode(latitude, longitude);
      this.currentLocation = {
        name: locInfo.name || 'My Location',
        admin1: locInfo.admin1 || '',
        country: locInfo.country || '',
        country_code: locInfo.country_code || '',
        latitude: locInfo.latitude || latitude,
        longitude: locInfo.longitude || longitude,
        timezone: 'auto'
      };
    } catch {
      this.currentLocation = { name: 'My Location', latitude, longitude, timezone: 'auto' };
    }
    this.loadLocationWeather(this.currentLocation);
  }

  trySilentGpsRefresh() {
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const dLat = Math.abs((this.currentLocation?.latitude ?? 0) - latitude);
        const dLon = Math.abs((this.currentLocation?.longitude ?? 0) - longitude);
        if (dLat > 0.05 || dLon > 0.05) {
          try { await this.applyGpsPosition(pos); } catch {}
        }
      },
      () => {},
      { timeout: 8000, enableHighAccuracy: false, maximumAge: 300000 }
    );
  }

  async fallbackToIpLocation() {
    if (await this.tryIpLocation()) return;
    this.currentLocation = {
      name: 'New York',
      country: 'United States',
      latitude: 40.7128,
      longitude: -74.0060,
      timezone: 'America/New_York'
    };
    this.loadLocationWeather(this.currentLocation);
  }

  async handleGeolocation() {
    if (!navigator.geolocation) {
      this.showToast('Geolocation is not supported by your browser.');
      return;
    }

    this.showToast('Locating your position...');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        await this.applyGpsPosition(pos);
        this.showToast(`Located: ${this.currentLocation.name} 📍`);
      },
      async (err) => {
        if (await this.tryIpLocation()) {
          this.showToast(`Located via IP: ${this.currentLocation.name} 🌐`);
          return;
        }
        const messages = {
          1: 'Location permission denied. Please allow GPS access in your browser.',
          2: 'Location position unavailable. Please search for your city.',
          3: 'Location request timed out. Please try searching instead.'
        };
        this.showToast(messages[err.code] || 'Location access unavailable.');
      },
      { timeout: 9000, enableHighAccuracy: true, maximumAge: 0 }
    );
  }

  abortSearch() {
    if (this.searchAbortController) {
      this.searchAbortController.abort();
      this.searchAbortController = null;
    }
    if (this.searchSpinner) {
      this.searchSpinner.classList.remove('active');
    }
  }

  handleSearchInput(query) {
    clearTimeout(this.searchDebounceTimer);
    const trimmed = typeof query === 'string' ? query.trim() : '';
    this.searchClearBtn.classList.toggle('visible', trimmed.length > 0);

    if (trimmed.length < 2) {
      this.abortSearch();
      this.renderQuickAccessDropdown();
      return;
    }

    this.searchDebounceTimer = setTimeout(async () => {
      if (this.searchAbortController) this.searchAbortController.abort();
      this.searchAbortController = new AbortController();
      const currentController = this.searchAbortController;

      if (this.searchSpinner) this.searchSpinner.classList.add('active');
      try {
        const results = await WeatherApi.searchLocations(trimmed, currentController.signal);
        if (this.searchAbortController !== currentController || currentController.signal.aborted) {
          return;
        }
        this.autocompleteResults = results;
        this.selectedIndex = -1;
        this.renderAutocomplete(results);
      } catch (err) {
        if (err.name !== 'AbortError') console.warn('Search query error:', err);
      } finally {
        if (this.searchAbortController === currentController && this.searchSpinner) {
          this.searchSpinner.classList.remove('active');
        }
      }
    }, 280);
  }

  renderAutocomplete(results) {
    this.autocompleteDropdown.innerHTML = '';
    if (!results || results.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'autocomplete-empty';
      emptyLi.setAttribute('role', 'option');
      emptyLi.setAttribute('aria-disabled', 'true');
      emptyLi.textContent = 'No matching cities found. Try another search.';
      this.autocompleteDropdown.appendChild(emptyLi);
      this.autocompleteDropdown.classList.add('show');
      this.searchInput.setAttribute('aria-expanded', 'true');
      return;
    }

    results.forEach((item, idx) => {
      const li = document.createElement('li');
      li.id = `autocomplete-opt-${idx}`;
      li.className = 'autocomplete-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');

      const citySpan = document.createElement('span');
      citySpan.className = 'autocomplete-city';
      citySpan.textContent = item.name;

      const countrySpan = document.createElement('span');
      countrySpan.className = 'autocomplete-country';
      countrySpan.textContent = [item.admin1, item.country].filter(Boolean).join(', ');

      li.appendChild(citySpan);
      li.appendChild(countrySpan);
      li.addEventListener('click', () => this.selectLocation(item));
      this.autocompleteDropdown.appendChild(li);
    });

    this.autocompleteDropdown.classList.add('show');
    this.searchInput.setAttribute('aria-expanded', 'true');
  }

  handleSearchKeydown(e) {
    if (!this.autocompleteDropdown.classList.contains('show')) return;
    const items = this.autocompleteDropdown.querySelectorAll('.autocomplete-item');
    if (items.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.selectedIndex = (this.selectedIndex + 1) % items.length;
      this.updateSelectedItem(items);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.selectedIndex = (this.selectedIndex - 1 + items.length) % items.length;
      this.updateSelectedItem(items);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (this.selectedIndex >= 0 && this.autocompleteResults[this.selectedIndex]) {
        this.selectLocation(this.autocompleteResults[this.selectedIndex]);
      } else if (this.autocompleteResults.length > 0) {
        this.selectLocation(this.autocompleteResults[0]);
      }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const isQuickAccess = !this.searchInput.value || this.searchInput.value.trim().length < 2;
      if (isQuickAccess && this.selectedIndex >= 0) {
        e.preventDefault();
        const favorites = LocationStore.getFavorites();
        const targetIdx = this.selectedIndex;
        if (targetIdx < favorites.length) {
          this.removeFavorite(targetIdx);
        } else {
          this.removeRecentSearch(targetIdx - favorites.length);
        }
        const remainingItems = this.autocompleteDropdown.querySelectorAll('.autocomplete-item');
        if (remainingItems.length > 0) {
          this.selectedIndex = Math.min(targetIdx, remainingItems.length - 1);
          this.updateSelectedItem(remainingItems);
        } else {
          this.closeAutocomplete();
        }
      }
    } else if (e.key === 'Escape') {
      this.closeAutocomplete();
    }
  }

  updateSelectedItem(items) {
    items.forEach((it, idx) => {
      const isSelected = idx === this.selectedIndex;
      it.classList.toggle('selected', isSelected);
      it.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      if (isSelected) {
        it.scrollIntoView({ block: 'nearest' });
        this.searchInput.setAttribute('aria-activedescendant', it.id);
      }
    });
    if (this.selectedIndex === -1) {
      this.searchInput.removeAttribute('aria-activedescendant');
    }
  }

  closeAutocomplete() {
    this.abortSearch();
    this.autocompleteDropdown.classList.remove('show');
    this.autocompleteDropdown.innerHTML = '';
    this.selectedIndex = -1;
    this.searchInput.setAttribute('aria-expanded', 'false');
    this.searchInput.removeAttribute('aria-activedescendant');
  }

  selectLocation(item) {
    this.abortSearch();
    this.currentLocation = {
      name: item.name,
      admin1: item.admin1 || '',
      country: item.country || '',
      country_code: (item.country_code || '').toUpperCase(),
      latitude: parseFloat(item.latitude),
      longitude: parseFloat(item.longitude),
      timezone: item.timezone || 'auto'
    };
    LocationStore.addRecent(this.currentLocation);
    this.searchInput.value = '';
    this.searchClearBtn.classList.remove('visible');
    this.closeAutocomplete();
    this.loadLocationWeather(this.currentLocation);
  }

  handleFavoriteToggle() {
    if (!this.currentLocation) return;
    const { added, name } = LocationStore.toggleFavorite(this.currentLocation);
    this.updateFavoriteButtonUI();
    this.showToast(added ? `Saved ${name} to favorites ⭐` : `Removed ${name} from favorites`);

    if (this.autocompleteDropdown.classList.contains('show') && (!this.searchInput.value || this.searchInput.value.trim().length < 2)) {
      this.renderQuickAccessDropdown();
    }
  }

  updateFavoriteButtonUI() {
    if (!this.heroFavoriteBtn) return;
    const isFav = LocationStore.isFavorite(this.currentLocation);
    this.heroFavoriteBtn.classList.toggle('favorited', isFav);
    const locName = this.currentLocation?.name || 'Location';
    const label = isFav ? `Remove ${locName} from favorites` : `Save ${locName} to favorites`;
    this.heroFavoriteBtn.setAttribute('aria-label', label);
    this.heroFavoriteBtn.setAttribute('title', label);
  }

  removeFavorite(idx) {
    const removed = LocationStore.removeFavorite(idx);
    if (removed) {
      this.updateFavoriteButtonUI();
      this.showToast(`Removed ${removed.name || 'city'} from favorites`);
      this.renderQuickAccessDropdown();
    }
  }

  removeRecentSearch(idx) {
    if (LocationStore.removeRecent(idx)) {
      this.renderQuickAccessDropdown();
    }
  }

  clearRecentSearches() {
    LocationStore.clearRecents();
    this.showToast('Cleared recent searches');
    this.renderQuickAccessDropdown();
  }

  handleSearchFocus() {
    const val = typeof this.searchInput.value === 'string' ? this.searchInput.value.trim() : '';
    if (val.length < 2) {
      this.renderQuickAccessDropdown();
    }
  }

  _buildQuickAccessGroup(items, label, headerHtml, isFavorite, startIdx) {
    const container = document.createElement('li');
    container.setAttribute('role', 'presentation');

    const group = document.createElement('ul');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);

    const header = document.createElement('li');
    header.setAttribute('role', 'presentation');
    header.className = 'dropdown-section-header';
    header.innerHTML = headerHtml;
    group.appendChild(header);

    items.forEach((item, idx) => {
      const itemIdx = startIdx + idx;
      const li = document.createElement('li');
      li.id = `autocomplete-opt-${itemIdx}`;
      li.className = 'autocomplete-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.setAttribute('aria-description', isFavorite ? 'Press Delete key to remove from favorites' : 'Press Delete key to remove from recents');
      const sub = [item.admin1, item.country].filter(Boolean).join(', ');
      const titlePrefix = isFavorite ? '⭐ ' : '';
      const deleteTitle = isFavorite ? 'Remove favorite (or press Delete)' : 'Remove from recents (or press Delete)';

      li.innerHTML = `
        <span class="autocomplete-city">${titlePrefix}${escapeHtml(item.name)}</span>
        <div class="dropdown-item-meta">
          ${sub ? `<span class="autocomplete-country">${escapeHtml(sub)}</span>` : ''}
          <span class="dropdown-delete-hint" role="presentation" title="${deleteTitle}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </span>
        </div>
      `;

      li.addEventListener('click', (e) => {
        if (e.target.closest('.dropdown-delete-hint')) return;
        this.selectLocation(item);
      });
      li.querySelector('.dropdown-delete-hint')?.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (isFavorite) this.removeFavorite(idx);
        else this.removeRecentSearch(idx);
      });
      group.appendChild(li);
    });

    container.appendChild(group);
    return { container, header };
  }

  renderQuickAccessDropdown() {
    const favorites = LocationStore.getFavorites();
    const recents = LocationStore.getRecents();

    if (favorites.length === 0 && recents.length === 0) {
      this.closeAutocomplete();
      return;
    }

    this.autocompleteResults = [...favorites, ...recents];
    this.selectedIndex = -1;
    this.autocompleteDropdown.innerHTML = '';

    if (favorites.length > 0) {
      const { container } = this._buildQuickAccessGroup(
        favorites,
        'Saved Favorites',
        `<span>★ Saved Favorites</span><span class="dropdown-item-badge">${favorites.length}</span>`,
        true,
        0
      );
      this.autocompleteDropdown.appendChild(container);
    }

    if (recents.length > 0) {
      const { container, header } = this._buildQuickAccessGroup(
        recents,
        'Recent Searches',
        '<span>🕒 Recent Searches</span><button type="button" class="dropdown-clear-btn" id="clear-recents-btn" tabindex="-1">Clear All</button>',
        false,
        favorites.length
      );
      header.querySelector('#clear-recents-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.clearRecentSearches();
      });
      this.autocompleteDropdown.appendChild(container);
    }

    this.autocompleteDropdown.classList.add('show');
    this.searchInput.setAttribute('aria-expanded', 'true');
  }

  async loadLocationWeather(location) {
    if (!location || isNaN(location.latitude) || isNaN(location.longitude)) {
      this.showToast('Invalid location coordinates.');
      return;
    }

    SafeStorage.setItem('weather_last_loc', location);
    if (this.weatherAbortController) this.weatherAbortController.abort();

    this.weatherAbortController = new AbortController();
    const currentController = this.weatherAbortController;
    this.isLoading = true;

    try {
      const [weather, aqi] = await Promise.all([
        WeatherApi.getWeather(location.latitude, location.longitude, location.timezone, currentController.signal),
        WeatherApi.getAirQuality(location.latitude, location.longitude, currentController.signal)
      ]);

      if (this.weatherAbortController !== currentController || currentController.signal.aborted) {
        return;
      }

      this.weatherData = weather;
      this.airQualityData = aqi;
      this.lastFetchAt = Date.now();

      if (this.heroErrorState) this.heroErrorState.style.display = 'none';
      if (this.heroVisual) this.heroVisual.style.display = 'flex';
      if (this.heroFooterStats) this.heroFooterStats.style.display = 'grid';
      document.querySelectorAll('.hourly-forecast-section, .daily-forecast-card, #metrics-grid').forEach(el => {
        el.classList.remove('forecast-stale');
      });

      this.renderAll();
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Failed to load weather:', err);
        if (this.heroErrorState) {
          this.heroErrorState.style.display = 'flex';
          if (this.heroErrorDesc) {
            this.heroErrorDesc.textContent = err.message || 'Unable to fetch weather forecast. Please check your network connection.';
          }
        }
        if (this.heroVisual) this.heroVisual.style.display = 'none';
        if (this.heroFooterStats) this.heroFooterStats.style.display = 'none';
        document.querySelectorAll('.hourly-forecast-section, .daily-forecast-card, #metrics-grid').forEach(el => {
          el.classList.add('forecast-stale');
        });
        this.showToast(err.message || 'Unable to fetch weather forecast.');
        this.announceA11y(`Error loading weather for ${location.name || 'location'}: ${err.message || 'Please check network connection.'}`);
      }
    } finally {
      if (this.weatherAbortController === currentController) {
        this.isLoading = false;
      }
    }
  }

  renderAll() {
    if (!this.weatherData) return;
    renderHeroCard(this, this.currentLocation, this.weatherData, this.unit, {
      announceA11y: (msg) => this.announceA11y(msg),
      updateFavoriteButtonUI: () => this.updateFavoriteButtonUI()
    });
    renderHourlyForecast(this, this.weatherData, this.unit, () => this.updateHourlyScrollArrows());
    renderDailyForecast(this, this.weatherData, this.unit);
    renderMetricsGrid(this, this.weatherData, this.airQualityData, this.unit);
  }

  scrollHourly(amount) {
    if (!this.hourlyStripContainer) return;
    this.hourlyStripContainer.scrollBy({ left: amount, behavior: 'smooth' });
    setTimeout(() => this.updateHourlyScrollArrows(), 350);
  }

  updateHourlyScrollArrows() {
    if (!this.hourlyStripContainer || !this.hourlyScrollLeftBtn || !this.hourlyScrollRightBtn) return;
    const { scrollLeft, scrollWidth, clientWidth } = this.hourlyStripContainer;
    this.hourlyScrollLeftBtn.disabled = scrollLeft <= 4;
    this.hourlyScrollRightBtn.disabled = scrollLeft + clientWidth >= scrollWidth - 4;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.app = new WeatherApp();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => reg.update())
      .catch((err) => console.warn('ServiceWorker registration error:', err));
  });
}

// CSP-compliant image fallback chain (data-fallback-src / data-fallback-hide -> not-available.svg)
window.addEventListener('error', (event) => {
  const target = event.target;
  if (!target || target.tagName !== 'IMG') return;
  if (typeof target.onerror === 'function' || target.dataset.fallback === '2') return;

  const resolveUrl = (p) => {
    try { return new URL(p, window.location.href).href; } catch { return p; }
  };

  if (target.dataset.fallbackHide === 'true') {
    target.dataset.fallback = '2';
    target.style.display = 'none';
    return;
  }

  if (!target.dataset.fallback && target.dataset.fallbackSrc &&
      resolveUrl(target.dataset.fallbackSrc) !== target.src) {
    target.dataset.fallback = '1';
    target.src = target.dataset.fallbackSrc;
    return;
  }

  target.dataset.fallback = '2';
  const ultimate = getIconPath('not-available.svg');
  if (resolveUrl(ultimate) !== target.src) {
    target.src = ultimate;
  }
}, true);
