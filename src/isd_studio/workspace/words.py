"""Every sentence Studio says to a person about a project folder, each with a code.

A sentence is in one place, so that the window and the command line show the same one, and a
test compares codes and not words. A sentence names the project, says whether anything changed
and what to do next, and has no reason code, error number or parser message in it: those go to
the log, or into an exception's ``detail``, which an interface does not show first.

An error that reaches a person is a :class:`Said`, and a warning on an open project is a
:class:`Notice`, which is a ``str``. Both carry ``code``, ``name``, ``folder`` and ``detail``.
"""

import socket
from pathlib import Path
from typing import Final, Self

__all__ = [
    "LIMIT_LABELS",
    "SENTENCES",
    "TO_ALLOW",
    "WHY_NOT_ADDED",
    "Notice",
    "Said",
    "counted",
    "place",
    "say",
    "this_computer",
    "who",
]

SENTENCES: Final[dict[str, str]] = {
    # A folder, and Studio's list of projects
    "folder_gone": "There is no folder at {folder}. It may have been moved or renamed, or its "
    "drive is not connected.",
    "folder_is_a_file": "{folder} is a file. Choose a folder.",
    "parent_missing": "There is no folder at {folder}. Choose another place, or create that "
    "folder first. Nothing was created.",
    "parent_not_writable": "Studio cannot make a folder in {folder}: your account may not "
    "write there. Choose a folder you own. Nothing was created.",
    "projects_folder_missing": "There is no folder at {folder}, which is where new "
    "projects go, so nothing was made for '{name}'. Connect the drive it is on, or choose "
    "another folder for projects.",
    "no_room_for_a_folder": "Studio could not make a new folder for '{name}' in {folder}: "
    "the disk is full, or the account's quota is used up. Free some space, then try again. "
    "Nothing was created.",
    "no_new_folder": "Studio could not make a new folder for '{name}' in {folder}. Choose "
    "another name or place. Nothing was created.",
    "unknown_project": "Studio has no project {project_id} in its list. If you removed it, its "
    "folder and files were not touched: open the folder to add it again.",
    "project_missing": "'{name}' is not at {folder}. It may have been moved or renamed, or its "
    "drive is not connected. Nothing was deleted by Studio. Connect the drive, or choose where "
    "the folder is now.",
    "wrong_folder": "{folder} is not '{name}'. Choose the folder that holds it. Nothing was "
    "changed.",
    "still_at_its_folder": "'{name}' is still at {old}. To use {folder} instead, rename or "
    "move the old folder first, then choose the new one again. Nothing was changed.",
    "folder_taken": "Studio's list still has '{name}' at {folder}. If '{name}' is no longer "
    "there, remove it from the project list, then choose this folder again. Nothing was "
    "changed.",
    "other_project_here": "{folder} now holds a different project from '{name}', which used to "
    "be here. Nothing was changed. If you moved '{name}', open it where it is now. If you "
    "deleted or replaced it, remove '{name}' from the project list, then open this folder "
    "again.",
    # Who has it
    "open_elsewhere": "'{name}' is {who}. You can look at it here. To change it, close it "
    "there first.",
    "add_open_elsewhere": "'{name}' is {who}. Close it there first, then open it here. Nothing "
    "was changed.",
    "locate_open_elsewhere": "'{name}' is {who}. Close it there first, then choose the folder "
    "again. Nothing was changed.",
    "older_elsewhere": "'{name}' is open in an older version of Studio. Close it there, then "
    "open it here. Nothing was changed.",
    "needs_update": "'{name}' was saved by an older version of Studio and has to be updated "
    "before it can be shown, which Studio cannot do here. Open it where Studio may change "
    "it. Nothing was changed.",
    # Why a project cannot be changed
    "no_lock": "'{name}' can be read but not changed: the disk it is on cannot tell Studio "
    "whether someone else is using it. Move the folder to a local disk to work on it.",
    "no_lock_data": "'{name}' can be read but not changed: Studio cannot lock a file in its "
    "own data folder ({data_folder}), so it cannot tell whether someone else has the project "
    "open. Check that your account may write there. If it is on a network drive, move it to "
    "a local disk and set ISD_STUDIO_DATA_DIR to the new place.",
    "no_lock_data_linked": "'{name}' can be read but not changed: a copy or backup tool has "
    "linked Studio's lock file {file} to another. Close every Studio, delete that file and "
    "open the project again. Your work is not in it.",
    "read_only_folder": "Your account may not write in this folder. Ask for write access, or "
    "open it with the account that owns it.",
    "read_only_disk": "'{name}' can be read but not changed: the disk it is on is "
    "read-only. Make the disk writable, or copy the folder to another disk and open the "
    "copy, which Studio adds as a project of its own.",
    "read_only_here": "'{name}' can be read here but not changed.",
    "newer": "This project was saved by a newer version of Studio. You can read it here; "
    "update Studio to change it. Nothing was changed.",
    "newer_used_here": "A newer version of Studio has been used here. Update Studio to make "
    "changes. Your work is safe.",
    "registry_newer": "A newer version of Studio has been used on this computer, so this older "
    "one can open projects but cannot add or change them. Update Studio. Nothing is lost.",
    "changed_underneath": "Something else changed this project's files while it was open (a "
    "restored backup or a sync tool). Close the project and open it again.",
    "unreadable_now": "Studio could not read the database of '{name}', so it has stopped "
    "writing to it. Close the project and open it again.",
    "closed": "'{name}' is closed. Open it again.",
    "folder_not_answering": "The folder of this project does not answer: {folder}. Its drive "
    "may be slow or disconnected. Nothing was done; try again once the folder answers.",
    "project_busy_now": "The project in {folder} is busy. Nothing was done; try again in a "
    "moment.",
    "preview_own_data": "{folder} is in the account's own data or projects folder, or holds "
    "one. The preview opens nobody's own data. Nothing was changed.",
    "registry_busy": "Another program is using version 1.0's data, where Studio keeps its "
    "list of projects. Close that program, then try again.",
    "project_busy": "Project {project_id} was not opened: another program is using version "
    "1.0's data. Nothing was changed. Close that program, then use the project again.",
    "studio_closing": "Studio is closing and opens no project now; ask again once it has "
    "started again.",
    # A newer Studio's folder
    "newer_folder": "{folder} was saved by a newer version of Studio. Update Studio, then open "
    "it again. Nothing was changed.",
    "newer_no_identity": "{folder} holds project data saved by a newer version of Studio, and "
    "one of its files (.isd/project.json) is missing. Update Studio, or restore that file from "
    "a backup. Nothing was changed.",
    "newer_copy": "{folder} is a copy of '{name}', saved by a newer version of Studio. Update "
    "Studio to open the copy. The original is not affected.",
    "identity_newer": "{folder} was saved by a newer version of Studio. Update Studio to "
    "change it.",
    # A folder that cannot be made a project, or added
    "cannot_write_folder": "Studio cannot make {folder} a project: your account may not write "
    "in it. Choose a folder you own. Nothing was changed.",
    "cannot_add": "Studio could not add {folder} to your projects. {why} Your files were not "
    "changed.",
    "shared_files": "{folder} shares some files with another copy of itself (hard links, as "
    "`cp -al` and some backup tools make). Changing one would change both, so Studio has "
    "changed nothing. Rename this folder (for example add ' linked'), copy it back under its "
    "old name, and open that. Keep the renamed one until you have checked your work.",
    "cannot_write_disk": "Studio could not write in {folder}: the disk may be full or "
    "read-only. Your files were not changed.",
    # The lock file
    "lock_shared": "Another copy of this folder shares its .isd/lock file. Your work is not in "
    "that file. Delete .isd/lock in this folder, and open it again.",
    "lock_shared_held": "Another copy of this folder shares its .isd/lock file. Your work is "
    "not in that file. It is {who}: close the project there, then delete .isd/lock in this "
    "folder, and open it again.",
    "lock_not_a_file": ".isd/lock in {folder} is not an ordinary file, so it is not Studio's "
    "lock file. Delete .isd/lock and open the folder again.",
    "lock_is_a_link": "Studio cannot open this project: .isd/lock is a link, not an ordinary "
    "file. Delete .isd/lock and open the folder again. Your work is not in that file.",
    "lock_unusable": "Studio cannot open this project: it cannot use the file .isd/lock in "
    "{folder}. Your files were not changed. Check that the disk is connected and has free "
    "space, then open the folder again.",
    # Studio's own lock files, in its data folder
    "data_lock_is_a_folder": "{path} is a folder, where Studio keeps a lock file of its "
    "own. Remove the folder and try again.",
    "data_folder_not_writable": "Studio may not write {folder}, so it cannot lock {file} "
    "in it. Give this account write access to Studio's data folder.",
    "data_folder_not_a_folder": "{folder} is not a folder, so Studio cannot make {file} in "
    "it. Move it aside and try again.",
    "data_lock_is_a_link": "{path} is a link, not Studio's lock file. Remove it and try "
    "again.",
    "data_lock_not_a_file": "{path} is not an ordinary file, so it is not Studio's lock "
    "file. Remove it and try again.",
    # Moving a project of version 1.0: why it was not moved
    "migration_in_progress": "Another Studio on this computer is moving projects from "
    "version 1.0 and has not finished, so '{name}' was not moved. Try again in a moment.",
    "migration_no_locks": "'{name}' was not moved from version 1.0: the folder that holds "
    "Studio's own data does not let Studio make sure that no one else is moving it. Nothing "
    "was changed. Give your account access to that folder, or move it to a local disk.",
    "migration_v1_writing": "'{name}' was not moved from version 1.0: its data kept changing "
    "while Studio copied it, so a Studio of version 1.0 is probably still open. Nothing was "
    "changed. Close it, then use the project again.",
    "migration_v1_running": "'{name}' was not moved from version 1.0: a Studio of version "
    "1.0 may be running, and what it writes would not reach the moved project. Nothing was "
    "changed. Close it, then use the project again. If none is open, delete the file it "
    "left behind, {path}.",
    "migration_record_unreadable": "'{name}' was not moved from version 1.0: a Studio may "
    "be running, and Studio cannot read the file that says which, {path}. Nothing was "
    "changed. Close any Studio of version 1.0, then use the project again. If none is open, "
    "delete that file.",
    "migration_services_unknown": "'{name}' was not moved from version 1.0: Studio cannot "
    "tell whether a Studio of version 1.0 is using {data}. Nothing was changed. Start "
    "Studio on that folder, then use the project again.",
    "migration_job_running": "'{name}' was not moved from version 1.0: its job {job} is "
    "still {status} in a Studio that is running (process {pid}). Nothing was changed. Use "
    "the project again when the job has finished.",
    "migration_needs_room": "'{name}' was not moved from version 1.0: it needs about "
    "{needed} of free space in {folder}, and {free} is free. Nothing was changed. Free some "
    "space there, or choose another folder for projects, and use the project again.",
    "migration_no_space": "'{name}' was not moved from version 1.0: there is no room left "
    "to write in {folder} (the disk is full or the account's quota is used up). Version "
    "1.0's data is as it was. Free some space there, or choose another folder for projects, "
    "and use the project again.",
    "migration_data_full": "'{name}' was not moved from version 1.0: there is no room left "
    "for Studio's own data (the disk is full or the account's quota is used up). Version "
    "1.0's data is as it was. Free some space on the disk that holds {data}, and use the "
    "project again.",
    "migration_unwritable": "'{name}' was not moved from version 1.0: Studio may not write "
    "{path}. Version 1.0's data is as it was. Choose another folder for projects, or give "
    "your account write access to it.",
    "migration_data_unwritable": "'{name}' was not moved from version 1.0: Studio may not "
    "write {path}, in the folder that holds its own data. Version 1.0's data is as it was. "
    "Give your account write access to it, then use the project again.",
    "migration_unregistered_busy": "'{name}' is not moved from version 1.0 yet: Studio "
    "made {folder}, but another program has been using Studio's list of projects for too "
    "long, so the project is not in the list. Version 1.0's data is as it was. Try again in "
    "a moment: Studio finishes the move, or makes a new folder if version 1.0's data has "
    "changed by then.",
    "migration_unregistered_full": "'{name}' is not moved from version 1.0 yet: Studio "
    "made {folder}, but there is no room left for Studio's own data, so the project is not "
    "in its list. Version 1.0's data is as it was. Free some space on the disk that holds "
    "{data}, then use the project again: Studio finishes the move, or makes a new folder if "
    "version 1.0's data has changed by then.",
    "migration_unregistered": "'{name}' is not moved from version 1.0 yet: Studio made "
    "{folder}, but could not add the project to its list. Version 1.0's data is as it was. "
    "Use the project again: Studio finishes the move, or makes a new folder if version "
    "1.0's data has changed by then. If it fails again, Studio's log has the reason.",
    "migration_database_busy": "'{name}' was not moved from version 1.0: another program "
    "has been using Studio's list of projects for too long. Nothing was changed. Try again "
    "in a moment.",
    "migration_v1_unreadable": "'{name}' was not moved from version 1.0: Studio could not "
    "read version 1.0's data, which is left as it is. Close other programs that use it, or "
    "restore it from a backup, then use the project again.",
    "migration_v1_busy": "'{name}' was not moved from version 1.0: another program is "
    "using version 1.0's data. Nothing was changed. Close that program, then use the "
    "project again.",
    "migration_dataset_missing": "'{name}' was not moved from version 1.0: its experiment "
    "{experiment} uses dataset {dataset}, which is not in the project. Nothing was changed. "
    "Restore version 1.0's data from a backup, then use the project again.",
    "migration_experiment_missing": "'{name}' was not moved from version 1.0: its artifact "
    "{artifact} belongs to experiment {experiment}, which is not in the project. Nothing "
    "was changed. Restore version 1.0's data from a backup, then use the project again.",
    "migration_not_read_back": "'{name}' was not moved from version 1.0: what Studio had "
    "just built in {folder} does not read back, so something removed or changed its files. "
    "That folder was left as it is. Use the project again: Studio finishes the folder if it "
    "is whole and version 1.0's data has not changed, and otherwise builds another.",
    "migration_folder_is_a_file": "'{name}' was not moved from version 1.0: {path} is a "
    "file, where the folder for projects is needed. Version 1.0's data is as it was. Move "
    "that file aside, or choose another folder for projects, and use the project again.",
    "migration_failed": "'{name}' was not moved from version 1.0 into {folder}. Version "
    "1.0's data is as it was. Use the project again; if it fails again, Studio's log has "
    "the reason.",
    "parent_inside_data": "{folder} is inside {data}, where Studio keeps its own data. "
    "Deleting or backing up that folder would delete or leave out your projects, so they "
    "cannot be kept there. Choose another folder. Nothing was changed.",
    # Moving a project of version 1.0: what the person is told when it has moved
    "migration_left_alone": "While moving '{name}' from version 1.0, Studio found {path}, "
    "could not recognise it as its own, and left it alone.",
    "migration_older_copy": "'{name}' was moved from version 1.0. An earlier move that did "
    "not finish had left {path}, made from older data: it is not this project, and Studio "
    "has not changed it. Delete it once you have checked that nothing of yours is in it.",
    "migration_artifact_missing": "'{name}' was moved from version 1.0, but the file of "
    "'{artifact}' was not found at {path}. Nothing was deleted.",
    "migration_not_a_folder": "'{name}' was moved from version 1.0, but no results were "
    "copied: {path} is not a folder. It is as it was.",
    "migration_not_listed": "'{name}' was moved from version 1.0, but Studio could not look "
    "inside {path}, so nothing in it was copied. It is still there.",
    "migration_link_not_copied": "'{name}' was moved from version 1.0. {path} is a link, so "
    "it was not copied. It is still where it was.",
    "migration_special_not_copied": "'{name}' was moved from version 1.0. {path} is not an "
    "ordinary file, so it was not copied. It is still where it was.",
    "migration_file_unreadable": "'{name}' was moved from version 1.0, but Studio could not "
    "read {path}, so it was not copied. It is still where it was.",
    # a project made through a version 1 route
    "projects_folder_unusable": "Project '{name}' was not made: the folder for projects, "
    "{folder}, cannot be written ({why}). Set ISD_STUDIO_PROJECTS_DIR to a folder this "
    "account can write to, or choose another folder for projects in the desktop app, and "
    "make the project again.",
    "isd_not_a_folder": "{folder}/.isd is a link or a file, not a folder. Move it aside and "
    "open the folder again. Nothing was changed.",
    # A run's record
    "run_unknown": "'{name}' has no run {run_id}.",
    "run_damaged": "Studio cannot read one run of '{name}' (.isd/runs/{run_id}): its record "
    "is damaged or has been replaced. The project's data is not affected.",
    "run_folder_not_a_folder": "{path} is a link or a file, not a folder, so Studio writes no "
    "run there. Move it aside and try again. Nothing was changed.",
    # project.json
    "identity_damaged": "The file that identifies this project (.isd/project.json) is damaged.",
    "identity_damaged_keep": "The small file that identifies this project (.isd/project.json) "
    "is damaged. Your work is still there. Restore that one file from a backup. Do not delete "
    "it: Studio would treat the folder as a new project, and links to the project would stop "
    "working.",
    "identity_damaged_listed": "The small file that identifies '{name}' (.isd/project.json) "
    "is damaged. Your work is still there. Restore that file from a backup. If you have "
    "none, delete that one file and open the folder again: Studio writes it anew.",
    "setup_unfinished": "Setting up this project did not finish. Your files are not affected. "
    "Delete the hidden .isd folder inside {folder}, then open the folder again.",
    "identity_gone": "The file that identifies this project (.isd/project.json) is gone. Your "
    "work is still there. Restore it from a backup, then rename again.",
    "identity_no_access": "Studio may not read what is in {folder}/.isd, so it cannot tell "
    "whether this is a project. Give your account access to the folder, or open it with the "
    "account that made it. Nothing was changed.",
    "identity_unread": "Studio could not read .isd/project.json in {folder}. Nothing was "
    "changed. Check that the disk is connected and has free space, then open the folder "
    "again.",
    "identity_exists": "{folder} already has a .isd/project.json. Choose another name or "
    "place. Nothing was changed.",
    # The database
    "copy_damaged": "{folder} is a copy of '{name}', and its database is damaged, as a copy "
    "made while the project was open can be. Close the original and copy it again. The "
    "original is not affected.",
    "database_damaged": "The database in {folder} is damaged, so Studio has not added the "
    "folder. Nothing was changed. If this is a copy, close the original and make the copy "
    "again. If it is your only one, move its .isd folder aside, keep it, and put the .isd "
    "folder from a backup made while the project was closed in its place.",
    "store_damaged": "The database in {folder} (.isd/studio.sqlite3) is damaged or is not a "
    "Studio database, so Studio has not opened the project. Nothing was changed. Move the "
    ".isd folder aside, keep it, and put the .isd folder from a backup made while the project was closed in its place.",
    "another_projects_database": "The database in {folder} belongs to '{name}', another "
    "project that Studio knows, so Studio has not opened the folder. Nothing was changed. "
    "Move its .isd folder aside, keep it, and put back this folder's own .isd folder from a "
    "backup made while the project was closed. With no backup, rename the folder and move "
    "its .isd/project.json aside, then open it: Studio adds it as a new project, named after "
    "the folder, with what this database holds.",
    "store_interrupted": "A change to '{name}' was interrupted, and only the Studio that owns "
    "the project can finish undoing it. Close it in any other Studio, or get write access to "
    "its folder, then open it again. Nothing was changed.",
    "store_unusable": "Studio could not read the database in {folder} (.isd/studio.sqlite3), "
    "so it has not opened the project. Nothing was changed. Close other programs that use the "
    "folder, and open it again.",
    # Said when a project is opened
    "log_kept": "When Studio closed this project earlier, its database had been replaced or "
    "could not be read, so Studio set the latest changes aside in .isd/{file}. If nothing is "
    "missing, you can delete that file. If something is, close the project and copy its "
    "whole folder somewhere safe before you change anything, so that the file is kept. Do "
    "not rename it or put it in the database's place by hand: that can damage the project.",
    "synced": "This folder is synced by {sync}, which can copy the project's database while "
    "Studio is writing it and leave damaged or 'conflicted' copies. To be safe: close the "
    "project, move the folder somewhere {sync} does not sync, and open it "
    "there. Studio will not move it for you.",
    "network": "This folder is on a network drive. Open this project on one computer at a "
    "time: two at once can lose work.",
    # A command, answered to the window and to an agent
    "command_id_reused": "Another request has already used this command ID. Nothing was "
    "changed. Send this request with a new ID.",
    "operation_unknown": "Studio has no operation called {operation}. Nothing was changed.",
    "arguments_invalid": "These are not the arguments that {operation} takes. Nothing was "
    "changed.",
    "target_run": "A command names a job by its job/ reference, not by its run. Nothing was "
    "changed.",
    "target_unpinned": "The request does not say which version it read, so Studio cannot tell "
    "whether anything changed since. Read it again and send the version you got. Nothing was "
    "changed.",
    "target_missing": "The request names something that is not in '{name}'. Nothing was "
    "changed.",
    "target_not_there": "The project has nothing that the request names. Nothing was "
    "changed.",
    "target_stale": "It has changed since you read it. Nothing was changed. Read it again, "
    "then try again.",
    "denied": "The permission settings do not allow this. Nothing was changed.",
    "needs_the_person": "This needs the person's approval, and there is no way to ask for it "
    "here. To allow it, {grant}, then send it as a new command, with a new ID: the same ID "
    "gets this refusal again. Nothing was changed.",
    "needs_the_person_only": "Only the person can do this, in Studio. Nothing was changed.",
    "denied_session_read_only": "This session may only read. Nothing was changed. To let it "
    "make changes, choose other limits for the session.",
    "denied_session_closed": "This session has ended. Nothing was changed. Start a new "
    "session.",
    "denied_not_for_agents": "An agent cannot do this. Nothing was changed.",
    "denied_person_only": "Only the person can do this, in Studio. Nothing was changed.",
    "denied_settings_unreadable": "Studio cannot read this project's permission settings, "
    "so no agent session may do anything in it. Nothing was changed. Ask the person to "
    "look at the project's permission settings in Studio.",
    "policy_unavailable": "Studio cannot check just now whether this is allowed, so nothing "
    "was changed. Try again in a moment.",
    # A project's permission settings, which are kept in Studio's data folder
    "settings_damaged": "Studio cannot read the permission settings of '{name}', because "
    "the file {path} is damaged. No agent session can do anything in this project until "
    "the file is repaired, or until you start the settings again with the defaults, which "
    "keeps the damaged file under another name. Nothing was changed.",
    "settings_not_opened": "Studio could not open the permission settings of '{name}'. No "
    "agent session can do anything in this project meanwhile. Check that your account may "
    "read {path}, then try again. Nothing was changed.",
    "settings_newer": "A newer version of Studio has written the permission settings of "
    "'{name}'. This version leaves them as they are, and no agent session can do anything "
    "in this project here. Use that newer version, or update this one. Nothing was "
    "changed.",
    "settings_readable": "Studio can read the permission settings of '{name}', so it does "
    "not start them again. Nothing was changed.",
    "began_again": "The permission settings have started again with the defaults. The old "
    "file is kept as {path}. Agent sessions from before cannot use Studio any more, and "
    "nothing that they were allowed is allowed now: start new ones.",
    "session_before_start_again": "Studio cannot continue this session: the project's "
    "permission settings were once started again, and nothing says any more what this "
    "one was allowed. Start a new session; the old conversation stays readable. Nothing "
    "was changed.",
    "session_id_taken": "Another project has a session with this ID, so Studio did not "
    "take it over. Nothing was changed.",
    "conversation_taken": "Another session has this conversation, so Studio did not give "
    "it to this one. Nothing was changed.",
    "settings_not_private": "Studio cannot keep its permission settings private in "
    "{data_folder}, so it does not use them. Check that the folder is on a local disk and "
    "that only your account can change it. Nothing was changed.",
    "settings_not_written": "Studio could not save the permission settings of '{name}'. "
    "Check that the disk has room and that your account may write in Studio's data "
    "folder. Nothing was changed.",
    # why a change to them was refused
    "session_unknown": "This project has no permission settings for that session. "
    "Nothing was changed.",
    "session_revoked": "You ended this session's use of Studio, so its settings stay as "
    "they are. Start a new session. Nothing was changed.",
    "preset_unknown": "The limits of a session are one of read-only, ask, project and "
    "full. Nothing was changed.",
    "default_preset_not_tighter": "New sessions start with Work in this project, or with "
    "something tighter: Ask first or Read only. Nothing was changed.",
    "full_not_allowed": "No limits is not turned on for '{name}'. Turn it on for the "
    "project first. Nothing was changed.",
    "grant_unknown": "Studio can grant three things: seeing your view, submitting one "
    "kind of job, and writing new files into one folder. Nothing was changed.",
    "grant_folder_not_absolute": "A grant to write files needs the whole path of the "
    "folder, from the top of the disk. Nothing was changed.",
    "external_not_served": "This Studio does not take programs from outside yet. Nothing "
    "was changed.",
    "external_not_owner": "'{name}' is not open in this Studio, so it cannot serve a "
    "program from outside. Open the project here, or do this in the Studio that has it "
    "open. Nothing was changed.",
    "external_not_made": "Studio could not write the file that the program would read, so "
    "no session was made. Nothing was changed.",
    "trust_files_changed": "The files changed since you looked at them. Look again, then "
    "trust the folder if you still do. Nothing was changed.",
    "trust_refused_unreadable": "Studio cannot read {path}, which trust would cover, "
    "because it is not an ordinary file of a sensible size, or your account may not read "
    "it. Nothing was changed.",
    # trust in a project's folder, and programs from outside
    "trust_none": "You have not said that you trust this folder.",
    "trust_given": "You trust this folder, for the files as they are now.",
    "trust_lapsed": "These files changed since you trusted the folder: {files}. Until you "
    "trust it again, Studio treats it as a folder that nobody has trusted.",
    "trust_moved": "You trusted this folder at {old}. The project is now at {folder}, so "
    "trust it again if you still do.",
    "trust_file_unreadable": "Studio cannot read {path}, which trust would cover, because "
    "it is not an ordinary file of a sensible size, or your account may not read it. The "
    "folder cannot be trusted until it can.",
    "trust_not_loaded_yet": "Studio does not yet load a project's Claude settings or "
    "servers, trusted or not.",
    "external_token_file": "Give the program the path of this session's file. It works "
    "while the project is open in Studio. It stops after 24 hours without use, and 30 "
    "days after it was made.",
    "external_ended_idle": "It was not used for 24 hours, so it has ended. Make a new "
    "one.",
    "external_ended_age": "It was made more than 30 days ago, so it has ended. Make a "
    "new one.",
    # what a session's limits and grants let an agent do. What each preset allows is
    # told by the window, for each runtime, and by no sentence here
    "full_warning": "Under No limits an agent's commands run unconfined and without "
    "asking you. They can read and change any file that your account can, Studio's own "
    "settings among them, and use the network.",
    "grant_view": "See what you are looking at in Studio: the tab in front, your other "
    "tabs and your selection.",
    "grant_jobs": "Submit {operation} jobs without asking you.",
    "grant_export": "Write new files directly in {path} without asking you.",
    # why something that was allowed is not in use
    "unused_read_only": "Not in force under Read only. It is kept for when the session "
    "may make changes again.",
    "unused_moved": "This was allowed for the folder at {old}. The project is now at "
    "{folder}, so allow it again if you still want it.",
    "unused_forgotten": "Studio forgot this project after this was allowed, so it no "
    "longer holds. Allow it again if you still want it.",
    "unused_revoked": "You ended this session's use of Studio.",
    "full_not_in_force": "No limits is not turned on for this project, so this session "
    "has the limits that new sessions start with: {label}.",
    "session_outside": "A program outside Studio uses this session. It cannot ask you "
    "anything, so what would need your yes is refused.",
    "session_ended_by_you": "You ended this session's use of Studio. Start a new session "
    "if you want an agent to use Studio again.",
    "applies_next_request": "Studio's own tools follow this from the session's next "
    "request. The agent's own commands follow new limits from its next turn. What "
    "Studio had already allowed finishes, and a job already submitted is not cancelled.",
    # a job, as the person is asked about it, and why one was not recorded. The first seven
    # also say what a cancel stops, so each starts with its verb
    "job_predict": "Predict {sequences} with {model}.",
    "job_embed": "Compute embeddings of {sequences} with {model}.",
    "job_inspect": "Look up feature {feature} of the {sae} dictionary in one sequence.",
    "job_train": "Train a probe on dataset {dataset} ({records}) with {model}.",
    "job_apply": "Apply the probe in artifact {artifact} to {sequences}.",
    "job_compare": "Compare the held-out results of jobs {jobs}.",
    "job_compare_many": "Compare the held-out results of {jobs}.",
    "job_other": "Run a {operation} job.",
    "job_asked": "{does}, on {place}.",
    "job_cancel": "Cancel job {job}: {does}.",
    # whose job it is, where it is not the asking session's own
    "job_cancel_person": "Cancel job {job}, which was submitted from the ISD Studio "
    "window: {does}.",
    "job_cancel_agent": "Cancel job {job}, which another agent session submitted: "
    "{does}.",
    "job_cancel_local": "Cancel job {job}, which was submitted from the command line or "
    "a script: {does}.",
    "job_cancel_unknown": "Cancel job {job}: {does}. Who submitted it is not on record.",
    "job_inputs": "The command does not name what this job reads. Name each dataset, "
    "probe or job that the parameters use, pinned as the project has it, and nothing "
    "else.",
    "job_not_for_agents": "Studio does not let an agent run {operation} jobs.",
    "job_not_started": "Studio could not write the record of this job's run, so the job "
    "was not started. {why}",
    "job_not_recorded": "Studio could not record this job in the project it was "
    "submitted in. What it computed is kept with the job. {why}",
    "job_project_gone": "Studio can no longer write the project that this job was "
    "submitted in.",
    "job_other_project": "'{name}' is not the project that this job was submitted in. "
    "Nothing was changed.",
    "probe_unhashed": "Studio could not read the probe's file when it was saved, so it "
    "cannot tell whether the file has changed. Train the probe again.",
    "probe_changed": "The file of the probe in artifact {artifact} is not the one that "
    "was saved. Nothing was run.",
    "probe_not_one": "The file in artifact {artifact} is not a saved probe.",
    "probe_gone": "The file of the probe in artifact {artifact} is not there any more. "
    "Nothing was run.",
    "probe_unreadable": "Studio does not read the file of the probe in artifact "
    "{artifact}. It has to be an ordinary file with one name, on this computer, and no "
    "larger than 256 MiB. Nothing was run.",
    "probe_no_answer": "Studio could not read the file of the probe in artifact "
    "{artifact}. Nothing was run. Try again.",
    "probe_outside": "The probe in artifact {artifact} is kept outside the project "
    "folder. An agent may apply such a probe only where a run of this project made it, "
    "in Studio's own folder of probes. The person can apply it.",
    "job_too_many": "A command names at most {limit} jobs to compare, and as many "
    "targets. Nothing was run.",
    "job_queue_busy": "Studio's list of jobs could not be read or written. Nothing was "
    "run. Try again.",
    "job_cancel_busy": "Studio's list of jobs could not be read or written, so the job "
    "was not cancelled. Try again.",
    "job_cancel_one": "A cancel names one job. Nothing was cancelled.",
    "job_list_busy": "Studio's list of jobs is busy, so the jobs of '{name}' cannot be "
    "read just now. Nothing was changed. Try again.",
    "label_new": "Label {thing} '{label}'.",
    "label_change": "Change the label of {thing} from '{was}' to '{label}'.",
    "label_removal": "Remove the label '{was}' from {thing}.",
    "project_unknown": "Studio has no such project in its list. Nothing was changed.",
    "command_unknown": "This project has no command with that ID.",
    "project_not_copied": "'{name}' is a project of version 1.0 that Studio has not copied "
    "into a folder yet. It is copied when version 1.0's pages or a command first use it, and "
    "cannot be read here until then. Nothing was changed.",
    "reference_unreadable": "Studio cannot read that as a reference, which starts with isd: "
    "and is spelled like a web address, or as a mention, which starts with @. Nothing was "
    "changed.",
    "label_invalid": "That cannot be a label. A label is at most 100 characters on one "
    "line, does not start or end with a space or start with @, and is not a name such as "
    "Dataset-7, which Studio gives itself. Nothing was changed.",
    "label_taken": "'{label}' already labels something else in this project. Nothing was "
    "changed. Choose another label, or remove it there first.",
    "cannot_label": "Only a dataset, an experiment or an artifact can be labelled so far. "
    "Nothing was changed.",
    "question_expired": "Studio was restarted before this was approved, so it was not done. "
    "Nothing was changed. Ask again if you still want it.",
    "question_copied": "This was asked in the project that this folder is a copy of, so "
    "it was not done here. Nothing was changed. Ask again if you still want it.",
    "question_void": "The session that asked has ended, or its turn was stopped, before "
    "this was approved, so it was not done. Nothing was changed. Ask again if you still "
    "want it.",
    "question_stopped": "The person stopped the turn that asked before this was "
    "approved, so it was not done. Nothing was changed.",
    "question_open": "The person is already being asked this, as command {command}, "
    "so it is not asked twice. Nothing was changed. What comes of that command is the "
    "answer to this one.",
    "question_outdated": "What this would change is no longer what the person was asked "
    "about, so it was not done. Nothing was changed. Ask again if you still want it.",
    "person_denied": "The person did not approve this, so it was not done. Nothing was "
    "changed.",
    "person_wrote": "The person denied this command and wrote: {words}.",
    "one_target": "This takes one reference. Nothing was changed.",
    "viewer_unknown": "Studio has no viewer of that name. Nothing was changed.",
    "no_target": "This takes no reference. Nothing was changed.",
    "targets_between": "This takes from 1 to {cap} references. Nothing was changed.",
    "selection_empty": "A selection names items or a shape. Nothing was changed.",
    "selection_too_large": (
        "A selection holds at most {items} items and {ranges} ranges. "
        "Nothing was changed."
    ),
    "chain_too_long": (
        "A chain's name has at most {cap} characters. Nothing was changed."
    ),
    "summary_unfit": (
        "A summary is one line of at most {cap} characters that can all be seen. "
        "Nothing was changed."
    ),
    "mark_lists_items": "A mark lists its items, without a shape. Nothing was changed.",
    "marks_full": (
        "Your other marks hold {count} items, and yours may hold {cap} in all. Replace "
        "some of them with smaller ones, or ask the person to hide some. "
        "Nothing was changed."
    ),
    "marks_full_shown": (
        "The marks of this sender already hold {count} items, and the limit is {cap}; "
        "hide one first. Nothing was changed."
    ),
    "not_a_mark": "Only a mark can be dismissed. Nothing was changed.",
    "mark_not_there": "There is no such mark. Nothing was changed.",
    "tab_not_open": "No tab of that is open. Nothing was changed.",
    "tab_not_yours": "You have no tab of that to close. Nothing was changed.",
    "tabs_not_looked_at": "{count} tabs you opened have not been looked at; close one "
    "first. Nothing was changed.",
    "tabs_not_closed": "{count} tabs you opened are not closed, and the limit is {cap}; "
    "close some first. Nothing was changed.",
    # Why there is no copy of an earlier version of a file (ADR 0024)
    "kept_too_large": "The file was larger than 256 MiB, the most that Studio copies.",
    "kept_no_room": "The disk was nearly full, so Studio made no copy.",
    "kept_changed": "The file changed before Studio could copy this version.",
    "kept_not_read": "Studio did not read the file, so it made no copy. It may have a "
    "second name on this disk (a hard link), or not be stored on this computer.",
    "kept_outside": "The file is outside the project's folder, and Studio keeps no copy "
    "of such a file.",
    "kept_copying": "Studio is still copying this version.",
    "kept_failed": "Studio could not write the copy in the project's folder.",
    "kept_dropped": "Studio removed the copy to make room for newer versions.",
    "kept_lost": "The copy is missing or damaged.",
}

TO_ALLOW: Final[dict[str, str | None]] = {
    # For each reason the policy gives for asking: what would let such a call through
    # unasked, in words that follow "To allow it, " (needs_the_person). None where nothing
    # would, and only the person can do it.
    "preset_asks": "choose wider limits for the session",
    "submits_job": "let this session run {scope} jobs",
    "exports": "let this session export to {scope}",
    "changes_person_label": None,
    "overwrites_other_actors_version": None,
    "cancels_other_actors_job": None,
    "outside_folder": None,
    "removes": None,
}


# What the window calls each preset (docs/design/workspace-interaction.md, section 4),
# for the sentences that name one.
LIMIT_LABELS: Final[dict[str, str]] = {
    "read-only": "Read only",
    "ask": "Ask first",
    "project": "Work in this project",
    "full": "No limits",
}

WHY_NOT_ADDED: Final[dict[str, str]] = {
    "no_lock": "The disk it is on cannot tell Studio whether someone else is using it; choose "
    "a folder on a local disk.",
    "no_lock_data": "Studio cannot lock a file in its own data folder ({data_folder}), so it "
    "cannot tell whether someone else has it open; check that your account may write there.",
    "no_lock_data_linked": "A copy or backup tool has linked Studio's lock file {file} to "
    "another; close every Studio, delete that file and try again.",
    "read_only_folder": "Your account may not write in it; choose a folder you own.",
    "read_only_disk": "The disk it is on is read-only; make the disk writable, or copy the "
    "folder to another disk and add the copy.",
    "registry_newer": "A newer version of Studio has been used on this computer; update "
    "Studio.",
    "at_the_same_moment": "Another Studio was adding it at the same moment; open the folder "
    "again.",
}
"""What goes in ``{why}`` of ``cannot_add``."""


def say(
    code: str, *, name: str = "", folder: Path | None = None, **fields: object
) -> str:
    """The sentence of ``code``. A project whose name is not known is called by its folder's."""
    if not name:
        name = folder.name if folder is not None else "this project"
    return SENTENCES[code].format(name=name, folder=folder, **fields)


def counted(number: int, thing: str) -> str:
    """``number`` of a ``thing``, as "1 record" and "2 records"."""
    return f"{number} {thing}" if number == 1 else f"{number} {thing}s"


def place(device: str) -> str:
    """Where a job computes, as a person reads it. A device that is neither the CPU nor
    Apple's GPU keeps its name in brackets."""
    if device == "cpu":
        return "this computer's CPU"
    named = "" if device == "mps" else f" ({device})"
    return f"this computer's GPU{named}"


def this_computer() -> str:
    return socket.gethostname()


def who(pid: int | None, host: str | None) -> str:
    """Who has a project open, as a person is told it: the process only when it is one of this
    computer's, and the other computer's name when it is not."""
    if host is None:
        return "open in another Studio"
    if host != this_computer():
        return f"open in Studio on another computer ({host})"
    if pid:
        return f"open in another Studio on this computer (process {pid})"
    return "open in another Studio on this computer"


class Notice(str):
    """A sentence on an open project, with its code."""

    code: str
    name: str
    folder: Path | None
    detail: str | None
    fields: dict[str, object]

    def __new__(
        cls,
        code: str,
        *,
        name: str = "",
        folder: Path | None = None,
        detail: str | None = None,
        **fields: object,
    ) -> Self:
        notice = super().__new__(cls, say(code, name=name, folder=folder, **fields))
        notice.code, notice.folder = code, folder
        notice.name = name or (folder.name if folder is not None else "")
        notice.detail = detail
        notice.fields = fields
        return notice

    def __reduce__(self) -> tuple[type[str], tuple[str]]:
        return str, (str(self),)  # a copy that was pickled is the sentence alone


class Said(Exception):
    """An error whose text is a sentence for a person, with a code that does not change."""

    def __init__(
        self,
        code: str,
        *,
        name: str = "",
        folder: Path | None = None,
        detail: str | None = None,
        **fields: object,
    ) -> None:
        super().__init__(say(code, name=name, folder=folder, **fields))
        self.code = code
        self.name = name or (folder.name if folder is not None else "")
        self.folder = folder
        self.detail = detail
        self.fields = fields
