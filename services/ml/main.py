from fastapi import FastAPI

from config import config

app = FastAPI(title="Reels AI Editor — ML Sidecar")


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=config.port)
