import logging
import os
import re
import requests
from flask import Flask, jsonify, make_response, request, send_from_directory

from zephyr.config import (
    ALLOWED_ORIGINS,
    BASE_DIR,
    CACHE_TTL_AQI,
    CACHE_TTL_GEOCODING,
    CACHE_TTL_WEATHER,
    KV_REST_TOKEN,
    KV_REST_URL,
    MAX_CACHE_SIZE,
    MAX_RATE_BUCKETS,
    PROXY_HOPS,
    RATE_LIMIT_REQUESTS,
    RATE_LIMIT_WINDOW,
    load_open_meteo_params,
)
from zephyr.geo import (
    clean_location_name,
    get_client_ip,
    is_local_or_private_ip as _is_local_or_private_ip,
    parse_coordinates,
)
from zephyr.providers import (
    _HTTP_SESSION,
    fetch_air_quality,
    fetch_weather,
    http_get as _provider_http_get,
    lookup_ip_location,
    reverse_geocode_coords,
    search_geocoding,
)
from zephyr.resilience import CircuitBreaker, LRUCache, SlidingWindowRateLimiter, create_kv_client
from zephyr.security import register_security_hooks

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
)
logger = logging.getLogger('zephyr')

app = Flask(__name__, static_folder='static', static_url_path='/static')
register_security_hooks(app, lambda: ALLOWED_ORIGINS)

OPEN_METEO_PARAMS = load_open_meteo_params()
_PROXY_HOPS = PROXY_HOPS

_kv_client = create_kv_client(KV_REST_URL, KV_REST_TOKEN)
_cache = LRUCache(max_size=MAX_CACHE_SIZE, kv_client=_kv_client)
_CACHE = _cache.store

_rate_limiter = SlidingWindowRateLimiter(
    max_buckets=MAX_RATE_BUCKETS,
    max_requests=RATE_LIMIT_REQUESTS,
    window=RATE_LIMIT_WINDOW,
    kv_client=_kv_client,
)
_RATE_BUCKETS = _rate_limiter.buckets

_WEATHER_BREAKER = CircuitBreaker()


def _get_client_ip():
    return get_client_ip(request, _PROXY_HOPS)


def _check_rate_limit(ip):
    return _rate_limiter.allow(
        ip,
        max_buckets=MAX_RATE_BUCKETS,
        max_requests=RATE_LIMIT_REQUESTS,
        window=RATE_LIMIT_WINDOW,
    )


def _get_from_cache(key):
    return _cache.get(key)


def _get_fresh_cached(key):
    fresh, _ = _cache.get_fresh_or_stale(key)
    return fresh


def _set_to_cache(key, data, ttl, stale_ttl=None):
    _cache.set(key, data, ttl, stale_ttl=stale_ttl, max_size=MAX_CACHE_SIZE)


def _set_to_cache_stale(key, data, fresh_ttl=600, stale_ttl=7200):
    _cache.set(key, data, fresh_ttl, stale_ttl=stale_ttl, max_size=MAX_CACHE_SIZE)


def _http_get(url, params=None, timeout=5.0, headers=None):
    return _provider_http_get(url, params=params, timeout=timeout, headers=headers)


@app.route('/')
@app.route('/index.html')
def index():
    response = make_response(send_from_directory(BASE_DIR, 'index.html'))
    response.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
    response.headers['Pragma'] = 'no-cache'
    response.headers['Expires'] = '0'
    return response


@app.route('/sw.js')
def service_worker():
    response = make_response(send_from_directory(BASE_DIR, 'sw.js', mimetype='application/javascript'))
    response.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
    response.headers['Pragma'] = 'no-cache'
    response.headers['Expires'] = '0'
    return response


@app.route('/static/icons/<path:filename>')
def serve_weather_icon(filename):
    icons_dir = os.path.join(BASE_DIR, 'static', 'icons')
    response = make_response(send_from_directory(icons_dir, filename))
    response.headers['Cache-Control'] = 'public, max-age=3600, stale-while-revalidate=86400'
    return response


@app.route('/api/health')
def health_check():
    return jsonify({'status': 'healthy', 'service': 'zephyr-weather-app'}), 200


@app.route('/api/geocoding')
def geocoding():
    if not _check_rate_limit(_get_client_ip()):
        return jsonify({'error': 'Too many requests. Please slow down.'}), 429

    query = request.args.get('q', '').strip()
    if not query:
        return jsonify({'results': []})
    query = query[:100]

    cache_key = f"geo:{query.lower()}"
    cached = _get_from_cache(cache_key)
    if cached:
        return jsonify(cached)

    results, all_failed = search_geocoding(query, get_fn=_http_get)
    if all_failed:
        return jsonify({'error': 'Upstream geocoding providers unavailable', 'results': []}), 502

    payload = {'results': results}
    if results:
        _set_to_cache(cache_key, payload, CACHE_TTL_GEOCODING)
    return jsonify(payload)


@app.route('/api/ip-location')
def get_ip_location():
    ip = _get_client_ip()
    if not _check_rate_limit(ip):
        return jsonify({'error': 'Too many requests. Please slow down.'}), 429

    cache_key = f"iploc:{ip}"
    cached = _get_from_cache(cache_key)
    if cached:
        return jsonify(cached)

    payload = lookup_ip_location(ip, _is_local_or_private_ip(ip), get_fn=_http_get)
    if payload:
        _set_to_cache(cache_key, payload, CACHE_TTL_GEOCODING)
        return jsonify(payload)

    return jsonify({'error': 'Unable to determine location from IP'}), 404


@app.route('/api/reverse-geocode')
def reverse_geocode():
    if not _check_rate_limit(_get_client_ip()):
        return jsonify({'error': 'Too many requests. Please slow down.'}), 429

    lat = request.args.get('lat')
    lon = request.args.get('lon')
    if not lat or not lon:
        return jsonify({'error': 'Missing coordinates'}), 400

    lat_f, lon_f = parse_coordinates(lat, lon)
    if lat_f is None or lon_f is None:
        return jsonify({'error': 'Invalid coordinates format'}), 400

    cache_key = f"revgeo:{lat_f:.3f}:{lon_f:.3f}"
    cached = _get_from_cache(cache_key)
    if cached:
        return jsonify(cached)

    payload, resolved = reverse_geocode_coords(lat_f, lon_f, get_fn=_http_get)
    if resolved:
        _set_to_cache(cache_key, payload, CACHE_TTL_GEOCODING)
    return jsonify(payload)


@app.route('/api/weather')
def get_weather():
    lat = request.args.get('lat')
    lon = request.args.get('lon')
    timezone = request.args.get('timezone', 'auto')

    if not lat or not lon:
        return jsonify({'error': 'Latitude and longitude are required'}), 400

    lat_f, lon_f = parse_coordinates(lat, lon)
    if lat_f is None or lon_f is None:
        return jsonify({'error': 'Invalid coordinates format'}), 400

    timezone = str(timezone).strip()[:50] or 'auto'
    if not re.match(r'^[A-Za-z0-9_/+\-]+$', timezone):
        timezone = 'auto'

    cache_key = f"weather:{lat_f}:{lon_f}:{timezone}"
    fresh_cached, stale_candidate = _cache.get_fresh_or_stale(cache_key)
    if fresh_cached is not None:
        return jsonify(fresh_cached)

    if not _check_rate_limit(_get_client_ip()):
        return jsonify({'error': 'Too many requests. Please slow down.'}), 429

    if not _WEATHER_BREAKER.allow_request():
        if stale_candidate:
            resp = make_response(jsonify(stale_candidate))
            resp.headers['X-Zephyr-Stale'] = '1'
            return resp
        return jsonify({'error': 'Upstream weather service temporarily unavailable (circuit open)'}), 503

    try:
        data = fetch_weather(lat_f, lon_f, timezone, OPEN_METEO_PARAMS, get_fn=_http_get)
        _WEATHER_BREAKER.record_success()
        _set_to_cache_stale(cache_key, data, fresh_ttl=CACHE_TTL_WEATHER, stale_ttl=7200)
        return jsonify(data)
    except requests.RequestException as exc:
        _WEATHER_BREAKER.record_failure()
        logger.error("Open-Meteo forecast API error: %s", exc)
        if stale_candidate:
            resp = make_response(jsonify(stale_candidate))
            resp.headers['X-Zephyr-Stale'] = '1'
            return resp
        return jsonify({'error': 'Failed to fetch weather forecast data'}), 502


@app.route('/api/air-quality')
def get_air_quality():
    lat = request.args.get('lat')
    lon = request.args.get('lon')
    if not lat or not lon:
        return jsonify({'error': 'Missing coordinates'}), 400

    lat_f, lon_f = parse_coordinates(lat, lon)
    if lat_f is None or lon_f is None:
        return jsonify({'error': 'Invalid coordinates format'}), 400

    cache_key = f"aqi:{lat_f}:{lon_f}"
    cached = _get_from_cache(cache_key)
    if cached:
        return jsonify(cached)

    if not _check_rate_limit(_get_client_ip()):
        return jsonify({'error': 'Too many requests. Please slow down.'}), 429

    try:
        data = fetch_air_quality(lat_f, lon_f, get_fn=_http_get)
        _set_to_cache(cache_key, data, CACHE_TTL_AQI)
        return jsonify(data)
    except requests.RequestException as exc:
        logger.warning("Air quality fetch warning for (%s, %s): %s", lat_f, lon_f, exc)
        return jsonify({
            'current': {'us_aqi': None, 'pm2_5': None, 'pm10': None, 'ozone': None}
        })


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    debug_mode = os.environ.get('FLASK_DEBUG', '0').lower() in ('1', 'true', 'yes')
    logger.info("Starting Zephyr on http://127.0.0.1:%s (debug=%s)", port, debug_mode)
    app.run(host='0.0.0.0', port=port, debug=debug_mode)
