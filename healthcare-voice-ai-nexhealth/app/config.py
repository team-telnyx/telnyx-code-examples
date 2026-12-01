from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    telnyx_api_key: str = ""
    telnyx_phone_number: str = ""
    telnyx_assistant_id: str = ""
    telnyx_texml_app_id: str = ""
    front_desk_phone: str = ""
    patient_phone: str = ""
    demo_tool_secret: str = ""
    demo_reset_secret: str = ""
    demo_db_path: str = ".data/demo.sqlite3"

    nexhealth_api_key: str = ""
    nexhealth_environment: str = "sandbox"
    nexhealth_subdomain: str = ""
    nexhealth_location_id: int | None = None
    nexhealth_provider_id: int | None = None
    nexhealth_appointment_type_id: int | None = None

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
