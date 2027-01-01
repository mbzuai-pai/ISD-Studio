# ADR 0022: Studio's skills reach a session from a folder of its own

- **Status:** Accepted
- **Date:** 2027-01-01
- **Issue:** E01 (#132)
- **Related:** [ADR 0006](0006-credentials-permissions-and-session-tokens.md), section 5 (the data directory); [Agent Skills in ISD Studio](../agent/skills.md)
- **Supersedes:** one text of one accepted record. Everything not quoted stands.
  - [ADR 0002](0002-agent-adapter-interface.md), section 2, the last field of `SessionSpec`, which stays and is followed by the field of point 3:
    ```text
        provider_options: Json = {}  # passed through untouched, e.g. {"serviceTier": "fast"}
    ```

## Context

- Studio's skills are in `skills/` at the top of the repository, which no installation of Studio holds. A session that Studio starts should have them.
- Studio writes nothing for this into the person's `~/.codex` or `~/.claude`, or into the project.
- Codex can be told of further folders of skills, for one process: the app-server request `skills/extraRoots/set`. It is in the schema that Codex 0.160.1 generates without `--experimental`, and it works after an `initialize` that asks for no capability.

The decision below was tried on 2027-01-01 with Codex CLI 0.160.1 on macOS, signed out, with no model turn. The adapter started a session and `skills/list` showed Studio's skill, also on the way that resumes a session. Commands under the sandbox of each preset read its files. Writing beside the folder was refused except under `full`. No file in the Codex home named the folder or the skill, and the session added no file there that one without skills does not. The folder was afterwards as before.

Not tried: what a model does with the skill, a session that resumes a conversation with turns, Linux, Windows, and a Codex that lacks the method.

## Decision

1. **Part of the package.** The skills move to `src/isd_studio/skills/<name>/`. A checkout, an editable install, the wheel and the desktop's service then read them at one place, beside the code that gives them out. The service reads them once, when it starts, so that an installation that is upgraded or cleaned up under it gives no session half a skill. A session gets each skill without its `tests/`.
2. **A folder in the data directory.** At each start, resume and fork the service sees that `studio-skills/<name>/` there holds the skills' files, where `<name>` is the beginning of a SHA-256 of them.
   - It is written beside and renamed into place, so it is whole or not there, also where two services do this at once. A folder that exists is never written to.
   - It is used only if it holds those files with that content and no other file or link (a file browser's `.DS_Store` aside). Else it is left as it is and `<name>-2` is used, and so on.
   - A folder that has not been used for 30 days is removed.
   - Where the skills cannot be read, there is no file of them, or the folder cannot be had, the service still starts, the session starts without the skills and says so in a `notice` (`code: "skills-not-loaded"`), and the service logs why.
3. **A field of the spec.** `skill_folders` names folders that hold one folder per skill. The bridge knows nothing else about them.

```python
class SessionSpec(BaseModel):
    project: ResourceRef  # the project URI, isd://<uuid>/
    working_directory: Path  # the project root; adapters refuse anything outside it
    model: str | None = None
    reasoning_effort: str | None = None
    policy: ExecutionPolicy
    mcp_servers: list[McpServer]
    # the user's own runtime configuration; False: "Studio configuration only"
    use_runtime_config: bool = True
    # appended to the runtime's prompt, never replacing it
    instructions: str | None = None
    provider_options: Json = {}  # passed through untouched, e.g. {"serviceTier": "fast"}
    # folders of skills for the runtime, one folder per skill in each; absolute paths
    skill_folders: list[Path] = []
```

4. **Codex.** Every app-server process of a session is told the folders with `skills/extraRoots/set`, after `initialize` and before the thread is opened. Where Codex answers with an error, as one that does not know the method, or does not answer within 5 seconds, the session goes on without the skills and says so in one `notice` (`code: "skills-not-loaded"`). Studio does not call `skills/config/write`, which writes into the person's `config.toml`.
5. **No switch yet.** Every skill of Studio's is given. A switch would leave a skill out of what point 2 writes, which works for every runtime, and keep the person's choice in the data directory.

## Consequences

- Under `full`, which has no sandbox, a session can write the folder. The next start, resume or fork sees it and uses another; a session that is open keeps the path it was given, also where the bridge starts its process again.
- A skill's name is the plain one (`isd-…`) in Codex, and the person's own skill of the same name stands beside it.
- A folder that somebody deletes, or that another version of Studio removes after a session has been open for more than 30 days, is not written again until a session next starts, resumes or is forked.
- The service does not mount agent sessions yet, so nobody gets the skills in the app until it does.
- **Claude Code**, whose adapter is not built, is given the same field and makes a plugin of the folders, as [Using skills](../agent/using-skills.md) says.

## Alternatives

- **A folder for each session.** Its path would be new at each resume, and its clean-up would have to know the sessions of another service that shares the data directory.
- **One folder, written once at each start of the service.** It needs the same check against what a session under `full` wrote into it, so it saves little.
- **Write the skills into `~/.codex`, `~/.agents` or the project's `.agents/`.** It changes the person's folders, and what Studio wrote stays behind for sessions that are not Studio's.
- **Name the folder inside the installation.** The desktop's service unpacks into a temporary folder that goes when it stops, the package's folder has the tests, a session that works in a checkout can write it there, and a skill that is turned off could not be left out.
- **Leave the skills in `skills/` at the top of the repository.** The wheel and the desktop's service would have to have them copied in, by a build step of our own in every installation and release.
