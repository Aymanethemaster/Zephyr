import logging
from urllib.parse import urlparse
from flask import jsonify, request

logger = logging.getLogger('zephyr')


def register_security_hooks(app, get_allowed_origins):
    """Register origin verification and CSP/security response headers."""

    @app.before_request
    def verify_api_origin():
        if not (request.path.startswith('/api/') and request.path != '/api/health'):
            return None

        allowed_origins = get_allowed_origins()
        if not allowed_origins:
            return None

        sec_fetch_site = request.headers.get('Sec-Fetch-Site', '').lower()
        if sec_fetch_site in ('same-origin', 'same-site', 'none'):
            return None

        raw_origin = request.headers.get('Origin') or request.headers.get('Referer')
        if not raw_origin:
            return jsonify({'error': 'Forbidden: missing origin or referer header'}), 403

        parsed = urlparse(raw_origin)
        if parsed.scheme and parsed.netloc:
            origin_normalized = f"{parsed.scheme}://{parsed.netloc}".lower()
        else:
            origin_normalized = raw_origin.strip().rstrip('/').lower()

        if origin_normalized not in allowed_origins and parsed.netloc.lower() not in allowed_origins:
            logger.warning("Blocked unauthorized cross-origin API request from: %s", raw_origin)
            return jsonify({'error': 'Forbidden: unauthorized cross-origin proxy request'}), 403

        return None

    @app.after_request
    def set_security_headers(response):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
        response.headers['Permissions-Policy'] = 'geolocation=(self)'

        is_secure = (
            request.is_secure
            or request.headers.get('X-Forwarded-Proto', '').lower() == 'https'
        )
        if is_secure:
            response.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains; preload'

        csp = [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "font-src 'self'",
            "img-src 'self' data: https: blob:",
            "connect-src 'self' https://*.open-meteo.com https://photon.komoot.io https://api.bigdatacloud.net https://get.geojs.io",
            "manifest-src 'self'",
            "base-uri 'self'",
            "form-action 'self'",
            "object-src 'none'",
        ]
        if is_secure:
            csp.append("upgrade-insecure-requests")

        response.headers['Content-Security-Policy'] = "; ".join(csp) + ";"
        return response
