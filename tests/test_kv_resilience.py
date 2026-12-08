import json
import time
from unittest.mock import MagicMock

from zephyr.resilience import LRUCache, SlidingWindowRateLimiter, UpstashKVClient


def test_lru_cache_uses_kv_l2_on_local_miss():
    now = time.time()
    kv = MagicMock()
    kv.get_json.return_value = {
        'fresh_until': now + 120,
        'stale_until': now + 300,
        'data': {'temp': 22},
    }

    cache = LRUCache(max_size=10, kv_client=kv)
    assert cache.get('weather:paris') == {'temp': 22}
    kv.get_json.assert_called_once_with('cache:weather:paris')

    # Second read hits L1 in-memory cache without another KV call
    assert cache.get('weather:paris') == {'temp': 22}
    assert kv.get_json.call_count == 1


def test_lru_cache_get_fresh_or_stale_returns_stale_from_kv():
    now = time.time()
    kv = MagicMock()
    kv.get_json.return_value = {
        'fresh_until': now - 10,
        'stale_until': now + 300,
        'data': {'temp': 19},
    }

    cache = LRUCache(max_size=10, kv_client=kv)
    fresh, stale = cache.get_fresh_or_stale('weather:berlin')
    assert fresh is None
    assert stale == {'temp': 19}


def test_lru_cache_set_writes_to_kv():
    kv = MagicMock()
    cache = LRUCache(max_size=10, kv_client=kv)
    cache.set('k1', {'ok': True}, ttl=60, stale_ttl=180)
    assert kv.set_json.call_count == 1
    args, kwargs = kv.set_json.call_args
    assert args[0] == 'cache:k1'
    assert args[1]['data'] == {'ok': True}
    assert 170 <= kwargs['ex_seconds'] <= 181


def test_rate_limiter_uses_kv_and_falls_back_on_none():
    kv = MagicMock()
    kv.incr_window.side_effect = [1, 2, 3, None]
    limiter = SlidingWindowRateLimiter(max_buckets=10, max_requests=2, window=60, kv_client=kv)

    assert limiter.allow('1.2.3.4') is True
    assert limiter.allow('1.2.3.4') is True
    assert limiter.allow('1.2.3.4') is False
    # KV error (None) falls back to local sliding window
    assert limiter.allow('1.2.3.4') is True


def test_upstash_kv_client_http_roundtrip():
    client = UpstashKVClient('https://kv.example.com', 'secret-token')
    client._session = MagicMock()

    post_resp = MagicMock(ok=True)
    post_resp.json.return_value = [{'result': 4}]
    client._session.post.return_value = post_resp
    assert client.incr_window('rl:1.2.3.4', 60) == 4

    get_resp = MagicMock(ok=True)
    get_resp.json.return_value = {'result': json.dumps({'a': 1})}
    client._session.get.return_value = get_resp
    assert client.get_json('cache:test') == {'a': 1}
