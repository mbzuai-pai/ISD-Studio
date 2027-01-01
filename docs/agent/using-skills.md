# Using skills

This page is for whoever uses a skill. To write one, see
[Agent Skills in ISD Studio](skills.md). Studio does not run agent sessions in the app yet,
so nobody gets its skills there; what needs Studio's plugin or switch is marked as planned.

## Skills from others

A skill is text that the agent follows, often with programs beside it. Adding one is like
installing a program. Before you use one:

1. Run `python packaging/check_skills.py <folder>` on it. It reports what breaks the
   [conventions](skills.md) and lists the files to read or judge yourself, the addresses and
   characters that cannot be seen. A pass does not mean that the skill is safe.
2. Read the whole `SKILL.md`, every file beside it, every program, and follow up every address.
   Look for anything that sends data away, reads keys or other projects, changes settings,
   installs things or works around approvals.
3. Read it again when it changes.

Planned for Studio: show a skill's source, version, full text, files, programs, addresses and
the findings of the check, and keep an imported skill off until the person turns it on.

## Using a skill by hand

Copy the skill's folder, without `tests/`, into `~/.claude/skills/` or a project's
`.claude/skills/` for Claude Code, and into `~/.agents/skills/` or a project's
`.agents/skills/` for Codex.

## Turning a skill off or replacing it

To replace one of Studio's skills with your own, turn Studio's off (planned) and add yours.

**Codex** keeps skills of the same name side by side and none takes precedence. In
`config.toml`, this turns off every skill of a name; with `path = "…/SKILL.md"` in place of
`name`, one copy:

```toml
[[skills.config]]
name = "isd-find-project-data-and-results"
enabled = false
```

**Claude Code** gives a skill from a plugin a longer name (`plugin:skill`), so a skill of yours
or the project's with the same short name stands beside it. Of yours and the project's, yours
takes precedence.

| To turn off | Setting |
| --- | --- |
| A skill in `.claude/skills/` | `"skillOverrides": {"<name>": "off"}` in a settings file. |
| One of Studio's skills (planned) | Studio's switch. By hand, a deny rule `Skill(isd-studio:<name>)` stops the agent from loading it, but it is still listed and typing its command still loads it. `skillOverrides` does not apply to a plugin's skill. |
| All of Studio's skills (planned) | `"enabledPlugins": {"isd-studio@inline": false}`. A session that does not read your own settings file does not see this. |

## How Studio delivers them

Studio writes nothing into `~/.codex`, `~/.claude` or the project for this; the decision is
[ADR 0022](../adr/0022-studios-skills-reach-a-session-from-a-folder-of-its-own.md).

- At each start, resume and fork of a session, Studio's service writes its skills, without
  `tests/`, into a folder of its own in its data directory. All of them are on; a switch that
  leaves a skill out is planned. Where that cannot be done, the session starts without them
  and says so.
- Codex: the app-server request `skills/extraRoots/set` names the folder. It lasts as long as
  the process. A Codex that does not take it starts the session without the skills, and the
  session says so. Studio does not call `skills/config/write`, which writes into the person's
  `config.toml`.
- Claude Code (planned): the folder is a plugin, with `.claude-plugin/plugin.json` naming it
  `isd-studio`, passed with `--plugin-dir`. Its `skills/` folder is also passed with
  `--add-dir`, because Studio's limit on reads outside the project would otherwise refuse a
  skill's other files, and is protected against writes. The skills are then called
  `isd-studio:<name>`; with Codex they keep their plain names.

## What was tried

On 2027-01-01 with Codex CLI 0.160.1 and Claude Code 2.1.341 on macOS, signed out, with a
stand-in on the same computer in place of the model service: which skills the runtimes list
and load, under which names, and what they send. What a real model does with a skill was not
tried, nor a Codex that leaves descriptions out. These programs change quickly, so try again
with a new version.

Documentation: [Codex skills](https://learn.chatgpt.com/docs/build-skills),
[Claude Code skills](https://code.claude.com/docs/en/skills),
[Claude Code plugins](https://code.claude.com/docs/en/plugins).
