import ipaddress
import math
import re


def clean_location_name(name_str):
    """Extract primary name from multilingual strings while preserving non-Latin scripts."""
    if not name_str:
        return ''
    first = str(name_str).split('/')[0].split(';')[0].strip()
    match = re.match(r'^[\w\s\-\.\'\(\)\u00C0-\u024F]+', first, re.ASCII)
    if match and len(match.group(0).strip()) >= 2:
        return match.group(0).strip()
    return first


def parse_coordinates(lat, lon):
    """Validate and round latitude/longitude to 4 decimal places."""
    if lat is None or lon is None or lat == '' or lon == '':
        return None, None
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (ValueError, TypeError):
        return None, None

    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        return None, None
    if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0):
        return None, None

    return round(lat_f, 4), round(lon_f, 4)


def is_local_or_private_ip(ip_str):
    """Return True if IP is loopback, private, link-local, reserved, or invalid."""
    if not ip_str or ip_str in ('localhost', 'unknown'):
        return True
    try:
        addr = ipaddress.ip_address(ip_str)
        return (
            addr.is_loopback
            or addr.is_private
            or addr.is_link_local
            or addr.is_reserved
            or addr.is_multicast
            or addr.is_unspecified
        )
    except ValueError:
        return True


def get_client_ip(req, proxy_hops=0):
    """Return client IP, reading X-Forwarded-For right-to-left only when behind a proxy."""
    if proxy_hops > 0:
        xff = req.headers.get('X-Forwarded-For', '')
        if xff:
            parts = [p.strip() for p in xff.split(',') if p.strip()]
            if parts:
                return parts[max(0, len(parts) - proxy_hops)]
    return req.remote_addr or '127.0.0.1'
