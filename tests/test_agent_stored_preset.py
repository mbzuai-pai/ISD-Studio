"""A session whose stored preset is none of Studio's: a newer Studio wrote it, or a
hand. The runtime is given the tightest, and the policy gate still reads it as stored."""

from pathlib import Path

from agent_bridge_process_support import scenario
from test_agent_event_log import Lab
from test_agent_launcher import Service
from test_workspace_runs import no_hazard  # noqa: F401 - the lab's hazards

from isd_agent_bridge.wire import ConfigureSession


@scenario
async def test_a_stored_preset_that_is_none_of_studios_is_read_as_read_only(
    tmp_path: Path,
) -> None:
    service = Service(Lab(tmp_path))
    info = await service.start(preset="ask")
    service.change(lambda draft: draft.set_preset(info.session_id, "everything"))
    project = service.lab.project.uuid

    def given() -> str:
        return service.runtime.started[-1].policy.preset

    fork = await service.fork(info.session_id)
    assert given() == "read-only"
    assert service.preset(fork.session_id) == "everything"  # its source's, as stored

    await service.launcher.close(info.session_id)
    await service.resume(info.session_id)
    assert given() == "read-only"
    # a change of the network alone keeps it, and keeps what is stored
    await service.launcher.configure(info.session_id, ConfigureSession(network="on"))
    assert service.runtime.configured[-1].preset == "read-only"
    assert service.preset(info.session_id) == "everything"
    # the gate reads it as stored, so that it refuses every tool of Studio's
    held = service.settings.snapshot().sessions[info.session_id]
    assert (held.project, held.preset) == (project, "everything")
    await service.launcher.shutdown()
