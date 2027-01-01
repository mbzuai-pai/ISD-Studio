"""Synchronous client for a local ISD Studio runtime."""

import hmac
import http.client
import json
import socket
import threading
import time
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlencode, urlsplit

from isd_studio import service_secret
from isd_studio.core.provider import JsonValue

DEFAULT_URL = "http://127.0.0.1:8765"
_HEALTH_LIMIT = 4096  # bytes of a /health answer a client reads
_PROOF_DEADLINE = 10.0  # seconds for the whole proof exchange, however it arrives


def _proves(raw: bytes, expected: str) -> bool:
    try:
        answer = json.loads(raw)["proof"]
    except (ValueError, KeyError, TypeError):
        return False
    if not isinstance(answer, str) or not answer.isascii():
        return False
    return hmac.compare_digest(answer, expected)


class StudioError(RuntimeError):
    """The local service could not complete the requested operation."""

    def __init__(
        self, message: str, status: int | None = None, *, sent: bool = False
    ) -> None:
        super().__init__(message)
        self.status = status
        self.sent = sent
        """Whether a request had gone out when it failed, so that it may have been
        taken."""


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
        self.host = location.hostname
        self.timeout = timeout

    def _unreachable(self, exc: Exception) -> StudioError:
        return StudioError(f"Cannot reach Studio at 127.0.0.1:{self.port}: {exc}")

    def _credential(self) -> tuple[str, dict[str, str], Callable[[str], str]]:
        """What authorizes a request, what is sent beside a challenge, and the proof
        that a challenge has to be answered with."""
        try:
            secret = service_secret.read_secret(self.port)
        except service_secret.RecordError as exc:
            raise StudioError(str(exc)) from exc
        return secret, {}, partial(service_secret.proof, secret)

    def _proven(self) -> tuple[http.client.HTTPConnection, str]:
        """A connection on which the program at the port has proved that it knows the
        secret recorded for that port, and the secret.

        The record is read again for every request, so a restarted service is found,
        and one whose process has stopped is not used. The proof and the request that
        follows share this one connection, which is never reopened: the secret goes
        only to the program that answered the proof. Any failure refuses, with no
        fallback: no proof, a malformed or wrong one, an error status, a redirect, a
        closed connection or a timeout. The connection goes directly to 127.0.0.1,
        with no proxy, and redirects are never followed.
        """
        secret, beside, proof = self._credential()
        # One deadline covers the whole exchange: an answer dripped a byte at a time
        # cannot hold the client, because the socket is shut when the deadline passes.
        deadline = min(self.timeout, _PROOF_DEADLINE)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=deadline)
        guard = threading.Lock()
        expired = False

        def expire() -> None:
            nonlocal expired
            with guard:
                expired = True
                if conn.sock is not None:
                    try:
                        conn.sock.shutdown(socket.SHUT_RDWR)
                    except OSError:
                        pass

        timer = threading.Timer(deadline, expire)
        timer.daemon = True
        timer.start()
        late = StudioError(
            f"The program at 127.0.0.1:{self.port} did not prove within "
            f"{deadline:g} seconds that it is the ISD Studio service, so nothing was "
            "sent to it."
        )
        challenge = service_secret.new_challenge()
        try:
            conn.connect()
            conn.auto_open = 0  # never reconnect silently after this point
            headers = {service_secret.CHALLENGE_HEADER: challenge, **beside}
            conn.request("GET", "/health", headers=headers)
            reply = conn.getresponse()
            raw = reply.read(_HEALTH_LIMIT + 1)
            proven = (
                reply.status == 200
                and len(raw) <= _HEALTH_LIMIT
                and not reply.will_close
                and _proves(raw, proof(challenge))
            )
        except (OSError, http.client.HTTPException) as exc:
            timer.cancel()
            conn.close()
            with guard:
                if expired:
                    raise late from exc
            raise self._unreachable(exc) from exc
        with guard:  # the deadline either passed before this point or never will
            timer.cancel()
            in_time = not expired
        if not in_time:
            conn.close()
            raise late
        if not proven:
            conn.close()
            raise StudioError(
                f"The program at 127.0.0.1:{self.port} is not the ISD Studio service "
                "recorded for that port, so nothing was sent to it. The record may be "
                "left over from a service that stopped: start Studio again."
            )
        assert conn.sock is not None
        conn.sock.settimeout(self.timeout)  # the request itself may take longer
        return conn, secret

    def authorization(self) -> str:
        """The Authorization header value for this service, for tools that build
        their own requests. Anyone who can read it can use the service until it
        stops: do not log it. It is returned only after the program on the port has
        proved that it knows the secret."""
        conn, secret = self._proven()
        conn.close()
        return f"Bearer {secret}"

    def _exchange(
        self, method: str, path: str, payload: object | None = None
    ) -> tuple[int, str, bytes]:
        """One request on a proven connection, and the status, reason and body of the
        answer, whatever the status."""
        data = (
            None if payload is None else json.dumps(payload, allow_nan=False).encode()
        )
        headers = {} if data is None else {"Content-Type": "application/json"}
        conn, secret = self._proven()
        try:
            headers["Authorization"] = f"Bearer {secret}"
            conn.request(method, path, body=data, headers=headers)
            response = conn.getresponse()
            status, reason, raw = response.status, response.reason, response.read()
        except (OSError, http.client.HTTPException) as exc:
            failed = self._unreachable(exc)
            failed.sent = True
            raise failed from exc
        finally:
            conn.close()
        return status, reason, raw

    def _request(self, method: str, path: str, payload: object | None = None) -> bytes:
        status, reason, raw = self._exchange(method, path, payload)
        # Redirects are answers like any other: they are reported, never followed.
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

    def workflows(
        self, model: str = "10M-Alpha", seed: int | None = None
    ) -> dict[str, Any]:
        """The five prediction workflows for a model: head, seeds, limits, readiness."""
        query = {"model": model, **({} if seed is None else {"seed": seed})}
        return self._object("GET", f"/models/workflows?{urlencode(query)}")

    def heads(
        self,
        *,
        model: str | None = None,
        task: str | None = None,
        seed: int | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> dict[str, Any]:
        """A page of the released head catalog, with each head's readiness."""
        query = {
            key: value
            for key, value in {
                "model": model,
                "task": task,
                "seed": seed,
                "offset": offset,
                "limit": limit,
            }.items()
            if value is not None
        }
        return self._object("GET", f"/models/heads?{urlencode(query)}")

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
