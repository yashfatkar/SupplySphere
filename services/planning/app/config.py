import os


class Settings:
    database_url = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/supplysphere")
    db_schema = os.getenv("DB_SCHEMA", "supplysphere")
    service_key = os.getenv("SERVICE_KEY", "dev-service-key")


settings = Settings()
