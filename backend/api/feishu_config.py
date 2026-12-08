from dataclasses import dataclass, field
from urllib.parse import urlsplit


CALLBACK_PATH = "/api/auth/feishu/callback"


@dataclass(frozen=True)
class FeishuConfig:
    app_id: str
    app_secret: str = field(repr=False)
    tenant_key: str
    redirect_uri: str
    origin: str
    secure: bool


def feishu_config(settings) -> FeishuConfig | None:
    app_id = getattr(settings, "feishu_app_id", "")
    secret = getattr(settings, "feishu_app_secret", "")
    tenant = getattr(settings, "feishu_tenant_key", "")
    uri = getattr(settings, "feishu_redirect_uri", "")
    if not all((app_id, secret, tenant, uri)):
        return None
    try:
        url = urlsplit(uri)
        valid_scheme = url.scheme == "https" or (
            url.scheme == "http" and url.hostname in {"127.0.0.1", "localhost", "::1"}
        )
        port = url.port
    except ValueError:
        return None
    if not valid_scheme or not url.hostname or url.username is not None or url.password is not None:
        return None
    if url.path != CALLBACK_PATH or url.query or url.fragment:
        return None
    host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
    default_port = 443 if url.scheme == "https" else 80
    origin = f"{url.scheme}://{host}" + (f":{port}" if port is not None and port != default_port else "")
    return FeishuConfig(app_id, secret, tenant, uri, origin, url.scheme == "https")
