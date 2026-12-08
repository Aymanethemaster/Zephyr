# Zephyr

A lightweight, real-time weather web app and PWA built with **Python (Flask)** and **vanilla HTML, CSS, and JavaScript**. Zero API keys, zero tracking, and offline support.

[![Live Demo](https://img.shields.io/badge/demo-live-brightgreen.svg)](https://zephyr-mocha.vercel.app)
[![Video Demo](https://img.shields.io/badge/demo-youtube-red.svg)](https://youtu.be/WSgSxj3xZZM)

## Features

- **Forecasts**: Current conditions, 24-hour hourly strip, and 7-day outlook with proportional temperature range bars.
- **Atmospheric Metrics**: UV Index, Beaufort wind scale, dew point, barometric pressure, solar ephemeris/lunar phase, and Air Quality Index (AQI).
- **Zero-Key Public APIs**: Open-Meteo (Weather & AQI), Photon Komoot (Geocoding), BigDataCloud, and GeoJS (IP/Reverse Geolocation).
- **Hybrid Mode**: Runs with the Flask proxy backend (LRU cache, rate limiting, circuit breaker) or as a standalone static PWA with direct API fallbacks.
- **Offline & Accessible**: Service Worker precaching for 120+ weather SVGs, keyboard shortcuts (`/` or `Ctrl+K` for search, `U` for units), and WAI-ARIA 1.2 combobox navigation.

## Quick Start

```bash
python -m venv venv
venv\Scripts\activate  # macOS/Linux: source venv/bin/activate
pip install -r requirements.txt
python app.py
```

Open `http://localhost:5000`.

## Configuration

| Variable | Description | Default |
| :--- | :--- | :--- |
| `ALLOWED_ORIGINS` | Comma-separated allowed origins for `/api/*` | *(open for local dev)* |
| `BEHIND_PROXY` | Set to `1` behind a reverse proxy | `0` |
| `PORT` | Server port | `5000` |
| `FLASK_DEBUG` | Enable debug mode (`1` or `true`) | `0` |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | Optional Upstash / Vercel KV REST credentials for shared cache & rate limiting | *(in-memory)* |

## Tests

```bash
pip install -r requirements-dev.txt
pytest -v
node --test tests/test_utils.mjs tests/test_m2_stress.mjs tests/test_m2_sw_a11y_stress.mjs
```

## License

[MIT](LICENSE)
