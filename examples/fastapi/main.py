"""Tiny FastAPI sample for proving Vantage is language-agnostic.

Deliberately includes the awkward bits real APIs have:
- generated timestamps (volatile fields Vantage masks)
- an Authorization header on one route (recording-safety / redaction demo)
- stateful CRUD, so replay order actually matters
"""
from datetime import datetime, timezone
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

app = FastAPI(title="Vantage FastAPI sample")

tasks: dict[str, dict] = {}


class TaskIn(BaseModel):
    title: str
    done: bool = False


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/tasks", status_code=201)
def create_task(body: TaskIn):
    # Deterministic id on a fresh app, so a recorded PATCH /tasks/task-1
    # replays against the same path. A random UUID would 404 on replay.
    task = {
        "id": f"task-{len(tasks) + 1}",
        "title": body.title,
        "done": body.done,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    tasks[task["id"]] = task
    return task


@app.get("/tasks")
def list_tasks():
    return {"tasks": list(tasks.values()), "count": len(tasks)}


@app.patch("/tasks/{task_id}")
def complete_task(task_id: str, authorization: str | None = Header(default=None)):
    if not authorization:
        raise HTTPException(status_code=401, detail="missing authorization")
    task = tasks.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    task["done"] = True
    return task
