"""Synchronous client for a local ISD Studio runtime."""

import hmac
import http.client
import json
import time
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlsplit

from isd_studio import service_secret
from isd_studio.core.provider import JsonValue

DEFAULT_URL = "http://127.0.0.1:8765"


class StudioError(RuntimeError):
    """The local service could not complete the requested operation."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


class StudioClient:
    def __init__(self, url: str = DEFAULT_URL, *, timeout: float = 30) -> None:
        location = urlsplit(url)
        if (
            location.scheme != "http"
            or location.hostname not in {"127.0.0.1", "localhost"}
            or location.username is not None
            or location.password is not None
            or location.path not in {"", "/"}
            or location.query
            or location.fragment
        ):
            raise ValueError("Use a loopback URL such as http://127.0.0.1:8765.")
        if location.port == 0 or timeout <= 0:
            raise ValueError(
                "Choose a listening port and a positive connection timeout."
            )
        self.port = location.port or 80
        self.timeout = timeout
        self._authorization: str | None = None

    def _send(
        self, method: str, path: str, data: bytes | None, headers: dict[str, str]
    ) -> tuple[int, str, bytes]:
        # A direct loopback connection uses neither HTTP proxies nor redirects.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)
        try:
            conn.request(method, path, body=data, headers=headers)
            response = conn.getresponse()
            return response.status, response.reason, response.read()
        except (OSError, http.client.HTTPException) as exc:
            raise StudioError(
                f"Cannot reach Studio at 127.0.0.1:{self.port}: {exc}"
            ) from exc
        finally:
            conn.close()

    def authorization(self) -> str:
        """The Authorization header value for this service, for tools that build
        their own requests. It is a password for the running service: do not log it.

        The secret comes from the record that the service wrote for its own user.
        Before it is used, the program listening on the port must prove that it
        knows the same secret, so a record left behind by a service that stopped is
        never sent to another program that has taken the port since.
        """
        if self._authorization is None:
            try:
                secret = service_secret.read_secret(self.port)
            except service_secret.RecordError as exc:
                raise StudioError(str(exc)) from exc
            challenge = service_secret.new_challenge()
            status, _, raw = self._send(
                "GET", "/health", None, {service_secret.CHALLENGE_HEADER: challenge}
            )
            try:
                answer = json.loads(raw)["proof"] if status == 200 else None
            except (ValueError, KeyError, TypeError):
                answer = None
            if not isinstance(answer, str) or not hmac.compare_digest(
                answer, service_secret.proof(secret, challenge)
            ):
                raise StudioError(
                    f"The program at 127.0.0.1:{self.port} is not the ISD Studio "
                    "service recorded for that port, so nothing was sent to it. The "
                    "record may be left over from a service that stopped: start "
                    "Studio again."
                )
            self._authorization = f"Bearer {secret}"
        return self._authorization

    def _request(self, method: str, path: str, payload: object | None = None) -> bytes:
        data = (
            None if payload is None else json.dumps(payload, allow_nan=False).encode()
        )
        headers = {} if data is None else {"Content-Type": "application/json"}
        for attempt in (1, 2):
            headers["Authorization"] = self.authorization()
            status, reason, raw = self._send(method, path, data, headers)
            if status == 401 and attempt == 1:
                # The service may have been restarted on this port with a new secret.
                self._authorization = None
                continue
            break
        if not 200 <= status < 300:
            try:
                detail = json.loads(raw)["detail"]
            except (ValueError, KeyError, TypeError):
                detail = reason
            raise StudioError(f"HTTP {status}: {detail}", status)
        return raw

    def _object(
        self, method: str, path: str, payload: object | None = None
    ) -> dict[str, Any]:
        return cast(dict[str, Any], json.loads(self._request(method, path, payload)))

    def operations(self) -> list[str]:
        return cast(list[str], self._object("GET", "/operations")["operations"])

    def models(self) -> dict[str, Any]:
        return self._object("GET", "/models")

    def atlas(self) -> dict[str, Any]:
        return self._object("GET", "/atlas")

    def create_project(self, name: str) -> dict[str, Any]:
        return self._object("POST", "/workspace/projects", {"name": name})

    def project(self, project_id: int) -> dict[str, Any]:
        return self._object("GET", f"/workspace/projects/{project_id}")

    def import_dataset(
        self,
        project_id: int,
        path: str | Path,
        *,
        id_column: str = "id",
        sequence_column: str = "sequence",
        target_column: str | None = None,
        group_column: str | None = None,
        split_column: str | None = None,
    ) -> dict[str, Any]:
        source = Path(path)
        return self._object(
            "POST",
            f"/workspace/projects/{project_id}/datasets",
            {
                "filename": source.name,
                "text": source.read_text(encoding="utf-8-sig"),
                "id_column": id_column,
                "sequence_column": sequence_column,
                "target_column": target_column,
                "group_column": group_column,
                "split_column": split_column,
            },
        )

    def records(
        self,
        project_id: int,
        dataset_id: int,
        *,
        offset: int = 0,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        if offset < 0 or (limit is not None and limit < 0):
            raise ValueError("Record offset and limit must be nonnegative.")
        rows: list[dict[str, Any]] = []
        while limit is None or len(rows) < limit:
            count = 1000 if limit is None else min(1000, limit - len(rows))
            route = f"/workspace/projects/{project_id}/datasets/{dataset_id}/records?offset={offset + len(rows)}&limit={count}"
            batch = json.loads(self._request("GET", route))
            rows.extend(batch)
            if len(batch) < count:
                break
        return rows

    def submit(
        self,
        operation: str,
        parameters: dict[str, Any],
        *,
        project_id: int | None = None,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self._object(
            "POST",
            "/jobs",
            {
                "operation": operation,
                "parameters": parameters,
                "project_id": project_id,
                "device": device,
            },
        )

    def predict(
        self,
        parameters: dict[str, Any],
        *,
        project_id: int | None = None,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self.submit(
            "models.predict", parameters, project_id=project_id, device=device
        )

    def interpret(
        self,
        parameters: dict[str, Any],
        *,
        project_id: int | None = None,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self.submit(
            "atlas.inspect", parameters, project_id=project_id, device=device
        )

    def train(
        self, parameters: dict[str, Any], *, project_id: int, device: str = "auto"
    ) -> dict[str, Any]:
        return self.submit(
            "models.train_probe", parameters, project_id=project_id, device=device
        )

    def job(self, job_id: int) -> dict[str, Any]:
        return self._object("GET", f"/jobs/{job_id}")

    def jobs(self, project_id: int | None = None) -> list[dict[str, Any]]:
        path = "/jobs" if project_id is None else f"/jobs?project_id={project_id}"
        return cast(list[dict[str, Any]], json.loads(self._request("GET", path)))

    def cancel(self, job_id: int) -> dict[str, Any]:
        return self._object("POST", f"/jobs/{job_id}/cancel")

    def wait(
        self, job_id: int, *, timeout: float = 600, poll_interval: float = 0.25
    ) -> dict[str, Any]:
        if timeout < 0 or poll_interval <= 0:
            raise ValueError("Timeout must be nonnegative and poll interval positive.")
        deadline = time.monotonic() + timeout
        while True:
            job = self.job(job_id)
            if job["status"] in {"succeeded", "failed", "cancelled"}:
                return job
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(
                    f"Job {job_id} is still {job['status']}. Use its ID to resume polling."
                )
            time.sleep(min(poll_interval, remaining))

    def result(self, job_id: int) -> JsonValue:
        job = self.job(job_id)
        if job["status"] != "succeeded":
            raise StudioError(
                f"Job {job_id} is {job['status']}: {job.get('error') or job.get('message') or 'no result yet'}"
            )
        return cast(JsonValue, job["result"])

    def export(self, job_id: int, destination: str | Path) -> Path:
        path = Path(destination)
        text = json.dumps(
            self.result(job_id), indent=2, ensure_ascii=False, allow_nan=False
        )
        path.write_text(text + "\n", encoding="utf-8")
        return path

    def probe(self, project_id: int, artifact_id: int) -> dict[str, Any]:
        return self._object("GET", f"/bench/projects/{project_id}/probes/{artifact_id}")

    def apply_probe(
        self,
        project_id: int,
        artifact_id: int,
        records: list[dict[str, Any]],
        *,
        device: str = "auto",
    ) -> dict[str, Any]:
        return self.submit(
            "models.apply_probe",
            {
                "artifact_id": artifact_id,
                "records": [
                    {"id": r["id"], "sequence": r["sequence"]} for r in records
                ],
            },
            project_id=project_id,
            device=device,
        )

    def download_report(
        self, project_id: int, artifact_id: int, destination: str | Path
    ) -> Path:
        path = Path(destination)
        raw = self._request(
            "GET", f"/bench/projects/{project_id}/reports/{artifact_id}"
        )
        path.write_bytes(raw)
        return path
