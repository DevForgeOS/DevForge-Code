/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

export const TOKEN_SAVING_INSTRUCTIONS = [
	'DevForge is the workbench. Do not dump whole files into the prompt.',
	'Call devforge_workspace_roots first, then devforge_workspace_symbols or devforge_text_search.',
	'Use devforge_go_to_definition, devforge_find_references, and devforge_hover instead of guessing.',
	'Read only the line range you need with devforge_read_range (max 200 lines).',
	'Read devforge_diagnostics before and after an edit.',
	'Change code with devforge_apply_edit. Format with devforge_format_document.',
	'Run workspace tasks with devforge_list_tasks and devforge_run_task.',
	'devforge_run_command only accepts allowlisted binaries and truncates output.',
	'UI actions (devforge_execute_command, devforge_open_file, devforge_reveal_pane) are audited.'
].join(' ');
