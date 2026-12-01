// SPDX-License-Identifier: Apache-2.0
// Gate G (doc/11-roadmap.md; ADR-045 to ADR-052). A check stays `it.todo` until its task lands; never delete a check.
// Run it with `pnpm gate:g`. Like the other gates, it never needs live keys or a live provider: providers are
// fixtures on this computer.
import { describe, it } from 'vitest';

describe('Gate G', () => {
  it.todo(
    'G1 a provider connected from any client shows its free models on every client after one sync, no paid model appears anywhere, each free model says whether it is a free model or a free plan, a key whose reported limits are above the free plan limits shows a warning, and the gateway refuses a paid model, even by name, and never falls back to one (P6-02, P6-03, P6-05)',
  );
  it.todo(
    'G2 Auto is the default and orders models by size class, then by score; in Manual the gateway follows the on/off choices and order, and the mode and order sync between clients (P6-06)',
  );
  it.todo('G3 signed out, no client does anything but sign in, help and version (P6-04)');
  it.todo(
    "G4 the website, the desktop app, the CLI and VS Code each connect providers and keys, list every free model of a connected provider with its availability for the user's key and its health, order free models, and show usage with success rate and latency (P6-07, P6-09, P6-11, P6-12, P6-22, P6-23)",
  );
  it.todo(
    "G5 the desktop app's Models, Keys, Playground, Agents, Analytics and Logs pages work against scripted providers, and every listed agent connects in one click (P6-10 to P6-15)",
  );
  it.todo('G6 the gateway answers every surface in ADR-050 against scripted providers (P6-16 to P6-21)');
  it.todo(
    "G7 the server's model sync calls only model-list addresses with a key and never logs one, and the budget holds: 7 or fewer requests per user per day and 30% headroom at 10,000 daily users (P6-05, P6-27)",
  );
  it.todo(
    'G8 every screen uses the shared design system and passes axe checks in light and dark modes (P6-08, P6-09, P6-10, P6-23)',
  );
});
