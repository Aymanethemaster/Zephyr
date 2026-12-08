import json
import logging
import os

logger = logging.getLogger('zephyr')

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARAMS_PATH = os.path.join(BASE_DIR, 'static', 'js', 'weather-params.json')

ALLOWED_ORIGINS = {
    origin.strip().rstrip('/').lower()
    for origin in os.environ.get('ALLOWED_ORIGINS', '').split(',')
    if origin.strip()
}

MAX_CACHE_SIZE = 2000
CACHE_TTL_WEATHER = 600
CACHE_TTL_GEOCODING = 3600
CACHE_TTL_AQI = 900

MAX_RATE_BUCKETS = 5000
RATE_LIMIT_REQUESTS = 60
RATE_LIMIT_WINDOW = 60

KV_REST_URL = (os.environ.get('KV_REST_API_URL') or os.environ.get('UPSTASH_REDIS_REST_URL') or '').rstrip('/')
KV_REST_TOKEN = os.environ.get('KV_REST_API_TOKEN') or os.environ.get('UPSTASH_REDIS_REST_TOKEN') or ''

_RAW_HOPS = os.environ.get('PROXY_HOPS')
if _RAW_HOPS is not None and _RAW_HOPS.isdigit():
    PROXY_HOPS = int(_RAW_HOPS)
elif os.environ.get('BEHIND_PROXY') == '1' or os.environ.get('RENDER') or os.environ.get('HEROKU'):
    PROXY_HOPS = 1
else:
    PROXY_HOPS = 0

DEFAULT_OPEN_METEO_PARAMS = {
    'current': [
        'temperature_2m', 'relative_humidity_2m', 'apparent_temperature',
        'is_day', 'precipitation', 'weather_code', 'cloud_cover',
        'pressure_msl', 'surface_pressure', 'wind_speed_10m',
        'wind_direction_10m', 'wind_gusts_10m', 'uv_index',
    ],
    'hourly': [
        'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
        'apparent_temperature', 'precipitation_probability', 'precipitation',
        'weather_code', 'pressure_msl', 'visibility', 'wind_speed_10m',
        'wind_direction_10m', 'uv_index', 'is_day',
    ],
    'daily': [
        'weather_code', 'temperature_2m_max', 'temperature_2m_min',
        'apparent_temperature_max', 'apparent_temperature_min', 'sunrise',
        'sunset', 'uv_index_max', 'precipitation_sum', 'precipitation_hours',
        'precipitation_probability_max', 'wind_speed_10m_max',
    ],
    'forecast_days': 8,
}


def load_open_meteo_params():
    """Load shared Open-Meteo query fields from static/js/weather-params.json."""
    try:
        with open(PARAMS_PATH, 'r', encoding='utf-8') as f:
            data = json.load(f)
        if all(k in data for k in ('current', 'hourly', 'daily')):
            return data
    except Exception as exc:
        logger.warning("Could not read %s: %s; using defaults", PARAMS_PATH, exc)
    return DEFAULT_OPEN_METEO_PARAMS
