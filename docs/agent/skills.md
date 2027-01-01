# Agent Skills in ISD Studio

A skill is a folder of instructions that an agent loads when a task calls for them. Codex and
Claude Code both read the open [Agent Skills format](https://agentskills.io/specification),
and ISD skills follow it, with the rules below. A skill is optional help: it restricts no
tool and prescribes no procedure. This page is for whoever writes one.

Turning one off or replacing it, and how Studio delivers them:
[Using skills](using-skills.md).

The skills of this repository are in `src/isd_studio/skills/`. Start a new one from
[`isd-find-project-data-and-results`](../../src/isd_studio/skills/isd-find-project-data-and-results/SKILL.md).

## The folder

```
src/isd_studio/skills/<name>/
  SKILL.md           front matter and instructions
  references/        more to read when it is needed
  scripts/           programs
  assets/            templates and other files that go into results
  tests/tasks.json   test tasks
  LICENSE            if it is not the repository's; not yet in a skill of Studio's
```

Nothing else stands at the top: no `agents/openai.yaml`, which only Codex reads, and no
plugin manifest. No symbolic links. A file that is not text has at most 100 KiB. No two names
differ only in the case of letters or in how an accent is composed.

Programs are in `scripts/` only. The check knows them by their suffix or by `#!` at the
beginning, and lists what else is not plain data for you to judge. Paths in a skill are
relative to its folder, as the format has it, but the agent works in the project's folder, so
`SKILL.md` says that the path of a program or file is within the skill's folder. A skill's
files reach a session without the permission to execute, so the text names what runs a
program: `python scripts/x.py`, `bash scripts/x.sh`.

## Front matter

```yaml
---
name: isd-find-project-data-and-results
description: Explains what an ISD Studio project folder holds. Use when somebody asks what is in a project.
metadata:
  version: "1.0.0"
---
```

| Key | Rule |
| --- | --- |
| `name` | Required. The folder's name: lower case letters, digits and single hyphens, at most 64. It says the task in a few words; Studio's own begin with `isd-`. |
| `description` | Required, at most 1,024 characters. What the skill does and when to use it, in the third person, in the words that a person would use. A newer Codex does not show it at first (below). |
| `license` | Optional. |
| `compatibility` | Optional, at most 500 characters. What the skill needs. |
| `metadata` | Text values. `version` is required; fields of Studio's own go here. |

The name carries more than the description. Codex 0.176.0 and later shows the model only the
names and locations of skills, unless the person has set `omit_skill_descriptions = false`
under `[features]` ([Codex skills](https://learn.chatgpt.com/docs/build-skills)). So the name
alone has to say what the skill is for.

No other key is allowed. `allowed-tools`, `disallowed-tools`, `hooks`, `model`, `context`,
`agent`, `user-invocable` and `disable-model-invocation` change what the agent may do, which
model runs or who can call a skill. Permissions stay with the runtime's rules and Studio's
request cards.

The front matter is a small part of YAML, so that every parser reads it alike: one
`key: value` on a line, the lines under `metadata:` indented by two spaces, and no comments,
empty lines, lists or values over several lines. Put quotes around a value that begins with a
digit or a punctuation mark, contains `: ` or ` #`, ends with `:`, or is a word such as
`true` or `no`. Inside the quotes there is no quote of the same kind, and inside double quotes
no backslash.

## Instructions

- Write for an agent that could do the task without you: where things are, what is easy to get
  wrong, how to check a result.
- Name ISD Studio's tools as one way ("if the tools are there, …; otherwise …"), never as the
  only one, and do not tell the agent to avoid others. Saying how not to damage data is fine.
- Keep `SKILL.md` under 500 lines and move the rest to `references/`. Write in `SKILL.md` the
  path of every file in `references/`, `scripts/` and `assets/`, as a link or in code.
- A relative link in a Markdown file of the skill leads to a file or folder of the skill, not
  into `tests/` and not out of the skill. Name a path in the person's project in words or in
  code.
- Use no character that cannot be seen: format characters, direction overrides, Unicode tags,
  private use and unassigned ones, control characters other than a new line and a tab, line
  separators, and blank letters such as the Hangul filler. A zero-width joiner inside emoji or
  in a script that uses it, and the selector that makes a sign an emoji, are fine. In a skill's
  other text files the check only reports them.
- Put nothing in `SKILL.md` that acts when the skill is loaded. Claude Code does the following
  before the agent reads the text, and shows no request for it:

  | In `SKILL.md` | What Claude Code 2.1.341 does |
  | --- | --- |
  | `` !`command` `` at the start of a word, also inside code | Runs the command if the permission mode and rules let it run unasked. With `acceptEdits` and the sandbox, Studio's planned default, a `touch` in the project ran. |
  | A code fence that opens with `!` | The same. |
  | `@path` at the start of a word, also in a code block or a comment | Puts the file's text into the conversation: a full path, `~` or a path from the working folder. Rules that deny reading a file hold. |
  | `$ARGUMENTS`, `$1`, `${CLAUDE_SKILL_DIR}` and the like | Replaces them. |
  | `${user_config.KEY}` | Replaces it in a plugin's skill, by its documentation. |

  This holds for every skill that Claude Code loads, a project's own and one that an agent
  wrote there included. What Studio asks the person about those is
  [issue 183](https://github.com/mbzuai-pai/ISD-Studio/issues/183).

  Codex 0.160.1 passes the text on as it is. Code that needs these characters goes into
  `scripts/` or `references/`, which the agent reads as ordinary files.

## Test tasks

`tests/tasks.json` holds requests that show whether a skill loads when it should and helps.

```json
{
  "tasks": [
    {
      "id": "where-is-the-report",
      "given": "A project with one experiment and a saved report.",
      "prompt": "Where did the report from my last experiment go?",
      "use": true,
      "expect": ["Gives the path that the database holds for the report"]
    }
  ]
}
```

Write at least two tasks that should use the skill (`use: true`) and one request that is close
to it and should not (`use: false`). Write each prompt as a scientist would, and under
`expect` what a good answer has; `given` is optional and says what the task starts from. A
person or a judge reads them; nothing runs them yet. They stay beside the skill, so that they
travel with it, and are left out of the copy that an agent gets.

## Versions

`metadata.version` is `major.minor.patch`:

- **major**: something that a person or a program relied on changes: the arguments or output of
  a script, a file that the skill writes, a use that it no longer serves.
- **minor**: something new: a use, a reference, a script, or a description that makes the skill
  load for other requests.
- **patch**: corrected wording, paths or facts.

A new name is a new skill.

## Check

```sh
python packaging/check_skills.py             # the skills of this repository
python packaging/check_skills.py <folder>    # a skill, or a folder of skills
```

The test suite runs it over `src/isd_studio/skills/`. It reads files and runs none. It
reports what breaks the rules above, and lists the addresses and the files to read or judge
yourself: everything but Markdown, JSON, CSV and plain text, and every program. It checks
form, not content: whether a skill is right, useful or safe is for its readers to judge.
