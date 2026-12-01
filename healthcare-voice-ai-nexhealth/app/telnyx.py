from typing import Any

import requests


class TelnyxError(RuntimeError):
    pass


class TelnyxClient:
    def __init__(self, api_key: str) -> None:
        self.api_key = api_key
        self.base_url = "https://api.telnyx.com/v2"

    def _request(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        headers = kwargs.pop("headers", {})
        headers.update(
            {
                "Authorization": f"Bearer {self.api_key}",
                "Accept": "application/json",
                "Content-Type": "application/json",
            }
        )
        response = requests.request(
            method,
            f"{self.base_url}{path}",
            headers=headers,
            timeout=20,
            **kwargs,
        )
        if not response.ok:
            raise TelnyxError(f"{method} {path} failed with http {response.status_code}")
        return response.json()

    def send_sms(self, *, from_number: str, to_number: str, text: str) -> dict[str, Any]:
        return self._request(
            "POST",
            "/messages",
            json={"from": from_number, "to": to_number, "text": text},
        )
