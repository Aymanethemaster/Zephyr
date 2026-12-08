import json
import threading
import pytest
from werkzeug.serving import make_server

from app import app

playwright_sync = pytest.importorskip('playwright.sync_api')
sync_playwright = playwright_sync.sync_playwright
expect = playwright_sync.expect


def _sample_weather(temp_c=20.0, code=0, stale=False):
    hours = [f"2026-12-08T{h:02d}:00" for h in range(24)] + [f"2026-12-09T{h:02d}:00" for h in range(24)]
    days = [f"2026-12-{8 + d:02d}" for d in range(7)]
    return {
        'current': {
            'time': '2026-12-08T12:00',
            'temperature_2m': temp_c,
            'relative_humidity_2m': 55,
            'apparent_temperature': temp_c - 1,
            'is_day': 1,
            'precipitation': 0,
            'weather_code': code,
            'cloud_cover': 10,
            'pressure_msl': 1016,
            'surface_pressure': 1014,
            'wind_speed_10m': 14,
            'wind_direction_10m': 180,
            'wind_gusts_10m': 22,
            'uv_index': 4.0,
        },
        'hourly': {
            'time': hours,
            'temperature_2m': [temp_c + (h % 4) - 1 for h in range(48)],
            'relative_humidity_2m': [55] * 48,
            'dew_point_2m': [10] * 48,
            'apparent_temperature': [temp_c - 1] * 48,
            'precipitation_probability': [10] * 48,
            'precipitation': [0] * 48,
            'weather_code': [code] * 48,
            'pressure_msl': [1016] * 48,
            'visibility': [10000] * 48,
            'wind_speed_10m': [14] * 48,
            'wind_direction_10m': [180] * 48,
            'uv_index': [4.0] * 48,
            'is_day': [1 if 6 <= (h % 24) <= 18 else 0 for h in range(48)],
        },
        'daily': {
            'time': days,
            'weather_code': [code] * 7,
            'temperature_2m_max': [temp_c + 3] * 7,
            'temperature_2m_min': [temp_c - 4] * 7,
            'apparent_temperature_max': [temp_c + 2] * 7,
            'apparent_temperature_min': [temp_c - 5] * 7,
            'sunrise': [f"{d}T07:30" for d in days],
            'sunset': [f"{d}T17:15" for d in days],
            'uv_index_max': [4.5] * 7,
            'precipitation_sum': [0] * 7,
            'precipitation_hours': [0] * 7,
            'precipitation_probability_max': [10] * 7,
            'wind_speed_10m_max': [18] * 7,
        },
    }


@pytest.fixture(scope='module')
def live_server_url():
    server = make_server('127.0.0.1', 0, app)
    port = server.server_port
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def _install_api_mocks(page, weather_temp=20.0, stale=False):
    def handle_routes(route):
        url = route.request.url
        if '/api/ip-location' in url:
            return route.fulfill(
                status=200,
                content_type='application/json',
                body=json.dumps({
                    'name': 'Paris',
                    'admin1': 'Ile-de-France',
                    'country': 'France',
                    'country_code': 'FR',
                    'latitude': 48.8566,
                    'longitude': 2.3522,
                    'timezone': 'Europe/Paris',
                }),
            )
        if '/api/geocoding' in url:
            return route.fulfill(
                status=200,
                content_type='application/json',
                body=json.dumps({
                    'results': [{
                        'id': 1,
                        'name': 'Tokyo',
                        'admin1': 'Tokyo',
                        'country': 'Japan',
                        'country_code': 'JP',
                        'latitude': 35.6762,
                        'longitude': 139.6503,
                        'timezone': 'Asia/Tokyo',
                    }]
                }),
            )
        if '/api/weather' in url:
            headers = {'Content-Type': 'application/json'}
            if stale:
                headers['X-Zephyr-Stale'] = '1'
                headers['Date'] = 'Tue, 08 Dec 2026 12:00:00 GMT'
            return route.fulfill(
                status=200,
                headers=headers,
                body=json.dumps(_sample_weather(temp_c=weather_temp)),
            )
        if '/api/air-quality' in url:
            return route.fulfill(
                status=200,
                content_type='application/json',
                body=json.dumps({'current': {'us_aqi': 28, 'pm2_5': 6.2}}),
            )
        return route.continue_()

    page.route('**/api/**', handle_routes)


def test_e2e_initial_load_and_render(live_server_url):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers='block')
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        _install_api_mocks(page, weather_temp=20.0)

        page.goto(live_server_url, wait_until='domcontentloaded')
        expect(page.locator('#hero-location-name')).to_have_text('Paris')

        expect(page.locator('#hero-temp')).to_have_text('20°')
        expect(page.locator('#hero-condition')).to_have_text('Clear Sky')
        assert page.locator('#hourly-strip .hourly-item').count() == 24
        assert page.locator('#daily-list .daily-row').count() == 7
        expect(page.locator('#aqi-val')).to_have_text('28')
        assert errors == []
        browser.close()


def test_e2e_search_and_select_city(live_server_url):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers='block')
        page = context.new_page()
        _install_api_mocks(page, weather_temp=20.0)

        page.goto(live_server_url, wait_until='domcontentloaded')
        expect(page.locator('#hero-location-name')).to_have_text('Paris')

        page.fill('#search-input', 'Tokyo')
        option = page.locator('#autocomplete-dropdown .autocomplete-item', has_text='Tokyo')
        option.wait_for(state='visible')
        option.click()

        expect(page.locator('#hero-location-name')).to_have_text('Tokyo')
        expect(page.locator('#hero-location-sub')).to_have_text('Tokyo, Japan')
        browser.close()


def test_e2e_unit_toggle(live_server_url):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers='block')
        page = context.new_page()
        _install_api_mocks(page, weather_temp=20.0)

        page.goto(live_server_url, wait_until='domcontentloaded')
        expect(page.locator('#hero-temp')).to_have_text('20°')

        page.click('#unit-f')
        expect(page.locator('#hero-temp')).to_have_text('68°')

        page.click('#unit-c')
        expect(page.locator('#hero-temp')).to_have_text('20°')
        browser.close()


def test_e2e_favorite_toggle_and_quick_access(live_server_url):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers='block')
        page = context.new_page()
        _install_api_mocks(page, weather_temp=20.0)

        page.goto(live_server_url, wait_until='domcontentloaded')
        expect(page.locator('#hero-location-name')).to_have_text('Paris')

        page.click('#hero-favorite-btn')
        assert 'favorited' in (page.locator('#hero-favorite-btn').get_attribute('class') or '')

        page.click('#search-input')
        fav_item = page.locator('#autocomplete-dropdown .autocomplete-item', has_text='Paris')
        fav_item.wait_for(state='visible')
        browser.close()


def test_e2e_stale_forecast_badge(live_server_url):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers='block')
        page = context.new_page()
        _install_api_mocks(page, weather_temp=18.0, stale=True)

        page.goto(live_server_url, wait_until='domcontentloaded')
        expect(page.locator('#hero-location-name')).to_have_text('Paris')

        badge = page.locator('#hero-stale-badge')
        badge.wait_for(state='visible')
        assert 'Cached forecast' in (badge.text_content() or '')
        browser.close()
