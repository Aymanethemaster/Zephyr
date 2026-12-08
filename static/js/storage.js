/**
 * Safe localStorage wrapper and persisted location stores (favorites & recents).
 */
export const SafeStorage = {
  getItem(key, fallback = null) {
    try {
      const val = localStorage.getItem(key);
      return val === null ? fallback : JSON.parse(val);
    } catch {
      return fallback;
    }
  },
  setItem(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  getString(key, fallback = '') {
    try {
      return localStorage.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  },
  setString(key, value) {
    try {
      localStorage.setItem(key, String(value));
      return true;
    } catch {
      return false;
    }
  }
};

function isSameLocation(a, b) {
  if (!a || !b) return false;
  if (a.name && b.name && a.name.toLowerCase() === b.name.toLowerCase()) return true;
  return (
    typeof a.latitude === 'number' &&
    typeof b.latitude === 'number' &&
    Math.abs(a.latitude - b.latitude) < 0.05 &&
    Math.abs(a.longitude - b.longitude) < 0.05
  );
}

function serializeLocation(loc) {
  return {
    name: loc.name || 'Location',
    admin1: loc.admin1 || '',
    country: loc.country || '',
    latitude: loc.latitude,
    longitude: loc.longitude,
    timezone: loc.timezone || 'auto'
  };
}

export const LocationStore = {
  getFavorites() {
    const favs = SafeStorage.getItem('weather_favorites', []);
    return Array.isArray(favs) ? favs : [];
  },

  isFavorite(loc) {
    return Boolean(loc) && this.getFavorites().some(f => isSameLocation(f, loc));
  },

  toggleFavorite(loc) {
    if (!loc) return { added: false, name: 'Location' };
    const favs = this.getFavorites();
    const idx = favs.findIndex(f => isSameLocation(f, loc));
    const name = loc.name || 'Location';

    if (idx >= 0) {
      favs.splice(idx, 1);
      SafeStorage.setItem('weather_favorites', favs);
      return { added: false, name };
    }

    favs.unshift(serializeLocation(loc));
    if (favs.length > 12) favs.pop();
    SafeStorage.setItem('weather_favorites', favs);
    return { added: true, name };
  },

  removeFavorite(idx) {
    const favs = this.getFavorites();
    if (idx < 0 || idx >= favs.length) return null;
    const removed = favs.splice(idx, 1)[0];
    SafeStorage.setItem('weather_favorites', favs);
    return removed;
  },

  getRecents() {
    const recents = SafeStorage.getItem('weather_recents', []);
    return Array.isArray(recents) ? recents : [];
  },

  addRecent(loc) {
    if (!loc || !loc.name || isNaN(loc.latitude) || isNaN(loc.longitude)) return;
    const recents = this.getRecents().filter(r =>
      !(r.name.toLowerCase() === loc.name.toLowerCase() &&
        Math.abs(r.latitude - loc.latitude) < 0.05 &&
        Math.abs(r.longitude - loc.longitude) < 0.05)
    );
    recents.unshift(serializeLocation(loc));
    if (recents.length > 6) recents.pop();
    SafeStorage.setItem('weather_recents', recents);
  },

  removeRecent(idx) {
    const recents = this.getRecents();
    if (idx < 0 || idx >= recents.length) return false;
    recents.splice(idx, 1);
    SafeStorage.setItem('weather_recents', recents);
    return true;
  },

  clearRecents() {
    SafeStorage.setItem('weather_recents', []);
  }
};
