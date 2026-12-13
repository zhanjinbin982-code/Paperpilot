"""City-level current conditions for the optional reading companion."""

import json
from functools import lru_cache
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen


def _get(endpoint, **parameters):
    with urlopen(endpoint + '?' + urlencode(parameters), timeout=7) as response:
        return json.load(response)


@lru_cache(maxsize=16)
def _city(name):
    locations = _get('https://geocoding-api.open-meteo.com/v1/search', name=name, count=1, language='zh').get('results', [])
    if not locations:
        raise ValueError('找不到这座城市。可以试试拼音，或在城市名后加上省份。')
    place = locations[0]
    return place['name'], place['latitude'], place['longitude']


def current_weather(city):
    try:
        name, latitude, longitude = _city(city)
        result = _get('https://api.open-meteo.com/v1/forecast', latitude=latitude, longitude=longitude,
                      current='temperature_2m,weather_code')['current']
        conditions = {
            0: '晴', 1: '大致晴朗', 2: '局部多云', 3: '阴', 45: '有雾', 48: '有雾',
            51: '小毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '冻毛毛雨', 57: '冻毛毛雨',
            61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
            71: '小雪', 73: '中雪', 75: '大雪', 77: '有雪粒',
            80: '小阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪',
            95: '雷雨', 96: '雷雨伴冰雹', 99: '雷雨伴冰雹',
        }
        return {'city': name, 'celsius': round(float(result['temperature_2m'])),
                'condition': conditions.get(result['weather_code'], '')}
    except json.JSONDecodeError:
        raise RuntimeError('天气服务返回了无法读取的数据。') from None
    except (URLError, TimeoutError, KeyError, TypeError):
        raise RuntimeError('暂时连不上天气服务，稍后再试。') from None
