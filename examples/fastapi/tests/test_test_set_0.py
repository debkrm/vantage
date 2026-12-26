"""Vantage API Tests — run against a live server (sequential)"""
import os

import httpx

class _AnyType:
    def __init__(self, t):
        self.t = t
    def __eq__(self, other):
        return isinstance(other, self.t)

ANY_STR = _AnyType(str)
ANY_NUM = _AnyType((int, float))
ANY_BOOL = _AnyType(bool)
ANY_LIST = _AnyType(list)
ANY_DICT = _AnyType(dict)

BASE_URL = os.environ.get("BASE_URL", "http://127.0.0.1:8000")
# VANTAGE_AUTH_TOKEN must be set (e.g. "Bearer demo-secret-token" for this sample);
# no fallback on purpose, so a real token is never hard-coded in tests.

def test_get_health_1():
    """GET /health — recorded by Vantage"""
    response = httpx.get(
        f"{BASE_URL}/health",
        headers={
    "accept": "*/*"
},
    )

    assert response.status_code == 200
    assert response.json() == {
    "status": "ok"
}

def test_post_tasks_1():
    """POST /tasks — recorded by Vantage"""
    response = httpx.post(
        f"{BASE_URL}/tasks",
        headers={
    "accept": "*/*",
    "content-type": "application/json"
},
        json={
    "title": "record this flow"
},
    )

    assert response.status_code == 201
    assert response.json() == {
    "id": "task-1",
    "title": "record this flow",
    "done": False,
    "created_at": ANY_STR
}

def test_get_tasks_1():
    """GET /tasks — recorded by Vantage"""
    response = httpx.get(
        f"{BASE_URL}/tasks",
        headers={
    "accept": "*/*"
},
    )

    assert response.status_code == 200
    assert response.json() == {
    "tasks": [
        {
            "id": "task-1",
            "title": "record this flow",
            "done": False,
            "created_at": ANY_STR
        }
    ],
    "count": 1
}

def test_patch_tasks_task_1_1():
    """PATCH /tasks/task-1 — recorded by Vantage"""
    response = httpx.patch(
        f"{BASE_URL}/tasks/task-1",
        headers={
    "accept": "*/*",
    "authorization": os.environ["VANTAGE_AUTH_TOKEN"]
},
    )

    assert response.status_code == 200
    assert response.json() == {
    "id": "task-1",
    "title": "record this flow",
    "done": True,
    "created_at": ANY_STR
}

def test_get_tasks_2():
    """GET /tasks — recorded by Vantage"""
    response = httpx.get(
        f"{BASE_URL}/tasks",
        headers={
    "accept": "*/*"
},
    )

    assert response.status_code == 200
    assert response.json() == {
    "tasks": [
        {
            "id": "task-1",
            "title": "record this flow",
            "done": True,
            "created_at": ANY_STR
        }
    ],
    "count": 1
}

