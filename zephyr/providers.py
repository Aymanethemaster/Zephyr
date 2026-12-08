import logging
import requests
from requests.adapters import HTTPAdapter

from .geo import clean_location_name

logger = logging.getLogger('zephyr')

_HTTP_SESSION = requests.Session()
_ADAPTER = HTTPAdapter(pool_connections=16, pool_maxsize=32, max_retries=0)
_HTTP_SESSION.mount('https://', _ADAPTER)
_HTTP_SESSION.mount('http://', _ADAPTER)

_NON_GEO_KEYS = {'amenity', 'craft', 'shop', 'tourism', 'leisure'}
_NON_GEO_VALS = {'brewery', 'bar', 'cafe', 'pub', 'restaurant', 'hotel', 'hostel', 'nightclub', 'supermarket'}


def http_get(url, params=None, timeout=5.0, headers=None):
    """Execute a pooled GET request with redirects disabled."""
    return _HTTP_SESSION.get(
        url,
        params=params,
        timeout=timeout,
        headers=headers,
        allow_redirects=False,
    )


def search_geocoding(query, get_fn=http_get):
    """Query Open-Meteo Geocoding with Photon fuzzy fallback. Returns (results, all_failed)."""
    results = []
    seen_coords = set()
    open_meteo_failed = False
    photon_failed = False

    try:
        resp = get_fn(
            'https://geocoding-api.open-meteo.com/v1/search',
            params={'name': query, 'count': 8, 'language': 'en', 'format': 'json'},
            timeout=3.0,
        )
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data.get('results'), list):
            for item in data['results']:
                coord_key = f"{round(item.get('latitude', 0), 2)},{round(item.get('longitude', 0), 2)}"
                if coord_key not in seen_coords:
                    seen_coords.add(coord_key)
                    results.append({
                        'id': item.get('id'),
                        'name': item.get('name'),
                        'latitude': item.get('latitude'),
                        'longitude': item.get('longitude'),
                        'country': item.get('country', ''),
                        'country_code': item.get('country_code', ''),
                        'admin1': item.get('admin1', ''),
                        'timezone': item.get('timezone', 'auto'),
                    })
    except requests.RequestException as exc:
        open_meteo_failed = True
        logger.warning("Open-Meteo geocoding warning for '%s': %s", query, exc)

    if len(results) < 2:
        try:
            p_resp = get_fn(
                'https://photon.komoot.io/api/',
                params={'q': query, 'limit': 8},
                headers={'User-Agent': 'ZephyrWeatherApp/1.0'},
                timeout=3.0,
            )
            p_resp.raise_for_status()
            p_data = p_resp.json()
            for feat in p_data.get('features', []):
                props = feat.get('properties', {})
                if props.get('osm_key', '') in _NON_GEO_KEYS and props.get('osm_value', '') in _NON_GEO_VALS:
                    continue
                coords = feat.get('geometry', {}).get('coordinates', [])
                if len(coords) >= 2:
                    lon, lat = round(float(coords[0]), 4), round(float(coords[1]), 4)
                    coord_key = f"{round(lat, 2)},{round(lon, 2)}"
                    if coord_key not in seen_coords:
                        seen_coords.add(coord_key)
                        raw_name = props.get('name') or props.get('city') or props.get('district') or query
                        raw_admin = props.get('state') or props.get('county') or ''
                        results.append({
                            'id': props.get('osm_id', f"osm_{lat}_{lon}"),
                            'name': clean_location_name(raw_name),
                            'latitude': lat,
                            'longitude': lon,
                            'country': clean_location_name(props.get('country', '')),
                            'country_code': (props.get('countrycode') or '').upper(),
                            'admin1': clean_location_name(raw_admin),
                            'timezone': 'auto',
                        })
        except requests.RequestException as exc:
            photon_failed = True
            logger.warning("Photon fallback geocoding warning for '%s': %s", query, exc)

    return results, (not results and open_meteo_failed and photon_failed)


def lookup_ip_location(ip, is_local_ip, get_fn=http_get):
    """Resolve approximate location from IP via BigDataCloud with GeoJS fallback."""
    try:
        bdc_params = {'localityLanguage': 'en'}
        if not is_local_ip:
            bdc_params['ip'] = ip
        resp = get_fn(
            'https://api.bigdatacloud.net/data/reverse-geocode-client',
            params=bdc_params,
            timeout=4,
        )
        resp.raise_for_status()
        data = resp.json()
        lat, lon = data.get('latitude'), data.get('longitude')
        if lat is not None and lon is not None:
            city = (
                data.get('city')
                or data.get('locality')
                or data.get('principalSubdivision')
                or data.get('countryName')
                or 'Current Location'
            )
            admin1 = data.get('principalSubdivision', '')
            return {
                'name': city,
                'admin1': admin1 if admin1 != city else '',
                'country': data.get('countryName', ''),
                'country_code': data.get('countryCode', ''),
                'latitude': round(float(lat), 4),
                'longitude': round(float(lon), 4),
                'timezone': 'auto',
            }
    except (requests.RequestException, ValueError, TypeError) as exc:
        logger.warning("BigDataCloud IP location warning for '%s': %s", ip, exc)

    try:
        g_url = f'https://get.geojs.io/v1/ip/geo/{ip}.json' if not is_local_ip else 'https://get.geojs.io/v1/ip/geo.json'
        g_resp = get_fn(g_url, timeout=3.5)
        g_resp.raise_for_status()
        g_data = g_resp.json()
        lat, lon = g_data.get('latitude'), g_data.get('longitude')
        if lat is not None and lon is not None:
            city = g_data.get('city') or g_data.get('region') or g_data.get('country') or 'Current Location'
            admin1 = g_data.get('region', '')
            return {
                'name': city,
                'admin1': admin1 if admin1 != city else '',
                'country': g_data.get('country', ''),
                'country_code': g_data.get('country_code', ''),
                'latitude': round(float(lat), 4),
                'longitude': round(float(lon), 4),
                'timezone': g_data.get('timezone', 'auto'),
            }
    except (requests.RequestException, ValueError, TypeError) as exc:
        logger.warning("GeoJS IP location warning for '%s': %s", ip, exc)

    return None


def reverse_geocode_coords(lat_f, lon_f, get_fn=http_get):
    """Resolve coordinates to a city name, falling back to formatted coordinates."""
    try:
        resp = get_fn(
            'https://api.bigdatacloud.net/data/reverse-geocode-client',
            params={'latitude': lat_f, 'longitude': lon_f, 'localityLanguage': 'en'},
            timeout=4,
        )
        resp.raise_for_status()
        data = resp.json()
        city = (
            data.get('city')
            or data.get('locality')
            or data.get('principalSubdivision')
            or data.get('countryName')
            or 'Current Location'
        )
        admin1 = data.get('principalSubdivision', '')
        return {
            'name': city,
            'admin1': admin1 if admin1 != city else '',
            'country': data.get('countryName', ''),
            'country_code': data.get('countryCode', ''),
            'latitude': lat_f,
            'longitude': lon_f,
        }, True
    except requests.RequestException as exc:
        logger.warning("Reverse geocode fallback for (%s, %s): %s", lat_f, lon_f, exc)
        return {
            'name': f"{lat_f:.2f}°, {lon_f:.2f}°",
            'admin1': '',
            'country': '',
            'country_code': '',
            'latitude': lat_f,
            'longitude': lon_f,
        }, False


def fetch_weather(lat_f, lon_f, timezone, params_cfg, get_fn=http_get):
    """Fetch current, hourly, and daily forecast data from Open-Meteo."""
    resp = get_fn(
        'https://api.open-meteo.com/v1/forecast',
        params={
            'latitude': lat_f,
            'longitude': lon_f,
            'current': ','.join(params_cfg['current']),
            'hourly': ','.join(params_cfg['hourly']),
            'daily': ','.join(params_cfg['daily']),
            'timezone': timezone,
            'forecast_days': params_cfg.get('forecast_days', 8),
        },
        timeout=8,
    )
    resp.raise_for_status()
    return resp.json()


def fetch_air_quality(lat_f, lon_f, get_fn=http_get):
    """Fetch current air quality metrics from Open-Meteo Air Quality API."""
    resp = get_fn(
        'https://air-quality-api.open-meteo.com/v1/air-quality',
        params={
            'latitude': lat_f,
            'longitude': lon_f,
            'current': 'european_aqi,us_aqi,pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone',
        },
        timeout=6,
    )
    resp.raise_for_status()
    return resp.json()
