from datetime import date
from typing import Any

import requests


class NexHealthError(RuntimeError):
    pass


class NexHealthClient:
    def __init__(self, api_key: str, api_version: str = "v3.0.0") -> None:
        self.api_key = api_key
        self.api_version = api_version
        self.base_url = "https://nexhealth.info"
        self._token: str | None = None

    def authenticate(self) -> str:
        response = requests.post(
            f"{self.base_url}/authenticates",
            headers={
                "Authorization": self.api_key,
                "Nex-Api-Version": self.api_version,
            },
            timeout=15,
        )
        if not response.ok:
            raise NexHealthError(f"authentication failed with http {response.status_code}")
        body = response.json()
        token = body.get("data", {}).get("token") or body.get("token")
        if not token:
            raise NexHealthError("authentication response did not include a token")
        self._token = token
        return token

    def _request(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        if not self._token:
            self.authenticate()
        headers = kwargs.pop("headers", {})
        headers.update(
            {
                "Authorization": f"Bearer {self._token}",
                "Nex-Api-Version": self.api_version,
                "Accept": "application/json",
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
            try:
                body = response.json()
                detail = body.get("description") or body.get("error") or body.get("message")
            except ValueError:
                detail = response.text[:300]
            suffix = f": {detail}" if detail else ""
            raise NexHealthError(f"{method} {path} failed with http {response.status_code}{suffix}")
        return response.json()

    def available_slots(
        self,
        *,
        subdomain: str,
        location_id: int,
        provider_id: int | None,
        appointment_type_id: int | None,
        start_date: date,
        days: int = 7,
        slot_length: int = 30,
    ) -> dict[str, Any]:
        params: list[tuple[str, Any]] = [
            ("subdomain", subdomain),
            ("start_date", start_date.isoformat()),
            ("days", days),
            ("lids[]", location_id),
            ("slot_length", slot_length),
        ]
        if provider_id:
            params.append(("pids[]", provider_id))
        if appointment_type_id:
            params.append(("appointment_type_id", appointment_type_id))
        return self._request("GET", "/available_slots", params=params)

    def patients(
        self,
        *,
        subdomain: str,
        location_id: int,
        name: str | None = None,
        phone_number: str | None = None,
        date_of_birth: str | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {
            "subdomain": subdomain,
            "location_id": location_id,
            "per_page": 25,
        }
        if name:
            params["name"] = name
        if phone_number:
            params["phone_number"] = phone_number
        if date_of_birth:
            params["date_of_birth"] = date_of_birth
        return self._request("GET", "/patients", params=params)

    def create_patient(
        self,
        *,
        subdomain: str,
        location_id: int,
        provider_id: int,
        first_name: str,
        last_name: str,
        email: str,
        phone_number: str,
        date_of_birth: str,
        gender: str | None = None,
    ) -> dict[str, Any]:
        bio: dict[str, Any] = {
            "date_of_birth": date_of_birth,
            "phone_number": phone_number,
        }
        if gender:
            bio["gender"] = gender
        return self._request(
            "POST",
            "/patients",
            params={"subdomain": subdomain, "location_id": location_id},
            json={
                "provider": {"provider_id": provider_id},
                "patient": {
                    "first_name": first_name,
                    "last_name": last_name,
                    "email": email,
                    "bio": bio,
                },
                "return_existing_if_match": True,
            },
        )

    def providers(self, *, subdomain: str, location_id: int) -> dict[str, Any]:
        return self._request(
            "GET",
            "/providers",
            params={"subdomain": subdomain, "location_id": location_id},
        )

    def appointment_types(self, *, subdomain: str, location_id: int) -> dict[str, Any]:
        return self._request(
            "GET",
            "/appointment_types",
            params={"subdomain": subdomain, "location_id": location_id},
        )

    def create_appointment(
        self,
        *,
        subdomain: str,
        location_id: int,
        appointment: dict[str, Any],
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            "/appointments",
            params={"subdomain": subdomain, "location_id": location_id},
            json={"appointments_per_timeslot": 1, "appt": appointment},
        )
