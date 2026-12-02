// SPDX-License-Identifier: Apache-2.0
// The only bridge between the page and the main process (doc/10-security.md, desktop). REVIEW REQUIRED. The page
// gets `window.codefreeDesktop.status()` and `signIn()` (through the CLI), and nothing else: no Node, no
// ipcRenderer, no channel names of its own. The chat reaches the gateway through `/gateway/*` on its own origin.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld(
  'codefreeDesktop',
  Object.freeze({
    status: () => ipcRenderer.invoke('codefree:status'),
    signIn: () => ipcRenderer.invoke('codefree:sign-in'),
    /** The local API key for apps (ADR-050): kept by the CLI; `rotate` replaces it. */
    apiKey: (rotate?: boolean) => ipcRenderer.invoke('codefree:api-key', rotate === true),
    /** Each free model's health, and a one-request test (ADR-050). */
    health: () => ipcRenderer.invoke('codefree:health'),
    /** The Agents page: each tool's status, and Connect and Undo (ADR-050). */
    agents: () => ipcRenderer.invoke('codefree:agents'),
    agent: (action: 'connect' | 'undo', tool: string) =>
      ipcRenderer.invoke('codefree:agent', String(action), String(tool)),
    /** This computer's analytics and request log (ADR-051). */
    analytics: (range: string) => ipcRenderer.invoke('codefree:analytics', String(range)),
    logs: (filter: Record<string, unknown>) => ipcRenderer.invoke('codefree:logs', filter),
    logPrompts: (on: boolean) => ipcRenderer.invoke('codefree:log-prompts', on === true),
    testModel: (model: string, connection?: string) =>
      ipcRenderer.invoke(
        'codefree:test-model',
        String(model),
        connection === undefined ? undefined : String(connection),
      ),
  }),
);
