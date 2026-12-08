from collections import OrderedDict
import json
import logging
import math
import threading
import time
from urllib.parse import quote
import requests

logger = logging.getLogger('zephyr')


class UpstashKVClient:
    """Optional Redis/Vercel KV REST client for shared cache and rate limiting across serverless instances."""

    def __init__(self, url, token, timeout=1.5):
        self.url = url.rstrip('/')
        self.token = token
        self.timeout = timeout
        self._session = requests.Session()
        self._headers = {'Authorization': f'Bearer {token}'}

    def get_json(self, key):
        try:
            resp = self._session.get(
                f"{self.url}/get/{quote(key, safe='')}",
                headers=self._headers,
                timeout=self.timeout,
                allow_redirects=False,
            )
            if not resp.ok:
                return None
            raw = resp.json().get('result')
            return json.loads(raw) if isinstance(raw, str) else raw
        except Exception as exc:
            logger.debug("KV get failed for %s: %s", key, exc)
            return None

    def set_json(self, key, value, ex_seconds):
        try:
            ttl = max(1, int(math.ceil(ex_seconds)))
            resp = self._session.post(
                self.url,
                headers=self._headers,
                json=['SET', key, json.dumps(value), 'EX', ttl],
                timeout=self.timeout,
                allow_redirects=False,
            )
            return resp.ok
        except Exception as exc:
            logger.debug("KV set failed for %s: %s", key, exc)
            return False

    def incr_window(self, key, window_seconds):
        """Increment a fixed-window counter atomically and return the current count, or None on error."""
        try:
            ttl = max(1, int(math.ceil(window_seconds)))
            resp = self._session.post(
                f"{self.url}/pipeline",
                headers=self._headers,
                json=[['INCR', key], ['EXPIRE', key, ttl, 'NX']],
                timeout=self.timeout,
                allow_redirects=False,
            )
            if not resp.ok:
                return None
            results = resp.json()
            if isinstance(results, list) and results:
                return int(results[0].get('result', 0))
            return None
        except Exception as exc:
            logger.debug("KV incr_window failed for %s: %s", key, exc)
            return None


def create_kv_client(url, token):
    if url and token:
        return UpstashKVClient(url, token)
    return None


class LRUCache:
    """Thread-safe bounded LRU cache with optional L2 KV store and stale-while-revalidate TTLs."""

    def __init__(self, max_size=2000, kv_client=None):
        self.max_size = max_size
        self.store = OrderedDict()
        self._lock = threading.Lock()
        self.kv_client = kv_client

    def get(self, key):
        """Return fresh value and update LRU order, or None if stale/missing."""
        with self._lock:
            entry = self.store.get(key)
            if entry is not None:
                fresh_until, stale_until, data = entry
                now = time.time()
                if now < fresh_until:
                    self.store.move_to_end(key)
                    return data
                if now >= stale_until:
                    del self.store[key]
                return None

        if self.kv_client:
            kv_entry = self.kv_client.get_json(f"cache:{key}")
            if isinstance(kv_entry, dict) and 'fresh_until' in kv_entry and 'data' in kv_entry:
                now = time.time()
                if now < kv_entry['fresh_until']:
                    self._put_local(key, kv_entry['fresh_until'], kv_entry.get('stale_until', kv_entry['fresh_until']), kv_entry['data'])
                    return kv_entry['data']
        return None

    def get_fresh_or_stale(self, key):
        """Return (fresh_data, stale_data) without evicting a usable stale entry."""
        with self._lock:
            entry = self.store.get(key)
            if entry is not None:
                fresh_until, stale_until, data = entry
                now = time.time()
                if now < fresh_until:
                    self.store.move_to_end(key)
                    return data, None
                if now < stale_until:
                    return None, data
                return None, None

        if self.kv_client:
            kv_entry = self.kv_client.get_json(f"cache:{key}")
            if isinstance(kv_entry, dict) and 'fresh_until' in kv_entry and 'data' in kv_entry:
                now = time.time()
                fresh_until = kv_entry['fresh_until']
                stale_until = kv_entry.get('stale_until', fresh_until)
                data = kv_entry['data']
                if now < stale_until:
                    self._put_local(key, fresh_until, stale_until, data)
                if now < fresh_until:
                    return data, None
                if now < stale_until:
                    return None, data
        return None, None

    def _put_local(self, key, fresh_until, stale_until, data, max_size=None):
        cap = self.max_size if max_size is None else max_size
        with self._lock:
            if key in self.store:
                self.store.move_to_end(key)
            elif len(self.store) >= cap:
                self.store.popitem(last=False)
            self.store[key] = (fresh_until, stale_until, data)

    def set(self, key, data, ttl, stale_ttl=None, max_size=None):
        """Store item with fresh TTL and optional extended stale fallback window."""
        now = time.time()
        fresh_until = now + ttl
        stale_until = now + stale_ttl if stale_ttl is not None else fresh_until + (ttl * 2 if ttl > 0 else 0)
        self._put_local(key, fresh_until, stale_until, data, max_size=max_size)

        if self.kv_client and stale_until > now:
            self.kv_client.set_json(
                f"cache:{key}",
                {'fresh_until': fresh_until, 'stale_until': stale_until, 'data': data},
                ex_seconds=stale_until - now,
            )


class SlidingWindowRateLimiter:
    """Thread-safe per-IP rate limiter with optional shared KV store and Sybil protection."""

    def __init__(self, max_buckets=5000, max_requests=60, window=60, kv_client=None):
        self.max_buckets = max_buckets
        self.max_requests = max_requests
        self.window = window
        self.buckets = OrderedDict()
        self._lock = threading.Lock()
        self.kv_client = kv_client

    def allow(self, ip, max_buckets=None, max_requests=None, window=None):
        """Return True if the IP is within its quota."""
        cap_buckets = self.max_buckets if max_buckets is None else max_buckets
        cap_requests = self.max_requests if max_requests is None else max_requests
        win = self.window if window is None else window

        if self.kv_client:
            count = self.kv_client.incr_window(f"rl:{ip}", win)
            if count is not None:
                return count <= cap_requests

        now = time.time()
        cutoff = now - win
        with self._lock:
            stale_ips = []
            for oldest_ip, oldest_bucket in self.buckets.items():
                if not oldest_bucket or oldest_bucket[-1] < cutoff:
                    stale_ips.append(oldest_ip)
                else:
                    break
            for stale_ip in stale_ips:
                del self.buckets[stale_ip]

            bucket = self.buckets.get(ip)
            if bucket is not None:
                self.buckets.move_to_end(ip)
            else:
                if len(self.buckets) >= cap_buckets:
                    return False
                bucket = []
                self.buckets[ip] = bucket

            while bucket and bucket[0] < cutoff:
                bucket.pop(0)

            if len(bucket) >= cap_requests:
                return False

            bucket.append(now)
            return True


class CircuitBreaker:
    """Thread-safe circuit breaker with single-flight HALF_OPEN canary probing."""

    def __init__(self, failure_threshold=4, recovery_timeout=30.0):
        self.threshold = failure_threshold
        self.recovery = recovery_timeout
        self.failures = 0
        self.state = 'CLOSED'
        self.last_change = time.time()
        self._lock = threading.Lock()
        self._half_open_in_flight = False
        self._half_open_started = 0.0

    def allow_request(self):
        with self._lock:
            now = time.time()
            if self.state == 'OPEN':
                if now - self.last_change > self.recovery:
                    self.state = 'HALF_OPEN'
                    self._half_open_in_flight = True
                    self._half_open_started = now
                    return True
                return False
            if self.state == 'HALF_OPEN':
                if self._half_open_in_flight and (now - self._half_open_started < self.recovery):
                    return False
                self._half_open_in_flight = True
                self._half_open_started = now
                return True
            return True

    def record_success(self):
        with self._lock:
            self.failures = 0
            self.state = 'CLOSED'
            self._half_open_in_flight = False

    def record_failure(self):
        with self._lock:
            self.failures += 1
            self._half_open_in_flight = False
            if self.failures >= self.threshold or self.state == 'HALF_OPEN':
                self.state = 'OPEN'
                self.last_change = time.time()
