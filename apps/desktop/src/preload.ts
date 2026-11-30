// SPDX-License-Identifier: Apache-2.0
// The only bridge between the page and the main process (doc/10-security.md, desktop). REVIEW REQUIRED. The page
// gets `window.codefreeDesktop.status()`, `signIn()` (through the CLI) and `approvePairing(code)` (the Playground and
// the local gateway) and nothing else: no Node, no ipcRenderer, no channel names of its own.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld(
  'codefreeDesktop',
  Object.freeze({
    status: () => ipcRenderer.invoke('codefree:status'),
    signIn: () => ipcRenderer.invoke('codefree:sign-in'),
    approvePairing: (code: string) => ipcRenderer.invoke('codefree:approve-pairing', code),
  }),
);
