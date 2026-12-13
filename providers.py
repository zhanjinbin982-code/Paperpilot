"""Model connection profiles shared by the reading and translation workspaces."""

import base64
import http.client
import json
import os
import re
import urllib.error
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


@dataclass(frozen=True)
class Preset:
    label: str
    endpoint: str
    model: str
    key_env: str = ""
    hint: str = ""
    models: tuple[str, ...] = ()


PRESETS = {
    "ollama": Preset("Ollama · 自部署", "http://127.0.0.1:11434", "qwen3.5:4b", hint="填写 Ollama 服务根地址。模型需要提前下载到该服务。"),
    "deepseek": Preset("DeepSeek API", "https://api.deepseek.com", "deepseek-flash", "DEEPSEEK_API_KEY", "可填写 DeepSeek 官方接口支持的模型名称。", ("deepseek-v4-pro",)),
    "qwen": Preset("Qwen API · 千问AI平台", "https://maas.qianwenaiapi.com/compatible-mode/v1", "qwen3.7-plus", "DASHSCOPE_API_KEY", "默认使用千问AI平台的按量付费入口，请填写此入口签发的 API Key。", ("qwen4-max", "qwen3.8-max", "qwen3.8-max-0902", "qwen3.8-flash")),
    "bailian": Preset("Qwen API · 阿里云百炼", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.8-max", "BAILIAN_API_KEY", "优先填写百炼控制台的 OpenAI 兼容工作空间地址和同地域 API Key。", ("qwen4-max", "qwen3.8-max-0902", "qwen3.8-flash", "qwen3.7-plus", "qwen3.6-plus")),
    "compatible": Preset("自定义 · OpenAI 兼容", "", "", "PAPERAGENT_COMPATIBLE_API_KEY", "填写兼容 Chat Completions 的基础地址，例如 http://127.0.0.1:8000/v1。"),
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


DIRECT_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
CLOUD_HTTP = urllib.request.build_opener(NoRedirect())


@dataclass(frozen=True)
class Connection:
    provider: str
    endpoint: str
    model: str
    key: str = field(default="", repr=False)

    @property
    def label(self):
        return PRESETS[self.provider].label

    @property
    def host(self):
        return urlsplit(self.endpoint).hostname

    @property
    def loopback(self):
        return self.host in {"127.0.0.1", "localhost", "::1"}

    @property
    def extra_body(self):
        if self.provider == "deepseek":
            return {"thinking": {"type": "disabled"}}
        if self.provider in {"qwen", "bailian"}:
            return {"enable_thinking": False}
        return {}

    @property
    def bearer_token(self):
        return self.key or ("paperagent-local" if self.provider == "compatible" and self.loopback else "")

    def public(self):
        return {"provider": self.provider, "endpoint": self.endpoint, "model": self.model}


def connection(provider, endpoint, model, key="", *, resolve_env=True, require_key=True):
    if provider not in PRESETS:
        raise ValueError("请选择模型服务。")
    endpoint = endpoint.strip().rstrip("/")
    if provider != "ollama":
        endpoint = endpoint.removesuffix("/chat/completions").rstrip("/")
    parsed = urlsplit(endpoint)
    try:
        port = parsed.port
    except ValueError:
        raise ValueError("服务地址的端口无效。") from None
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname or port == 0
            or parsed.username is not None or parsed.password is not None
            or parsed.query or parsed.fragment or any(c.isspace() for c in endpoint)):
        raise ValueError("请输入有效的服务基础地址，密钥单独填写。")
    model = model.strip()
    if not model or any(c.isspace() for c in model):
        raise ValueError("请输入完整的模型名称。")
    if provider == "ollama":
        if parsed.path not in {"", "/"}:
            raise ValueError("Ollama 地址请填写服务根地址，例如 http://127.0.0.1:11434。")
        return Connection(provider, endpoint, model)
    preset = PRESETS[provider]
    key = key.strip()
    if not key and resolve_env:
        key = os.environ.get(preset.key_env, "").strip()
    if key and (not key.isascii() or any(ord(c) < 33 or ord(c) == 127 for c in key)):
        raise ValueError("API Key 含有空格或无效字符。")
    result = Connection(provider, endpoint, model, key)
    if parsed.scheme != "https" and not result.loopback:
        raise ValueError("API 地址需要使用 HTTPS。本机回环服务可以使用 HTTP。")
    if require_key and not key and not (provider == "compatible" and result.loopback):
        raise ValueError(f"请输入 API Key，或在启动前设置 {preset.key_env}。")
    return result


def load_profiles(path, *, default_provider='ollama'):
    profiles = {name: {"endpoint": preset.endpoint, "model": preset.model} for name, preset in PRESETS.items()}
    selected = default_provider
    if not path.exists():
        return selected, profiles
    data = json.loads(path.read_text(encoding="utf-8"))
    for name, values in profiles.items():
        saved = data.get("profiles", {}).get(name, {})
        for field_name in values:
            if isinstance(saved.get(field_name), str):
                values[field_name] = saved[field_name]
    if data.get("selected") in profiles:
        selected = data["selected"]
    return selected, profiles


def save_profiles(path: Path, selected, profiles):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps({"selected": selected, "profiles": profiles}, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(path)


def request_json(profile, path, payload=None, timeout=20):
    with _request(profile, path, payload, timeout) as response:
        return json.load(response)


@contextmanager
def _request(profile, path, payload, timeout, *, stream=False):
    accepted = "application/x-ndjson" if profile.provider == "ollama" else "text/event-stream"
    headers = {"Accept": f"{accepted}, application/json" if stream else "application/json"}
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if profile.bearer_token:
        headers["Authorization"] = "Bearer " + profile.bearer_token
    req = urllib.request.Request(profile.endpoint + path, data=data, headers=headers)
    opener = DIRECT_HTTP if profile.provider == "ollama" or profile.loopback else CLOUD_HTTP
    try:
        with opener.open(req, timeout=timeout) as response:
            yield response
    except urllib.error.HTTPError as exc:
        if profile.provider == "bailian" and exc.code in {403, 429}:
            try:
                body = json.loads(exc.read(16384))
                code = (body.get("error") or body).get("code")
            except (ValueError, OSError, AttributeError, TypeError):
                code = None
            if code == "AllocationQuota.FreeTierOnly":
                raise RuntimeError("百炼免费额度不可用（HTTP 403）。请在百炼控制台查看该模型的免费额度和「用完即停」设置。") from None
            if code == "insufficient_quota" and exc.code == 403:
                raise RuntimeError("百炼拒绝此次调用，当前模型额度不足（HTTP 403）。请查看当前业务空间的额度和计费状态。") from None
        details = {
            400: "请检查模型名称和服务支持的请求参数。",
            401: "请检查 API Key 是否与基础地址及计费方式匹配。",
            402: "请检查账户余额或可用额度。",
            403: "请检查地域以及账户的模型调用权限。",
            404: "请检查服务地址和模型名称。",
            429: "已达到调用频率或用量限制。",
        }
        hint = "接口返回重定向，请填写最终服务地址。" if 300 <= exc.code < 400 else details.get(exc.code, "请检查服务状态。")
        raise RuntimeError(f"{profile.label} 返回 HTTP {exc.code}。{hint}") from None
    except (TimeoutError, urllib.error.URLError) as exc:
        if isinstance(getattr(exc, "reason", exc), TimeoutError):
            raise RuntimeError(f"连接 {profile.label} 超时，请检查服务状态后重试。") from None
        raise RuntimeError(f"无法连接 {profile.label}，请检查服务地址、网络和证书。") from None
    except (http.client.HTTPException, ConnectionError):
        raise RuntimeError(f"与 {profile.label} 的连接已中断，请重试。") from None
    except (ValueError, UnicodeError):
        raise RuntimeError("服务返回的内容不是有效的 JSON。") from None


def ollama_models(profile):
    try:
        items = request_json(profile, "/api/tags")["models"]
        return sorted({item.get("name") or item["model"] for item in items})
    except (KeyError, TypeError, AttributeError):
        raise RuntimeError("Ollama 返回的模型列表无效。") from None


def available_models(profile):
    if profile.provider == 'ollama':
        return ollama_models(profile)
    try:
        items = request_json(profile, '/models', timeout=10)['data']
        if not isinstance(items, list):
            raise TypeError
        return sorted({item['id'] for item in items if isinstance(item, dict) and isinstance(item.get('id'), str) and item['id'].strip()})
    except (KeyError, TypeError):
        raise RuntimeError('此服务没有返回可用的模型目录。可继续选择推荐模型或手动填写。') from None


def reasoning_options(profile, *, discover_ollama=False):
    """Map the user-facing effort levels to values accepted by this model."""
    model = profile.model.lower()
    if profile.provider == 'deepseek' and model in {'deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4-flash-vision-exp'}:
        return {'off': {'thinking': {'type': 'disabled'}}, **{
            level: {'thinking': {'type': 'enabled'}, 'reasoning_effort': effort}
            for level, effort in zip(('low', 'medium', 'high'), ('low', 'high', 'max'))}}
    if profile.provider in {'bailian', 'qwen'}:
        levels = {'off': {'enable_thinking': False}}
        if model in {'qwen4-max', 'qwen4-max-preview', 'qwen3.8-max', 'qwen3.8-max-0902',
                     'qwen3.8-flash', 'qwen3.8-27b', 'qwen3.8-omni-flash', 'qwen3.8-2.4t-a95b'}:
            if model == 'qwen3.8-2.4t-a95b':
                levels.clear()
            return {**levels, **{level: {'enable_thinking': True, 'reasoning_effort': effort}
                              for level, effort in zip(('low', 'medium', 'high'), ('low', 'high' if model.startswith('qwen4') else 'medium', 'xhigh'))}}
        if re.fullmatch(r'qwen3\.[567]-(?:plus|flash)(?:-\d{4}-\d{2}-\d{2})?', model) or model == 'qwen3.7-max':
            return {**levels, **{level: {'enable_thinking': True, 'thinking_budget': size}
                              for level, size in zip(('low', 'medium', 'high'), (512, 2048, 8192))}}
    if profile.provider == 'ollama' and discover_ollama:
        result = request_json(profile, '/api/show', {'model': profile.model}, timeout=8)
        thinking = result.get('thinking') or {}
        values = thinking.get('values')
        if isinstance(values, list):
            names = {'low': 'low', 'medium': 'medium', 'high': 'high'}
            result = {level: {'think': name} for level, name in names.items() if name in values}
            if False in values:
                result = {'off': {'think': False}, **result}
            if True in values and not result.keys() & names.keys():
                result['medium'] = {'think': True}
            return result if result.keys() - {'off'} else {}
        if 'thinking' in result.get('capabilities', []):
            return {'off': {'think': False}, 'medium': {'think': True}}
    return {}


def check_ollama_model(profile):
    names = ollama_models(profile)
    tag = profile.model.rsplit("/", 1)[-1]
    if profile.model not in names and (":" in tag or profile.model + ":latest" not in names):
        raise RuntimeError(f"Ollama 上找不到模型 {profile.model}，请先下载模型或修改模型名称。")


def chat(profile, messages, *, max_tokens=2048, timeout=180, page_image=None, reasoning=None,
         on_delta=None, cancelled=None, on_usage=None):
    if page_image:
        encoded = base64.b64encode(page_image).decode('ascii')
        last = dict(messages[-1])
        if profile.provider == "ollama":
            last["images"] = [encoded]
        else:
            last["content"] = [
                {"type": "text", "text": last["content"]},
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{encoded}"}},
            ]
        messages = [*messages[:-1], last]
    payload = {"model": profile.model, "messages": messages, "stream": on_delta is not None}
    try:
        if profile.provider == "ollama":
            path = "/api/chat"
            payload.update(options={"num_ctx": 8192, "num_predict": max_tokens, "temperature": 0.1})
            payload.update({'think': False} if reasoning is None else reasoning)
        else:
            path = "/chat/completions"
            payload.update(max_tokens=max_tokens, **(profile.extra_body if reasoning is None else reasoning))
        if on_delta is not None:
            if on_usage and profile.provider in {'bailian','qwen','deepseek'}:
                payload['stream_options'] = {'include_usage': True}
            content, reason = _stream_chat(profile, path, payload, timeout, on_delta, cancelled, on_usage)
        else:
            result = request_json(profile, path, payload, timeout)
            if profile.provider == "ollama":
                content, reason = result["message"]["content"], result.get("done_reason")
            else:
                choice = result["choices"][0]
                content, reason = choice["message"]["content"], choice.get("finish_reason")
    except (KeyError, IndexError, TypeError, AttributeError):
        raise RuntimeError("服务响应缺少可用的模型回复。") from None
    if not isinstance(content, str) or not content.strip():
        detail = "输出已达到长度上限。" if reason == "length" else "请检查模型是否支持普通文本对话。"
        raise RuntimeError("模型没有返回正文。" + detail)
    return content.strip(), reason


def _sse_frames(response):
    lines = []
    for line in response:
        line = line.rstrip(b'\r\n')
        if line.startswith(b'data:'):
            lines.append(line[5:].removeprefix(b' '))
        elif not line and lines:
            yield b'\n'.join(lines)
            lines.clear()
        else:
            # Also let callers check for cancellation on comment/keepalive frames.
            yield None
    if lines:
        yield b'\n'.join(lines)


def _stream_chat(profile, path, payload, timeout, on_delta, cancelled, on_usage=None):
    local = profile.provider == "ollama"
    content = []
    finish = None
    complete = False
    if cancelled and cancelled():
        raise InterruptedError
    with _request(profile, path, payload, timeout, stream=True) as response:
        buffered = response.headers.get_content_type() == "application/json" and not local
        frames = (response.read(),) if buffered else (response if local else _sse_frames(response))
        for frame in frames:
            if cancelled and cancelled():
                raise InterruptedError
            if not frame or not frame.strip():
                continue
            if not local and frame.strip() == b'[DONE]':
                complete = True
                break
            packet = json.loads(frame)
            usage = packet.get('usage') or {}
            if on_usage and (usage or local and packet.get('done')):
                on_usage(usage.get('prompt_tokens',packet.get('prompt_eval_count',0)),
                         usage.get('completion_tokens',packet.get('eval_count',0)))
            if packet.get("error"):
                raise RuntimeError(f"{profile.label} 中断了本次生成。可检查模型设置和可用额度后重试。")
            if local:
                delta = packet.get("message") or {}
                thinking = delta.get("thinking")
                complete = packet.get("done") is True
                finish = packet.get("done_reason")
            else:
                choices = packet.get("choices") or []
                if not choices:
                    continue
                choice = choices[0]
                delta = choice.get("delta") or choice.get("message") or {}
                thinking = delta.get("reasoning_content") or delta.get("reasoning")
                finish = choice.get("finish_reason") or finish
                complete = buffered or finish is not None
            answer = delta.get("content")
            if isinstance(thinking, str) and thinking:
                on_delta('reasoning', thinking)
            if isinstance(answer, str) and answer:
                content.append(answer)
                on_delta('text', answer)
            if complete and (local or buffered or 'stream_options' not in payload):
                break
    if not complete:
        raise RuntimeError(f"{profile.label} 的回复提前中断。")
    return ''.join(content), finish
