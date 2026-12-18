/*---------------------------------------------------------------------------------------------
 *  Copyright (c) DevForge contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { renderPanelHtml, type PanelMessage, type PanelState } from './panelModel.ts';

export class DevForgeMcpPanel implements vscode.WebviewViewProvider {
	static readonly viewId = 'devforge.mcp.panel';
	private view: vscode.WebviewView | undefined;
	private readonly readState: () => PanelState;
	private readonly onMessage: (message: PanelMessage) => Promise<void>;

	constructor(readState: () => PanelState, onMessage: (message: PanelMessage) => Promise<void>) {
		this.readState = readState;
		this.onMessage = onMessage;
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = { enableScripts: true };
		view.webview.onDidReceiveMessage(message => {
			void this.onMessage(message as PanelMessage);
		});
		this.refresh();
	}

	refresh(): void {
		if (!this.view) {
			return;
		}
		const nonce = randomBytes(16).toString('hex');
		this.view.webview.html = renderPanelHtml(this.readState(), nonce);
	}
}
